#!/usr/bin/env python3
"""Sonda dei modelli: misura davvero velocità e disponibilità di ogni modello dell'equipaggio e del Consiglio.

Ogni modello riceve ogni tanto la stessa domanda breve («conta da 1 a 30»). Si misura:
  - prima risposta (ms): quanto ci mette a cominciare, cioè quanto aspetti anche per un «ciao»;
  - tempo totale (ms) e token al secondo della risposta;
  - se ha risposto, oppure l'errore (quota finita, capacità piena, modello ritirato, timeout...).

I risultati vanno in data/sonde.json (ultimi PROBES_KEPT per modello) e li legge limits.py per la scheda
dei limiti e per strumenti.py. La sonda gira dentro il server di Agentopoli (un modello alla volta) e si
può lanciare a mano:

    python3 server/sonda.py --ora                 tutti i modelli adesso
    python3 server/sonda.py --ora --chi glm,qwen-max
    python3 server/sonda.py --elenco              ultimi risultati

Solo libreria standard. La chiave di OmniRoute si legge da file e non viene mai stampata.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "sonde.json"
BASE_URL = os.environ.get("OMNIROUTE_URL", "http://127.0.0.1:20128/v1").rstrip("/")
KEY_FILE = Path(os.environ.get("OMNIROUTE_KEY_FILE", str(Path.home() / ".config/omniroute/opencode-key"))).expanduser()

PROMPT = "Conta da 1 a 30 in cifre, separate da una virgola e uno spazio. Scrivi solo i numeri."
TIMEOUT_S = 150          # oltre: «non risponde» (vale come una risposta di 150 s)
PROBES_KEPT = 12
DEFAULT_EVERY = timedelta(hours=3)
# Provider con quote strette: si sonda meno spesso per non consumarle.
EVERY = {
    "runcrate": timedelta(hours=6),      # quota settimanale
    "gemini": timedelta(hours=6),        # AI Studio, poche richieste al giorno sul piano gratuito
    "cohere": timedelta(hours=12),       # chiave di prova: ~1000 chiamate al mese
    "openrouter": timedelta(hours=4),
}
RETRY_FAILED = timedelta(minutes=45)     # dopo un errore si riprova prima, per vedere quando torna

_lock = threading.Lock()


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_ts(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


# ───────────────────────── chi sondare ─────────────────────────

def load_world() -> dict:
    for p in (ROOT / "config" / "world.json", Path.home() / ".agentopoli" / "config" / "world.json"):
        if p.is_file():
            return json.loads(p.read_text())
    return {}


def target_of(member: dict) -> dict | None:
    """Da un membro del mondo a {key, route, omni, via}. None per i modelli che non si sondano
    (Claude, Gemini Antigravity e GPT di Codex sul Mac: i loro limiti arrivano dalle quote di T3)."""
    model = str(member.get("model") or "").strip()
    prov = str(member.get("provider") or "").strip()
    if not model or prov in ("claudeAgent", "antigravity", "antigravity_2", "codex"):
        return None
    if model.startswith("opencode/"):
        return {"key": model, "route": model, "omni": None, "via": "opencode"}
    route = model[len("omniroute/"):] if model.startswith("omniroute/") else model
    omni = route.split("/", 1)[0].lower()
    return {"key": "omniroute/" + route, "route": route, "omni": omni, "via": "omniroute"}


def targets(world: dict | None = None) -> list[dict]:
    world = world if world is not None else load_world()
    out, seen = [], set()
    for section in ("council", "crew"):
        for m in (world.get(section) or {}).get("members") or []:
            t = target_of(m)
            if not t:
                continue
            if t["key"] in seen:
                ids = next(x for x in out if x["key"] == t["key"])["ids"]
                if m["id"] not in ids:
                    ids.append(m["id"])
                continue
            seen.add(t["key"])
            t.update(ids=[m["id"]], name=m.get("name") or t["key"])
            out.append(t)
    return out


# ───────────────────────── misure ─────────────────────────

def _key() -> str:
    return KEY_FILE.read_text().strip()


def _err_text(raw: str) -> str:
    try:
        d = json.loads(raw)
        e = d.get("error", d)
        msg = e.get("message") if isinstance(e, dict) else str(e)
    except (ValueError, AttributeError):
        msg = raw
    msg = re.sub(r"\s+", " ", str(msg or "")).strip()
    msg = re.sub(r"https?://\S+", "", msg)
    code = re.search(r"\[(\d{3})\]", msg)
    msg = re.sub(r"^(\[[^\]]*\]:?\s*)+", "", msg)            # [provider/modello] [404]: …
    msg = re.sub(r"\s*\(reset after [^)]*\)", "", msg)        # pausa interna di OmniRoute, non del provider
    msg = re.sub(r"\s*-?\s*use this slug instead:?\s*\S*", "", msg)
    if code and not msg.startswith("errore "):
        msg = f"errore {code.group(1)}: {msg}"
    msg = re.sub(r"\b(sk|gsk|nvapi|gnk|AIza|AQ\.)[\w.\-]{8,}", "[chiave]", msg)
    return msg[:240]


def probe_omniroute(route: str) -> dict:
    body = json.dumps({
        "model": route,
        "messages": [{"role": "user", "content": PROMPT}],
        "max_tokens": 1500,
        "stream": True,
        "stream_options": {"include_usage": True},
    }).encode()
    req = urllib.request.Request(f"{BASE_URL}/chat/completions", data=body, headers={
        "Authorization": f"Bearer {_key()}", "Content-Type": "application/json", "Accept": "text/event-stream",
    })
    t0 = time.monotonic()
    first = None
    text, reasoning_chars, out_tokens = [], 0, None
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
            for raw in r:
                if time.monotonic() - t0 > TIMEOUT_S:
                    return {"ok": False, "kind": "timeout", "status": None, "error": f"nessuna risposta completa in {TIMEOUT_S} s",
                            "ttftMs": round((first or TIMEOUT_S) * 1000) if first else None, "totalMs": TIMEOUT_S * 1000}
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    ev = json.loads(data)
                except ValueError:
                    continue
                if ev.get("error"):
                    return _fail(None, _err_text(json.dumps(ev)), t0)
                if ev.get("usage") and ev["usage"].get("completion_tokens") is not None:
                    out_tokens = int(ev["usage"]["completion_tokens"])
                for ch in ev.get("choices") or []:
                    delta = ch.get("delta") or {}
                    piece = delta.get("content") or ""
                    rz = delta.get("reasoning_content") or delta.get("reasoning") or ""
                    if (piece or rz) and first is None:
                        first = time.monotonic() - t0
                    text.append(piece)
                    reasoning_chars += len(rz)
    except urllib.error.HTTPError as e:
        try:
            raw = e.read().decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            raw = ""
        return _fail(e.code, _err_text(raw) or str(e.reason), t0)
    except (TimeoutError, OSError) as e:
        if "timed out" in str(e).lower():
            return {"ok": False, "kind": "timeout", "status": None, "error": f"nessuna risposta in {TIMEOUT_S} s",
                    "ttftMs": None, "totalMs": TIMEOUT_S * 1000}
        return _fail(None, f"rete: {e}"[:200], t0)
    total = time.monotonic() - t0
    content = "".join(text)
    return _done(content, reasoning_chars, out_tokens, first, total)


def probe_opencode(model: str) -> dict:
    exe = shutil.which("opencode") or str(Path.home() / ".opencode" / "bin" / "opencode")
    t0 = time.monotonic()
    try:
        p = subprocess.run([exe, "run", "-m", model, PROMPT], capture_output=True, text=True,
                           timeout=TIMEOUT_S, cwd="/tmp", stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"ok": False, "kind": "timeout", "status": None, "error": f"nessuna risposta in {TIMEOUT_S} s",
                "ttftMs": None, "totalMs": TIMEOUT_S * 1000}
    except OSError as e:
        return _fail(None, f"opencode non avviabile: {e}"[:200], t0)
    total = time.monotonic() - t0
    out = re.sub(r"\x1b\[[0-9;]*m", "", (p.stdout or "") + "\n" + (p.stderr or ""))
    if p.returncode != 0 or "error" in out.lower() and "30" not in out:
        return _fail(None, _err_text(out.strip().splitlines()[-1] if out.strip() else f"uscita {p.returncode}"), t0)
    # opencode non dà lo streaming: il tempo totale comprende anche l'avvio del programma (~1 s)
    return _done(out, 0, None, None, total)


def _fail(status, error: str, t0: float) -> dict:
    return {"ok": False, "kind": classify(status, error), "status": status, "error": error,
            "ttftMs": None, "totalMs": round((time.monotonic() - t0) * 1000)}


def _done(content: str, reasoning_chars: int, out_tokens, first, total) -> dict:
    nums = re.findall(r"\d+", content)
    good = "30" in nums and "1" in nums
    if out_tokens is None:
        out_tokens = max(1, round((len(content) + reasoning_chars) / 3.2))
    # sotto il secondo di generazione la misura è troppo rumorosa: meglio dividere per il tempo totale
    gen = total - first if first is not None and total - first >= 1.0 else total
    res = {
        "ok": True, "kind": "ok", "status": 200, "error": None,
        "ttftMs": round(first * 1000) if first is not None else None,
        "totalMs": round(total * 1000),
        "outTokens": out_tokens,
        "tokS": round(out_tokens / gen, 1) if gen > 0 else None,
        "thinks": reasoning_chars > 40,
    }
    if not good:
        res["kind"] = "odd"
        res["error"] = "risposta incompleta o fuori tema"
    return res


def classify(status, error: str) -> str:
    """exhausted (quota finita), throttled (troppe richieste / capacità piena), gone (modello ritirato o non
    gratuito), auth (chiave), timeout, down (errore del provider)."""
    e = (error or "").lower()
    if status in (401,) or "api key" in e or "unauthorized" in e:
        return "auth"
    if status in (404, 410) or "no longer free" in e or "unavailable for free" in e or "does not exist" in e or "retired" in e or "decommissioned" in e:
        return "gone"
    if status == 403 and ("paid plan" in e or "turned off" in e or "premium" in e):
        return "gone"
    if "quota" in e or "allowance" in e or "limit reached" in e or "usage limit" in e or "exhausted" in e or status == 402:
        return "exhausted"
    if status in (429, 529) or "capacity" in e or "too many" in e or "rate limit" in e or "cooling" in e:
        return "throttled"
    if status in (408, 504) or "timeout" in e:
        return "timeout"
    return "down"


_RETRY_RE = re.compile(r"retry in (\d+) ?s|try again in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?", re.I)


def reset_from_error(error: str, at: datetime) -> str | None:
    """Quando torna, se l'errore lo dice («retry in 89695 seconds», «try again in 1m30s»)."""
    m = _RETRY_RE.search(error or "")
    if not m:
        return None
    if m.group(1):
        secs = int(m.group(1))
    else:
        secs = int(m.group(2) or 0) * 3600 + int(m.group(3) or 0) * 60 + float(m.group(4) or 0)
    return iso(at + timedelta(seconds=secs)) if secs > 0 else None


def probe(t: dict) -> dict:
    at = now_utc()
    res = probe_opencode(t["route"]) if t["via"] == "opencode" else probe_omniroute(t["route"])
    res["at"] = iso(at)
    if not res["ok"] and res.get("error"):
        r = reset_from_error(res["error"], at)
        if r:
            res["resetsAt"] = r
    return res


# ───────────────────────── archivio ─────────────────────────

def load(path: Path = DATA) -> dict:
    try:
        d = json.loads(Path(path).read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save_result(key: str, res: dict, path: Path = DATA) -> None:
    with _lock:
        d = load(path)
        hist = d.setdefault(key, [])
        hist.append(res)
        del hist[:-PROBES_KEPT]
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1))
        tmp.replace(path)


def due(t: dict, hist: list[dict], now: datetime) -> bool:
    if not hist:
        return True
    last = hist[-1]
    at = parse_ts(last.get("at")) or datetime.min.replace(tzinfo=timezone.utc)
    if not last.get("ok"):
        reset = parse_ts(last.get("resetsAt"))
        if reset and reset > now:
            return now >= reset          # inutile riprovare prima che torni
        return now - at >= max(RETRY_FAILED, EVERY.get(t["omni"] or "", DEFAULT_EVERY) / 4)
    return now - at >= EVERY.get(t["omni"] or "", DEFAULT_EVERY)


class Prober:
    """Thread del server: un modello alla volta, quando è il suo turno."""

    def __init__(self, path: Path = DATA, pause_s: float = 20.0):
        self.path = path
        self.pause_s = pause_s
        self.running = None

    def start(self):
        threading.Thread(target=self._loop, name="sonda", daemon=True).start()

    def _loop(self):
        time.sleep(60)
        while True:
            try:
                self.tick()
            except Exception as e:  # noqa: BLE001
                print(f"[sonda] {e}", file=sys.stderr)
            time.sleep(self.pause_s)

    def tick(self) -> bool:
        if not KEY_FILE.is_file():
            return False
        d = load(self.path)
        now = now_utc()
        todo = [t for t in targets() if due(t, d.get(t["key"], []), now)]
        if not todo:
            return False
        # prima chi non è mai stato misurato o è il più vecchio
        todo.sort(key=lambda t: (d.get(t["key"]) or [{}])[-1].get("at", ""))
        t = todo[0]
        self.running = t["key"]
        try:
            save_result(t["key"], probe(t), self.path)
        finally:
            self.running = None
        return True


# ───────────────────────── riassunto per limits.py ─────────────────────────

def median(xs):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


def summarize(hist: list[dict]) -> dict | None:
    if not hist:
        return None
    last = hist[-1]
    oks = [h for h in hist if h.get("ok")]
    recent = hist[-6:]
    return {
        "lastAt": last.get("at"),
        "lastOk": bool(last.get("ok")),
        "lastKind": last.get("kind"),
        "lastError": last.get("error"),
        "lastResetsAt": last.get("resetsAt"),
        "ttftMs": median([h.get("ttftMs") for h in oks[-6:]]),
        "totalMs": median([h.get("totalMs") for h in oks[-6:]]),
        "tokS": median([h.get("tokS") for h in oks[-6:]]),
        "thinks": any(h.get("thinks") for h in oks[-3:]),
        "okRecent": sum(1 for h in recent if h.get("ok")),
        "nRecent": len(recent),
        "lastOkAt": oks[-1]["at"] if oks else None,
    }


def speed_class(s: dict | None) -> str | None:
    """fulmineo · veloce · medio · lento · lentissimo, dal tempo totale della domanda breve."""
    if not s or s.get("totalMs") is None:
        return None
    t = s["totalMs"] / 1000
    return "fulmineo" if t < 3 else "veloce" if t < 10 else "medio" if t < 30 else "lento" if t < 90 else "lentissimo"


# ───────────────────────── riga di comando ─────────────────────────

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ora", action="store_true", help="sonda subito (tutti o quelli di --chi)")
    ap.add_argument("--chi", default="", help="id dell'equipaggio/Consiglio separati da virgola")
    ap.add_argument("--elenco", action="store_true", help="mostra gli ultimi risultati")
    a = ap.parse_args()
    ts = targets()
    if a.chi:
        want = {x.strip() for x in a.chi.split(",") if x.strip()}
        ts = [t for t in ts if want & set(t["ids"]) or t["key"] in want]
    if a.ora:
        for t in ts:
            r = probe(t)
            save_result(t["key"], r)
            sec = (r.get("totalMs") or 0) / 1000
            what = f"{sec:.1f} s" + (f", prima risposta {r['ttftMs'] / 1000:.1f} s" if r.get("ttftMs") else "") + (f", {r['tokS']} tok/s" if r.get("tokS") else "")
            print(f"{'✓' if r['ok'] else '✗'} {','.join(t['ids']):22} {what if r['ok'] else r['kind'] + ': ' + (r.get('error') or '')}", flush=True)
        return 0
    d = load()
    for t in ts:
        s = summarize(d.get(t["key"], []))
        if not s:
            print(f"· {','.join(t['ids']):22} mai misurato")
            continue
        print(f"{'✓' if s['lastOk'] else '✗'} {','.join(t['ids']):22} {speed_class(s) or '-':10} "
              f"{(s['totalMs'] or 0) / 1000:5.1f} s  {s['tokS'] or '-'} tok/s  {s['okRecent']}/{s['nRecent']} ok  {s['lastAt']}"
              + ("" if s["lastOk"] else f"  {s['lastKind']}: {s['lastError']}"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
