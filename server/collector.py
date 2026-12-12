#!/usr/bin/env python3
"""Legge lo stato dei thread di T3 Code (statev2.sqlite, sola lettura) e lo riduce a una lista di "task".

Usato in due modi:
  * dal server Agentopoli (import), per i thread di blancoserver e del cellulare;
  * come reporter autonomo sul Mac:  python3 collector.py --push https://agenti.blancostudio.dev --token-file ~/.agentopoli-token
    (solo libreria standard, nessuna dipendenza).

Non scrive mai nel database di T3 Code.
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import sqlite3
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ACTIVE_RUN = ("queued", "preparing", "starting", "running", "waiting")
RECENT_MINUTES = 20          # quanto a lungo un task finito resta visibile nel mondo
FIRST_TEXT_CHARS = 400       # estratto del primo messaggio, solo per classificare l'ufficio


def default_db() -> Path:
    for p in (
        Path(os.environ.get("T3_STATE_DB", "")),
        Path.home() / ".t3/userdata/statev2.sqlite",
        Path.home() / "Library/Application Support/t3code/userdata/statev2.sqlite",
        Path.home() / "Library/Application Support/T3 Code/userdata/statev2.sqlite",
    ):
        if str(p) not in ("", ".") and p.is_file():
            return p
    return Path.home() / ".t3/userdata/statev2.sqlite"


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")[:-4] + "Z"


def _short(s: str | None, n: int) -> str:
    s = " ".join((s or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


def _tool_label(name: str) -> str:
    # mcp__seoscope__page_audit -> seoscope · page_audit ; mcp__t3-code__delegate_task -> t3-code · delegate_task
    if name.startswith("mcp__"):
        parts = name.split("__")
        if len(parts) >= 3:
            server = parts[1].replace("claude_ai_", "")
            return f"{server} · {'__'.join(parts[2:])}"
    return name


def _j(raw) -> dict:
    """json.loads che non fa cadere tutta la raccolta per una riga rovinata."""
    try:
        v = json.loads(raw or "{}")
        return v if isinstance(v, dict) else {}
    except (ValueError, TypeError):
        return {}


def describe_item(item: dict) -> dict:
    """Trasforma l'ultimo turn item in un'attività leggibile. `kind` è sempre pubblicabile, `text` no."""
    t = item.get("type")
    st = item.get("status")
    if t == "command_execution":
        cmd = item.get("input") or ""
        first = cmd.strip().splitlines()[0] if cmd.strip() else ""
        return {"kind": "terminal", "text": _short(first, 70)}
    if t == "dynamic_tool":
        name = item.get("toolName") or "strumento"
        kind = "tool"
        low = name.lower()
        if "delegate_task" in low or "thread_launch" in low:
            kind = "delegate"
        elif "memory" in low or "memoria" in low:
            kind = "memory"
        elif "artifact" in low or "preview" in low or "html_render" in low:
            kind = "design"
        return {"kind": kind, "text": _tool_label(name)}
    if t == "file_change":
        return {"kind": "edit", "text": Path(item.get("fileName") or "file").name}
    if t == "file_search":
        return {"kind": "search", "text": _short(item.get("title") or item.get("pattern") or "", 70)}
    if t == "web_search":
        pats = item.get("patterns") or []
        return {"kind": "web", "text": _short(pats[0] if pats else "ricerca sul web", 70)}
    if t == "reasoning":
        return {"kind": "think", "text": ""}
    if t == "assistant_message":
        return {"kind": "write", "text": ""}
    if t == "subagent":
        return {"kind": "delegate", "text": _short(item.get("title") or item.get("progress") or "", 70)}
    if t in ("user_input_request", "secret_request", "link_request"):
        return {"kind": "ask", "text": _short(item.get("title") or "", 70)}
    if t == "user_message":
        return {"kind": "read", "text": ""}
    if t == "compaction":
        return {"kind": "think", "text": "riordina gli appunti"}
    if t == "error" or st == "failed":
        return {"kind": "error", "text": _short(item.get("title") or "", 70)}
    return {"kind": "think", "text": ""}


def collect(db: Path, env: str = "server", now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    since = _iso(now - timedelta(minutes=RECENT_MINUTES))
    try:
        from zoneinfo import ZoneInfo
        local = now.astimezone(ZoneInfo("Europe/Rome"))
    except Exception:  # noqa: BLE001 — senza tzdata si usa UTC
        local = now
    day_start = _iso(local.replace(hour=0, minute=0, second=0, microsecond=0))
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
    con.row_factory = sqlite3.Row
    try:
        projects = {r["project_id"]: r["title"] for r in con.execute(
            "select project_id, title from projection_projects where deleted_at is null")}

        # ultimo run di ogni thread "interessante": attivo, oppure finito da poco
        rows = con.execute(
            f"""
            select r.thread_id, r.run_id, r.ordinal, r.status, r.provider, r.provider_instance_id,
                   r.requested_at, r.completed_at, r.payload_json as run_payload
            from orchestration_v2_projection_runs r
            join (select thread_id, max(ordinal) as mo from orchestration_v2_projection_runs
                  where status <> 'rolled_back'
                  group by thread_id) last
              on last.thread_id = r.thread_id and last.mo = r.ordinal
            where r.status in ({",".join("?" * len(ACTIVE_RUN))})
               or (r.completed_at is not null and r.completed_at >= ?)
            """,
            (*ACTIVE_RUN, since),
        ).fetchall()

        tasks = []
        for r in rows:
            th = con.execute(
                "select title, project_id, payload_json, deleted_at, archived_at from orchestration_v2_projection_threads where thread_id = ?",
                (r["thread_id"],),
            ).fetchone()
            if not th or th["deleted_at"]:
                continue
            tp = _j(th["payload_json"])
            rp = _j(r["run_payload"])
            model = ((rp.get("modelSelection") or tp.get("modelSelection") or {}).get("model")) or ""
            lineage = tp.get("lineage") or {}

            status = r["status"]
            if status in ACTIVE_RUN:
                pending = con.execute(
                    "select kind from orchestration_v2_projection_runtime_requests where thread_id = ? and status = 'pending' limit 1",
                    (r["thread_id"],),
                ).fetchone()
                state = "waiting" if (pending or status == "waiting") else ("queued" if status in ("queued", "preparing", "starting") else "working")
            elif status == "completed":
                state = "done"
            elif status in ("failed",):
                state = "failed"
            else:  # interrupted, cancelled
                state = "stopped"

            # attività corrente: ultimo item del run
            last = con.execute(
                "select type, status, payload_json from orchestration_v2_projection_turn_items where run_id = ? order by ordinal desc limit 1",
                (r["run_id"],),
            ).fetchone()
            activity = {"kind": "think", "text": ""}
            if last:
                try:
                    activity = describe_item(json.loads(last["payload_json"]))
                except Exception:
                    pass
            if state == "waiting":
                activity = {"kind": "ask", "text": activity.get("text", "") if activity.get("kind") == "ask" else ""}

            # aiutanti: subagenti nativi in corsa in questo run
            helpers = []
            if state in ("working", "waiting"):
                for s in con.execute(
                    "select payload_json from orchestration_v2_projection_turn_items where run_id = ? and type = 'subagent' and status in ('pending','running','waiting')",
                    (r["run_id"],),
                ):
                    sp = _j(s["payload_json"])
                    if sp.get("origin") == "provider_native":
                        helpers.append({"title": _short(sp.get("title") or sp.get("progress") or "", 70),
                                        "text": _short(sp.get("prompt") or "", FIRST_TEXT_CHARS)})

            first = con.execute(
                "select payload_json from orchestration_v2_projection_turn_items where thread_id = ? and type = 'user_message' order by ordinal asc limit 1",
                (r["thread_id"],),
            ).fetchone()
            first_text = ""
            via = tp.get("creationSource") or ""
            if first:
                fp = _j(first["payload_json"])
                first_text = _short(fp.get("text") or "", FIRST_TEXT_CHARS)
            if tp.get("createdBy") == "agent" or lineage.get("relationshipToParent") == "subagent":
                via = "agent"
                if not first_text:
                    task_prompt = rp.get("delegatedTask") or {}
                    first_text = _short(str(task_prompt)[:FIRST_TEXT_CHARS], FIRST_TEXT_CHARS)

            run_started = rp.get("startedAt") or r["requested_at"]
            tasks.append({
                "id": f"{env}:{r['thread_id']}",
                "env": env,
                "via": via or "desktop",
                "provider": r["provider_instance_id"] or r["provider"],
                "model": model,
                "project": projects.get(th["project_id"], ""),
                "title": _short(th["title"], 90),
                "firstText": first_text,
                "state": state,
                "activity": activity,
                "helpers": helpers[:6],
                "parentId": f"{env}:{lineage['parentThreadId']}" if lineage.get("parentThreadId") else None,
                "startedAt": run_started,
                "endedAt": r["completed_at"],
                "runOrdinal": r["ordinal"],
            })

        # statistiche del giorno (run finiti oggi, per thread)
        today = con.execute(
            """select r.thread_id, t.title, t.project_id, r.provider_instance_id, r.status
               from orchestration_v2_projection_runs r join orchestration_v2_projection_threads t on t.thread_id = r.thread_id
               where r.requested_at >= ?""",
            (day_start,),
        ).fetchall()
        today_rows = [{"title": _short(x["title"], 90), "project": projects.get(x["project_id"], ""),
                       "provider": x["provider_instance_id"], "status": x["status"],
                       "thread": f"{env}:{x['thread_id']}"} for x in today]
    finally:
        con.close()
    return {"env": env, "host": socket.gethostname(), "collectedAt": _iso(now), "tasks": tasks, "today": today_rows}


SPOOL_KEEP_HOURS = 48        # i file dei consulti più vecchi vengono cancellati
SPOOL_MAX_RUN_MINUTES = 20   # un consulto "in corso" da più di così è considerato fallito


def _parse_iso(s: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")) if s else None
    except ValueError:
        return None


def _alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, ValueError, TypeError):
        return False


def collect_spool(spool: Path, env: str = "server", now: datetime | None = None) -> tuple[list, list]:
    """Consulti diretti via OmniRoute scritti da server/consulto.py: un file JSON per consulto.

    Restituisce (tasks, today) nello stesso formato di collect()."""
    now = now or datetime.now(timezone.utc)
    tasks: list = []
    today: list = []
    if not spool.is_dir():
        return tasks, today
    try:
        from zoneinfo import ZoneInfo
        local = now.astimezone(ZoneInfo("Europe/Rome"))
    except Exception:  # noqa: BLE001
        local = now
    day_start = local.replace(hour=0, minute=0, second=0, microsecond=0)
    for f in sorted(spool.glob("*.json"))[-200:]:
        try:
            if time.time() - f.stat().st_mtime > SPOOL_KEEP_HOURS * 3600:
                f.unlink(missing_ok=True)
                continue
            j = _j(f.read_text())
        except OSError:
            continue
        started = _parse_iso(j.get("startedAt"))
        if not started or not j.get("id"):
            continue
        ended = _parse_iso(j.get("endedAt"))
        state = j.get("state") if j.get("state") in ("working", "done", "failed") else "failed"
        if state == "working" and (not _alive(j.get("pid")) or now - started > timedelta(minutes=SPOOL_MAX_RUN_MINUTES)):
            state, ended = "failed", ended or now
        tid = f"{env}:consulto-{str(j['id'])[:40]}"
        title = _short(j.get("title") or "Consulto", 90)
        if started >= day_start:
            today.append({"title": title, "project": "", "provider": "omniroute",
                          "status": {"working": "running", "done": "completed"}.get(state, "failed"), "thread": tid})
        if state != "working" and (not ended or ended < now - timedelta(minutes=RECENT_MINUTES)):
            continue
        tasks.append({
            "id": tid, "env": env, "via": "agent", "provider": "omniroute", "model": _short(j.get("model"), 80),
            "project": "", "title": title, "firstText": "", "state": state,
            "activity": {"kind": "think" if state == "working" else "write", "text": ""},
            "helpers": [], "parentId": None, "startedAt": _iso(started), "endedAt": _iso(ended) if ended else None,
            "runOrdinal": 1,
        })
    return tasks, today


# Provider T3 di cui il reporter manda anche lo stato e le quote (Codex = OpenAI, gira solo sul Mac).
# Solo campi di stato: niente email, account o token.
REMOTE_CACHES = ("codex", "codex_consiglio")


def provider_caches(db: Path) -> dict:
    """Stato e quote dei provider T3 di questo computer (dalla cartella caches accanto a userdata)."""
    out = {}
    folder = db.parent.parent / "caches"
    for pid in REMOTE_CACHES:
        try:
            data = json.loads((folder / f"{pid}.json").read_text())
        except Exception:  # noqa: BLE001
            continue
        if not isinstance(data, dict):
            continue
        usage = data.get("usageLimits") if isinstance(data.get("usageLimits"), dict) else {}
        auth = data.get("auth") if isinstance(data.get("auth"), dict) else {}
        windows = []
        for w in (usage.get("windows") or [])[:6]:
            if isinstance(w, dict):
                windows.append({k: w.get(k) for k in ("id", "kind", "label", "usedPercent", "resetsAt", "isExhausted")})
        out[pid] = {
            "enabled": bool(data.get("enabled", True)), "installed": data.get("installed"),
            "status": _short(data.get("status"), 30), "checkedAt": _short(data.get("checkedAt"), 40),
            "authStatus": _short(auth.get("status"), 30), "message": _short(data.get("message"), 160),
            "models": [_short(m.get("id") or m.get("slug"), 60) for m in (data.get("models") or [])[:40] if isinstance(m, dict)],
            "usageLimits": {"checkedAt": _short(usage.get("checkedAt"), 40), "unavailable": bool(usage.get("unavailable")),
                            "windows": windows},
        }
    return out


# ───────────────────────── limite OpenAI di Tommaso ─────────────────────────
# Quando la finestra di 5 ore di OpenAI scende al GUARD% rimasto o meno, il Codex di Tommaso in T3 Code
# (istanza "codex") si spegne; si riaccende da solo quando la finestra si azzera. Il Consiglio usa un'istanza
# separata, "codex_consiglio" (stesso account), che resta sempre accesa e può usare anche l'ultimo pezzo.
# Si accende/spegne scrivendo providerInstances.<id>.enabled in settings.json: T3 Code lo applica subito.

COUNCIL_INSTANCE = {"driver": "codex", "displayName": "OpenAI · Consiglio", "enabled": True}


def _five_hour(cache: dict) -> dict | None:
    usage = cache.get("usageLimits") if isinstance(cache.get("usageLimits"), dict) else {}
    for w in usage.get("windows") or []:
        if isinstance(w, dict) and (str(w.get("id")).lower() in ("five_hour", "session", "primary")
                                    or str(w.get("kind")).lower() == "session"
                                    or w.get("windowDurationMins") == 300):
            return w
    return None


def _parse_ts(value) -> datetime | None:
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _write_settings(path: Path, data: dict) -> None:
    tmp = path.with_suffix(".agentopoli.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    tmp.replace(path)


class OpenAIGuard:
    """Spegne e riaccende il Codex di Tommaso in base alla finestra di 5 ore."""

    def __init__(self, db: Path, min_left: float, state: Path):
        self.settings = db.parent / "settings.json"
        self.caches = db.parent.parent / "caches"
        self.min_left = min_left
        self.state_path = state
        try:
            self.state = json.loads(state.read_text())
        except Exception:  # noqa: BLE001
            self.state = {}
        self.last = 0.0

    def _save(self) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(json.dumps(self.state, indent=1))

    def _window(self) -> dict | None:
        """La finestra di 5 ore più fresca tra le due istanze (quella spenta non si aggiorna più)."""
        best, best_at = None, None
        for name in ("codex_consiglio.json", "codex.json"):
            try:
                cache = json.loads((self.caches / name).read_text())
            except Exception:  # noqa: BLE001
                continue
            w = _five_hour(cache)
            at = _parse_ts((cache.get("usageLimits") or {}).get("checkedAt") or cache.get("checkedAt"))
            if w is not None and w.get("usedPercent") is not None and (best_at is None or (at and at > best_at)):
                best, best_at = w, at
        return best

    def tick(self, now: datetime | None = None) -> str | None:
        now = now or datetime.now(timezone.utc)
        if time.time() - self.last < 20:
            return None
        self.last = time.time()
        try:
            settings = json.loads(self.settings.read_text())
        except Exception:  # noqa: BLE001
            return None
        inst = settings.setdefault("providerInstances", {})
        changed, msg = False, None
        if "codex_consiglio" not in inst:            # il Codex del Consiglio, una volta sola
            inst["codex_consiglio"] = dict(COUNCIL_INSTANCE)
            changed, msg = True, "creato il Codex del Consiglio (codex_consiglio)"
        mine = inst.setdefault("codex", {"driver": "codex", "enabled": True})
        w = self._window()
        left = None if w is None else 100.0 - float(w.get("usedPercent") or 0)
        resets = _parse_ts(w.get("resetsAt")) if w else None
        if self.state.get("off"):
            back = _parse_ts(self.state.get("resetsAt"))
            if (back and now >= back) or (left is not None and left > self.min_left and
                                          (resets is None or back is None or resets > back)):
                mine["enabled"] = True
                self.state = {}
                changed, msg = True, "finestra di 5 ore azzerata: riacceso il tuo Codex"
            elif mine.get("enabled", True):              # riacceso a mano prima dell'azzeramento: si rispegne
                mine["enabled"] = False
                changed, msg = True, "il tuo Codex era stato riacceso prima dell'azzeramento: rispento"
        elif mine.get("enabled", True) and left is not None and left <= self.min_left:
            mine["enabled"] = False
            self.state = {"off": True, "at": now.isoformat(), "left": left,
                          "resetsAt": w.get("resetsAt") if w else None}
            changed, msg = True, f"OpenAI al {left:.0f}% rimasto: spento il tuo Codex fino a {w.get('resetsAt')}"
        if changed:
            _write_settings(self.settings, settings)
            self._save()
        return msg


def push_loop(url: str, token: str, db: Path, env: str, interval: float, guard: OpenAIGuard | None = None) -> None:
    endpoint = url.rstrip("/") + "/api/ingest"
    last_err = None
    while True:
        try:
            snap = collect(db, env)
            if guard is not None:
                try:
                    msg = guard.tick()
                    if msg:
                        print("limite OpenAI:", msg, flush=True)
                except Exception as e:  # noqa: BLE001
                    print("limite OpenAI non applicato:", type(e).__name__, e, file=sys.stderr, flush=True)
            snap["providerCaches"] = provider_caches(db)
            if guard is not None:
                snap["providerCaches"]["_guard"] = {"minLeft": guard.min_left, **guard.state}
            body = json.dumps(snap).encode()
            req = urllib.request.Request(endpoint, data=body, method="POST",
                                         headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                resp.read()
            if last_err:
                print("ok, di nuovo collegato", flush=True)
            last_err = None
        except Exception as e:  # noqa: BLE001
            msg = f"{type(e).__name__}: {e}"
            if msg != last_err:
                print("invio fallito:", msg, file=sys.stderr, flush=True)
            last_err = msg
        time.sleep(interval)


def main() -> None:
    ap = argparse.ArgumentParser(description="Reporter T3 Code → Agentopoli")
    ap.add_argument("--db", type=Path, default=None, help="percorso di statev2.sqlite (default: rilevato)")
    ap.add_argument("--env", default="mac", help="nome dell'ambiente (mac, server...)")
    ap.add_argument("--push", metavar="URL", help="invia lo stato a questo Agentopoli (es. https://agenti.blancostudio.dev)")
    ap.add_argument("--token-file", type=Path, default=Path.home() / ".agentopoli-token")
    ap.add_argument("--interval", type=float, default=3.0)
    ap.add_argument("--limite-openai", type=float, default=None, metavar="PERC",
                    help="spegne il Codex di T3 (non quello del Consiglio) quando le 5 ore di OpenAI scendono a PERC%% rimasto")
    a = ap.parse_args()
    db = a.db or default_db()
    if not db.is_file():
        sys.exit(f"database di T3 Code non trovato: {db} (usa --db)")
    if a.push:
        token = a.token_file.expanduser().read_text().strip()
        print(f"Reporter Agentopoli: {db} → {a.push} come '{a.env}' ogni {a.interval}s", flush=True)
        guard = None
        if a.limite_openai is not None:
            guard = OpenAIGuard(db, a.limite_openai, Path.home() / ".agentopoli" / "openai-guard.json")
            print(f"Limite OpenAI: il Codex di T3 si spegne al {a.limite_openai:g}% rimasto delle 5 ore", flush=True)
        push_loop(a.push, token, db, a.env, a.interval, guard)
    else:
        print(json.dumps(collect(db, a.env), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
