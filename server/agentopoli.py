#!/usr/bin/env python3
"""Agentopoli — server del villaggio degli agenti.

Solo libreria standard. Ascolta su 127.0.0.1 (Apache fa da proxy HTTPS su agenti.blancostudio.dev).

  python3 server/agentopoli.py serve [--port 8150]
  python3 server/agentopoli.py password          imposta la password di accesso (chiude le sessioni)
  python3 server/agentopoli.py token NOME        crea il token di un reporter (es. mac) e lo stampa una volta
  python3 server/agentopoli.py state             stampa lo stato calcolato (debug)

API
  GET  /api/config            mondo (uffici, isole, consiglio)            pubblico
  GET  /api/state             stato attuale                               pubblico, ma anonimo senza login
  GET  /api/stream            stesso stato via Server-Sent Events
  GET  /api/limits            limiti di modelli e provider                solo con login
  POST /api/login {password}  → cookie di sessione 30 giorni
  POST /api/logout
  POST /api/ingest            reporter remoti (Mac): Authorization: Bearer <token>
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sys
import threading
import time
import unicodedata
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))
import collector  # noqa: E402
import limits  # noqa: E402
import sonda  # noqa: E402

WEB = ROOT / "web"
DATA = ROOT / "data"
CONFIG_PATH = ROOT / "config" / "world.json"
AUTH_PATH = DATA / "auth.json"
SESSIONS_PATH = DATA / "sessions.json"
TOKENS_PATH = DATA / "tokens.json"
SPOOL_PATH = DATA / "consulti"      # consulti diretti via OmniRoute (server/consulto.py)
REMOTE_PATH = DATA / "remote_providers.json"   # stato dei provider T3 degli altri computer (Codex del Mac), per limits.py
CITY_PATH = DATA / "city.json"      # bolle dei progetti già costruite (la città cresce e se le ricorda)
ACTIVE_STATES = ("working", "waiting", "queued")

SESSION_DAYS = 30
POLL_SECONDS = 2.0
REMOTE_STALE_SECONDS = 45
MAX_STREAMS = 40
COOKIE = "agentopoli_s"


# ───────────────────────── utilità ─────────────────────────

def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def load_json(p: Path, default):
    try:
        return json.loads(p.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def save_json(p: Path, data) -> None:
    DATA.mkdir(mode=0o700, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1))
    os.chmod(tmp, 0o600)
    tmp.replace(p)


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", s)


def load_config() -> dict:
    return json.loads(CONFIG_PATH.read_text())


def model_key(model: str) -> str:
    """Stesso modello visto da T3 (omniroute/xkiro/...) e da OmniRoute (xkiro/...)."""
    m = (model or "").strip().lower()
    return m[len("omniroute/"):] if m.startswith("omniroute/") else m


# ───────────────────────── auth ─────────────────────────

def hash_password(pw: str, salt: bytes | None = None) -> dict:
    salt = salt or secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return {"salt": salt.hex(), "hash": h.hex(), "algo": "scrypt-16384-8-1"}


def check_password(pw: str) -> bool:
    a = load_json(AUTH_PATH, None)
    if not a:
        return False
    h = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(a["salt"]), n=2**14, r=8, p=1, dklen=32)
    return hmac.compare_digest(h.hex(), a["hash"])


class Sessions:
    """Sessioni su file; se il file cambia da fuori (comando `password`) le ricarica: così la revoca vale subito."""

    def __init__(self):
        self.lock = threading.Lock()
        self.mtime = None
        self.data = {}
        self._reload()

    def _reload(self):
        try:
            m = SESSIONS_PATH.stat().st_mtime_ns
        except FileNotFoundError:
            m = None
        if m != self.mtime:
            self.data = load_json(SESSIONS_PATH, {})  # sha256(token) -> scadenza epoch
            self.mtime = m

    def _save(self):
        save_json(SESSIONS_PATH, self.data)
        self.mtime = SESSIONS_PATH.stat().st_mtime_ns

    def create(self) -> str:
        tok = secrets.token_urlsafe(32)
        with self.lock:
            self._reload()
            t = time.time()
            self.data = {k: v for k, v in self.data.items() if v > t}
            self.data[hashlib.sha256(tok.encode()).hexdigest()] = t + SESSION_DAYS * 86400
            self._save()
        return tok

    def valid(self, tok: str | None) -> bool:
        if not tok:
            return False
        with self.lock:
            self._reload()
        exp = self.data.get(hashlib.sha256(tok.encode()).hexdigest())
        return bool(exp and exp > time.time())

    def drop(self, tok: str | None) -> None:
        if not tok:
            return
        with self.lock:
            self._reload()
            self.data.pop(hashlib.sha256(tok.encode()).hexdigest(), None)
            self._save()

    def clear(self) -> None:
        with self.lock:
            self.data = {}
            self._save()


class RateLimit:
    def __init__(self, n=5, window=600):
        self.n, self.window, self.hits, self.lock = n, window, {}, threading.Lock()

    def allow(self, key: str) -> bool:
        t = time.time()
        with self.lock:
            if len(self.hits) > 2000:
                self.hits = {k: v for k, v in self.hits.items() if v and v[-1] > t - self.window}
            lst = [x for x in self.hits.get(key, []) if x > t - self.window]
            self.hits[key] = lst
            return len(lst) < self.n

    def fail(self, key: str) -> None:
        with self.lock:
            self.hits.setdefault(key, []).append(time.time())


def token_env(tok: str | None) -> str | None:
    if not tok:
        return None
    h = hashlib.sha256(tok.encode()).hexdigest()
    for name, th in load_json(TOKENS_PATH, {}).items():
        if hmac.compare_digest(th, h):
            return name
    return None


# ───────────────────────── classificazione ─────────────────────────

class Classifier:
    TAG = re.compile(r"[@\[]\s*([a-z]+)\s*\]?")

    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.offices = {o["id"]: o for o in cfg["offices"]}
        self.kw = {o["id"]: [norm(k) for k in o.get("keywords", [])] for o in cfg["offices"]}
        self.projects = {norm(k): v for k, v in cfg.get("projects", {}).items()}
        self.providers = cfg.get("providers", {})
        council = cfg["council"]
        self.council_prefix = norm(council.get("titlePrefix", "Consiglio"))
        self.members = council["members"]                       # Gran Consiglio
        self.crew = {m["id"]: m for m in (cfg.get("crew") or {}).get("members", [])}
        # seggi: Gran Consiglio + membri dei consigli minori
        self.seats = {m["id"] for m in self.members}
        for ch in council.get("minor", []):
            self.seats.update(i for i in ch.get("members", []) if i in self.crew)
        self.reserve_of = {m["reserve"]: m["id"] for m in self.members if m.get("reserve")}
        self.by_model: dict[str, str] = {}
        names = []
        for m in [*self.members, *self.crew.values()]:
            if m.get("model"):
                self.by_model.setdefault(model_key(m["model"]), m["id"])
            for n in [m.get("name", ""), *m.get("aliases", [])]:
                if n and len(n) >= 4:
                    names.append((norm(n), m["id"]))
        self.names = sorted(names, key=lambda x: -len(x[0]))
        self._cache: dict = {}

    def _score(self, text: str, weight: int, scores: dict) -> None:
        t = " " + norm(text) + " "
        for oid, kws in self.kw.items():
            for k in kws:
                # parola che inizia con la radice (evita 'api' dentro 'capire')
                if re.search(r"(?<![a-z0-9])" + re.escape(k), t):
                    scores[oid] = scores.get(oid, 0) + weight

    def specialty(self, title: str, first: str, project: str) -> str | None:
        key = (title, first, project)
        if key in self._cache:
            return self._cache[key]
        if len(self._cache) > 5000:
            self._cache.clear()
        self._cache[key] = out = self._specialty(title, first, project)
        return out

    def _specialty(self, title: str, first: str, project: str) -> str | None:
        for src in (title, first[:80]):
            for m in self.TAG.finditer(norm(src)):
                if m.group(1) in self.offices:
                    return m.group(1)
        scores: dict[str, int] = {}
        self._score(title, 3, scores)
        self._score(first, 1, scores)
        p = self.projects.get(norm(project))
        if p:
            scores[p] = scores.get(p, 0) + 2
        if not scores:
            return None
        best = max(scores.items(), key=lambda kv: kv[1])
        return best[0] if best[1] >= 2 else None

    def _who_in_title(self, title: str) -> str | None:
        t = norm(title)
        return next((mid for n, mid in self.names if n in t), None)

    def place(self, task: dict) -> dict:
        title, first, project = task.get("title", ""), task.get("firstText", ""), task.get("project", "")
        spec = self.specialty(title, first, project)
        prov = task.get("provider") or ""
        island = (self.providers.get(prov) or {}).get("island", "claude")
        # chi è: dal modello (sicuro), altrimenti nessuno
        who = self.by_model.get(model_key(task.get("model", "")))
        crew = who if who in self.crew else None
        if norm(title).startswith(self.council_prefix):
            # seggio: il suo, oppure quello per cui fa da riserva, oppure dal nome nel titolo, oppure dal provider
            seat = who if who in self.seats else self.reserve_of.get(who)
            if not seat:
                named = self._who_in_title(title)
                seat = named if named in self.seats else self.reserve_of.get(named)
            if not seat:
                seat = next((m["id"] for m in self.members if m["provider"].split("_")[0] == prov.split("_")[0]), None)
            if not crew and seat in self.crew:
                crew = seat
            return {"place": "consiglio", "seat": seat, "crew": crew, "specialty": spec}
        if island != "claude":
            return {"place": island, "specialty": spec, "crew": crew}
        return {"place": spec or "coworking", "specialty": spec}


# ───────────────────────── città dei progetti ─────────────────────────

class City:
    """Una bolla per progetto, costruita la prima volta che qualcuno ci lavora e mai demolita."""

    MAX_THREADS = 3000

    def __init__(self):
        d = load_json(CITY_PATH, None)
        self.bubbles: dict = (d or {}).get("bubbles", {}) if isinstance(d, dict) else {}
        self.dirty = False

    @staticmethod
    def key(project: str) -> str:
        return norm(project).strip()

    def get(self, project: str) -> dict | None:
        return self.bubbles.get(self.key(project))

    def ensure(self, project: str, when: str) -> dict:
        k = self.key(project)
        b = self.bubbles.get(k)
        if b is None:
            lot = max((x.get("lot", -1) for x in self.bubbles.values()), default=-1) + 1
            b = {"id": "b" + hashlib.sha256(("agentopoli-bolla" + k).encode()).hexdigest()[:10],
                 "name": project.strip()[:80], "lot": lot, "builtAt": when, "lastActive": when, "threads": []}
            self.bubbles[k] = b
            self.dirty = True
        return b

    def touch(self, b: dict, thread_id: str, active: bool, when: str) -> None:
        h = hashlib.sha256(thread_id.encode()).hexdigest()[:10]
        if h not in b["threads"]:
            b["threads"].append(h)
            del b["threads"][:-self.MAX_THREADS]
            self.dirty = True
        if active and b.get("lastActive", "") < when[:16]:
            b["lastActive"] = when[:16] + ":00Z" if len(when) >= 16 else when
            self.dirty = True

    def save(self) -> None:
        if self.dirty:
            save_json(CITY_PATH, {"version": 1, "bubbles": self.bubbles})
            self.dirty = False

    def public_list(self, active_by_bubble: dict, reveal: bool) -> list:
        out = []
        for b in sorted(self.bubbles.values(), key=lambda x: x["lot"]):
            out.append({"id": b["id"], "lot": b["lot"], "name": b["name"] if reveal else f"Progetto {b['lot'] + 1}",
                        "builtAt": b.get("builtAt"), "lastActive": b.get("lastActive"),
                        "threads": len(b.get("threads", [])), "active": active_by_bubble.get(b["id"], 0)})
        return out


# ───────────────────────── stato ─────────────────────────

class Launchpad:
    """Rampa delle consegne: ogni push verso GitHub (o un altro remoto) fatto da questo server fa partire il razzo.
    I push si riconoscono dal reflog dei rami remoti ("update by push"), così un fetch o un pull non contano."""

    SCAN_SECONDS = 20
    KEEP_DAYS = 7

    def __init__(self):
        self.events: list[dict] = []
        self._at = 0.0
        self._counts: dict[str, int] = {}

    def scan(self, cfg: dict) -> list[dict]:
        if time.time() - self._at < self.SCAN_SECONDS:
            return self.events
        self._at = time.time()
        roots = (cfg.get("launchpad") or {}).get("roots") or ["~/code"]
        since = time.time() - self.KEEP_DAYS * 86400
        out = []
        for root in roots:
            base = Path(root).expanduser()
            if not base.is_dir():
                continue
            for git in base.glob("*/.git"):
                logs = git / "logs" / "refs" / "remotes"
                if not logs.is_dir():
                    continue
                for f in logs.rglob("*"):
                    if not f.is_file() or f.name == "HEAD":
                        continue
                    try:
                        lines = f.read_text(errors="replace").splitlines()[-30:]
                    except OSError:
                        continue
                    for line in lines:
                        head, _, msg = line.partition("\t")
                        if not msg.startswith("update by push"):
                            continue
                        parts = head.split()
                        try:
                            old, new, ts = parts[0], parts[1], int(parts[-2])
                        except (IndexError, ValueError):
                            continue
                        if ts < since:
                            continue
                        repo = git.parent.name
                        eid = hashlib.sha256(f"{repo}:{f}:{new}:{ts}".encode()).hexdigest()[:12]
                        out.append({"id": eid, "repo": repo, "branch": str(f.relative_to(logs)).split("/", 1)[-1], "newBranch": set(old) == {"0"}, "at": collector._iso(datetime.fromtimestamp(ts, timezone.utc)),
                                    "commits": self._count(git.parent, old, new, eid)})
        out.sort(key=lambda e: e["at"])
        self.events = out[-15:]
        return self.events

    def _count(self, repo: Path, old: str, new: str, eid: str) -> int:
        if eid in self._counts:
            return self._counts[eid]
        if set(old) == {"0"}:
            return 0          # ramo nuovo: il conteggio comprenderebbe tutta la storia, si mostra «nuovo ramo»
        rng = f"{old}..{new}"
        try:
            import subprocess
            r = subprocess.run(["git", "-C", str(repo), "rev-list", "--count", rng], capture_output=True, text=True, timeout=5)
            n = int(r.stdout.strip() or 0)
        except Exception:  # noqa: BLE001
            n = 0
        self._counts[eid] = n
        return n


class Limits:
    """Limiti dei provider e dei modelli, riletti al massimo una volta al minuto.

    Le fonti (cache di T3, database di OmniRoute) cambiano lentamente: una copia in memoria
    evita di interrogare il disco a ogni richiesta e tiene la risposta sotto i 50 ms.
    """

    TTL = 60.0

    def __init__(self):
        self.lock = threading.Lock()
        self.at = 0.0
        self.data: dict | None = None

    def get(self, cfg: dict) -> dict:
        with self.lock:
            if self.data is not None and time.time() - self.at < self.TTL:
                return self.data
            try:
                data = limits.collect_limits(cfg)
            except Exception as e:  # noqa: BLE001 — la pagina dei limiti non deve mai rompere il server
                print("limiti illeggibili:", type(e).__name__, e, file=sys.stderr, flush=True)
                if self.data is not None:
                    return self.data
                data = {"updatedAt": collector._iso(now_utc()), "providers": [], "models": [], "alerts": [
                    {"level": "error", "provider": "", "text": "Limiti non leggibili: riprova tra poco."}]}
            self.data, self.at = data, time.time()
            return data


class World:
    def __init__(self):
        self.lock = threading.Lock()
        self.cfg = load_config()
        self.cfg_mtime = CONFIG_PATH.stat().st_mtime
        self.classifier = Classifier(self.cfg)
        self.remote: dict[str, dict] = {}   # env -> {"snap":..., "seen": epoch}
        self.city = City()
        self.launchpad = Launchpad()
        self.sticky: dict[str, str] = {}     # task id -> bolla in cui lavora (resta lì finché il task non sparisce)
        self.local: dict = {"tasks": [], "today": []}
        self.local_err: str | None = None
        self.version = 0
        self.full: dict = {}
        self.public: dict = {}
        self.cond = threading.Condition()

    def reload_config_if_changed(self):
        try:
            m = CONFIG_PATH.stat().st_mtime
            if m != self.cfg_mtime:
                self.cfg = load_config()
                self.classifier = Classifier(self.cfg)
                self.cfg_mtime = m
        except Exception as e:  # noqa: BLE001
            print("config non valida:", e, file=sys.stderr)

    def remote_providers(self) -> dict:
        """Provider T3 degli altri computer (oggi Codex del Mac).

        {"envs": {env: ultimo contatto}, "providers": {pid: {"env", "seen", "cache"}}}; "seen" in epoch."""
        envs, provs = {}, {}
        with self.lock:
            for env, r in self.remote.items():
                envs[env] = r["seen"]
                for pid, cache in ((r.get("snap") or {}).get("providerCaches") or {}).items():
                    if pid not in provs or r["seen"] > provs[pid]["seen"]:
                        provs[pid] = {"env": env, "seen": r["seen"], "cache": cache}
        return {"envs": envs, "providers": provs}

    def ingest(self, env: str, snap: dict):
        with self.lock:
            self.remote[env] = {"snap": snap, "seen": time.time()}
        # per strumenti.py e la pagina dei limiti: al massimo ogni 30 s
        if time.time() - getattr(self, "_remote_saved", 0) > 30:
            self._remote_saved = time.time()
            try:
                save_json(REMOTE_PATH, self.remote_providers())
            except Exception as e:  # noqa: BLE001
                print("stato remoto non salvato:", type(e).__name__, e, file=sys.stderr, flush=True)
        try:
            self.rebuild()
        except Exception as e:  # noqa: BLE001
            print("errore ricostruendo lo stato dopo ingest:", type(e).__name__, e, file=sys.stderr, flush=True)

    def poll_local(self):
        try:
            self._t3 = collector.collect(collector.default_db(), env="server")
            self.local_err = None
        except Exception as e:  # noqa: BLE001 — si tiene l'ultima lettura buona
            self.local_err = f"{type(e).__name__}: {e}"
        local = dict(getattr(self, "_t3", None) or {"tasks": [], "today": []})
        # consulti diretti via OmniRoute (Commissione Lampo e simili): non sono thread di T3
        try:
            st, td = collector.collect_spool(SPOOL_PATH, env="server")
            local["tasks"] = local.get("tasks", []) + st
            local["today"] = local.get("today", []) + td
        except Exception as e:  # noqa: BLE001
            print("consulti illeggibili:", type(e).__name__, e, file=sys.stderr, flush=True)
        self.local = local

    def rebuild(self):
        self.reload_config_if_changed()
        with self.lock:
            envs = {"server": {"online": self.local_err is None, "lastSeen": collector._iso(now_utc()), "error": self.local_err}}
            tasks = [dict(t) for t in self.local.get("tasks", [])]
            today = list(self.local.get("today", []))
            for env, r in self.remote.items():
                fresh = time.time() - r["seen"] < REMOTE_STALE_SECONDS
                envs[env] = {"online": fresh, "lastSeen": collector._iso(datetime.fromtimestamp(r["seen"], timezone.utc))}
                if fresh:
                    for t in r["snap"].get("tasks", []):
                        t = dict(t)
                        t["env"] = env
                        tasks.append(t)
                    today += r["snap"].get("today", [])

        for t in tasks:
            t.update(self.classifier.place(t))
            # il cellulare usa T3 Code di blancoserver: lo mostriamo come dispositivo a sé
            t["device"] = "mobile" if t.get("via") == "mobile" else t["env"]
            for h in t.get("helpers", []):
                h["specialty"] = self.classifier.specialty(h.get("title", ""), h.get("text", ""), "")
                h.pop("text", None)
            t.pop("firstText", None)

        # ── città: costruzione delle bolle e coworking dei progetti ──
        city_cfg = self.cfg.get("city") or {}
        exclude = {norm(x).strip() for x in city_cfg.get("exclude", ["No project", ""])}
        team_min = max(2, int(city_cfg.get("teamMin", 2)))
        now_iso = collector._iso(now_utc())
        with self.lock:
            for t in tasks:
                proj = t.get("project") or ""
                if City.key(proj) in exclude:
                    continue
                b = self.city.ensure(proj, now_iso)
                self.city.touch(b, t["id"], t["state"] in ACTIVE_STATES, now_iso)
            for r in today:
                proj = r.get("project") or ""
                if City.key(proj) in exclude or not r.get("thread"):
                    continue
                self.city.touch(self.city.ensure(proj, now_iso), r["thread"], False, now_iso)
            active_by_proj: dict[str, int] = {}
            for t in tasks:
                k = City.key(t.get("project") or "")
                if t["state"] in ACTIVE_STATES and t["place"] != "consiglio" and k not in exclude:
                    active_by_proj[k] = active_by_proj.get(k, 0) + 1
            active_by_bubble: dict[str, int] = {}
            for t in tasks:
                k = City.key(t.get("project") or "")
                if t["place"] == "consiglio" or k in exclude:
                    continue
                b = self.city.bubbles.get(k)
                if not b:
                    continue
                if active_by_proj.get(k, 0) >= team_min or self.sticky.get(t["id"]) == b["id"]:
                    t["office"] = t["place"]          # dove lavorerebbe da solo
                    t["place"] = "bolla:" + b["id"]
                    self.sticky[t["id"]] = b["id"]
                    if t["state"] in ACTIVE_STATES:
                        active_by_bubble[b["id"]] = active_by_bubble.get(b["id"], 0) + 1
            ids = {t["id"] for t in tasks}
            self.sticky = {k: v for k, v in self.sticky.items() if k in ids}
            try:
                self.city.save()
            except OSError as e:
                print("città non salvata:", e, file=sys.stderr, flush=True)
            city_full = self.city.public_list(active_by_bubble, True)
            city_public = self.city.public_list(active_by_bubble, False)

        try:
            launches = list(self.launchpad.scan(self.cfg))
        except Exception as e:  # noqa: BLE001
            print("rampa illeggibile:", type(e).__name__, e, file=sys.stderr, flush=True)
            launches = []

        stats: dict[str, int] = {}
        seen_threads = set()
        for r in today:
            key = r.get("thread") or r.get("title")
            if key in seen_threads:
                continue
            seen_threads.add(key)
            pl = self.classifier.place({"title": r.get("title", ""), "project": r.get("project", ""), "provider": r.get("provider", ""), "firstText": ""})
            stats[pl["place"]] = stats.get(pl["place"], 0) + 1

        state = {
            "now": collector._iso(now_utc()),
            "envs": envs,
            "tasks": sorted(tasks, key=lambda t: t.get("startedAt") or ""),
            "todayByPlace": stats,
            "todayTotal": len(seen_threads),
            "council": {"active": bool(self.cfg["council"].get("active")),
                        "inSession": any(t["place"] == "consiglio" and t["state"] in ("working", "waiting", "queued") for t in tasks)},
            "city": city_full,
            "launches": launches,
        }
        public = dict(state)
        public["city"] = city_public
        public["launches"] = [{"id": e["id"], "at": e["at"], "commits": e["commits"], "newBranch": e["newBranch"], "repo": None, "branch": None} for e in launches]
        public["envs"] = {k: {"online": v["online"], "lastSeen": v.get("lastSeen")} for k, v in envs.items()}
        public["tasks"] = [self._redact(t) for t in tasks]
        public["tasks"].sort(key=lambda t: t.get("startedAt") or "")
        sig = json.dumps([state["tasks"], stats, state["council"], city_full, launches, {k: v["online"] for k, v in envs.items()}],
                         sort_keys=True, default=str)
        with self.cond:
            changed = sig != getattr(self, "_sig", None)
            self._sig = sig
            self.full, self.public = state, public
            if changed:
                self.version += 1
            self.cond.notify_all()

    @staticmethod
    def _redact(t: dict) -> dict:
        keep = ("id", "env", "device", "via", "provider", "model", "state", "place", "office", "seat", "crew", "specialty",
                "parentId", "startedAt", "endedAt")
        r = {k: t.get(k) for k in keep}
        # id anonimo ma stabile (non rivela l'id del thread)
        r["id"] = "t" + hashlib.sha256(("agentopoli" + t["id"]).encode()).hexdigest()[:12]
        if t.get("parentId"):
            r["parentId"] = "t" + hashlib.sha256(("agentopoli" + t["parentId"]).encode()).hexdigest()[:12]
        r["title"] = None
        r["project"] = None
        r["activity"] = {"kind": (t.get("activity") or {}).get("kind", "think"), "text": ""}
        r["helpers"] = [{"title": None, "specialty": h.get("specialty")} for h in t.get("helpers", [])]
        return r

    def loop(self):
        while True:
            try:
                self.poll_local()
                self.rebuild()
            except Exception as e:  # noqa: BLE001 — il ciclo non deve mai morire
                print("errore nel ciclo di aggiornamento:", type(e).__name__, e, file=sys.stderr, flush=True)
            time.sleep(POLL_SECONDS)


WORLD: World
SESSIONS: Sessions
LIMITS = Limits()
LOGIN_RL = RateLimit()
STREAMS = threading.BoundedSemaphore(MAX_STREAMS)
LOGIN_SLOTS = threading.BoundedSemaphore(4)


# ───────────────────────── HTTP ─────────────────────────

SEC_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
                               "script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "Agentopoli/1.0"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if os.environ.get("AGENTOPOLI_ACCESS_LOG"):
            super().log_message(fmt, *args)

    # helpers
    def client_ip(self) -> str:
        # Apache aggiunge l'IP vero in fondo: i valori prima possono essere falsificati dal client
        xf = self.headers.get("X-Forwarded-For")
        return (xf.split(",")[-1].strip() if xf else self.client_address[0])

    def cookie(self, name: str) -> str | None:
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    def authed(self) -> bool:
        return SESSIONS.valid(self.cookie(COOKIE))

    def send(self, code: int, body: bytes, ctype: str, extra: dict | None = None, cache: str = "no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        for k, v in SEC_HEADERS.items():
            self.send_header(k, v)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, code: int, obj, extra: dict | None = None):
        self.send(code, json.dumps(obj, ensure_ascii=False).encode(), "application/json; charset=utf-8", extra)

    def body_json(self, limit=2_000_000):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > limit:
            raise ValueError("corpo mancante o troppo grande")
        return json.loads(self.rfile.read(n))

    def secure_cookie(self) -> str:
        if os.environ.get("AGENTOPOLI_SECURE") == "1":
            return "; Secure"
        proto = self.headers.get("X-Forwarded-Proto", "")
        return "; Secure" if proto == "https" else ""

    # routes
    def do_HEAD(self):
        if urlparse(self.path).path == "/api/stream":
            return self.json(405, {"error": "usa GET"})
        self.do_GET()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/config":
            return self.json(200, public_config(WORLD.cfg))
        if path == "/api/me":
            return self.json(200, {"authed": self.authed(), "passwordSet": AUTH_PATH.exists()})
        if path == "/api/state":
            return self.json(200, WORLD.full if self.authed() else WORLD.public)
        if path == "/api/limits":
            if not self.authed():
                return self.json(401, {"error": "Accedi per vedere i limiti dei modelli."})
            return self.json(200, LIMITS.get(WORLD.cfg))
        if path == "/api/stream":
            return self.stream()
        if path == "/healthz":
            return self.json(200, {"ok": True, "version": WORLD.version})
        return self.static(path)

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/login":
                if not LOGIN_SLOTS.acquire(timeout=5):
                    return self.json(503, {"error": "Troppe richieste: riprova tra poco."})
                try:
                    return self.login()
                finally:
                    LOGIN_SLOTS.release()
            if path == "/api/logout":
                SESSIONS.drop(self.cookie(COOKIE))
                return self.json(200, {"ok": True}, {"Set-Cookie": f"{COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict{self.secure_cookie()}"})
            if path == "/api/ingest":
                auth = self.headers.get("Authorization", "")
                env = token_env(auth[7:].strip() if auth.startswith("Bearer ") else None)
                if not env:
                    return self.json(401, {"error": "token non valido"})
                snap = clean_snapshot(self.body_json(), env)
                if snap is None:
                    return self.json(400, {"error": "formato non valido"})
                WORLD.ingest(env, snap)
                return self.json(200, {"ok": True, "env": env})
        except (ValueError, json.JSONDecodeError) as e:
            return self.json(400, {"error": str(e)})
        return self.json(404, {"error": "non trovato"})

    def login(self):
        ip = self.client_ip()
        if not LOGIN_RL.allow(ip):
            return self.json(429, {"error": "Troppi tentativi: riprova tra qualche minuto."})
        data = self.body_json(10_000)
        if not isinstance(data, dict) or not check_password(str(data.get("password", ""))):
            LOGIN_RL.fail(ip)
            return self.json(401, {"error": "Password non corretta."})
        tok = SESSIONS.create()
        c = f"{COOKIE}={tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_DAYS * 86400}{self.secure_cookie()}"
        return self.json(200, {"ok": True}, {"Set-Cookie": c})

    def stream(self):
        if not STREAMS.acquire(blocking=False):
            return self.json(503, {"error": "troppe connessioni"})
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Connection", "close")
            for k, v in SEC_HEADERS.items():
                self.send_header(k, v)
            self.end_headers()
            seen = -1
            last_beat = 0.0
            deadline = time.time() + 900  # il browser si riconnette da solo
            was_authed = None
            while time.time() < deadline:
                with WORLD.cond:
                    if WORLD.version == seen:
                        WORLD.cond.wait(timeout=15)
                    v = WORLD.version
                authed = self.authed()   # ricontrollato a ogni giro: logout e cambio password valgono subito
                if authed != was_authed:
                    seen, was_authed = -1, authed
                st = WORLD.full if authed else WORLD.public
                if v != seen:
                    payload = json.dumps(st, ensure_ascii=False)
                    self.wfile.write(f"event: state\ndata: {payload}\n\n".encode())
                    self.wfile.flush()
                    seen = v
                    last_beat = time.time()
                elif time.time() - last_beat > 14:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    last_beat = time.time()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        finally:
            STREAMS.release()
            self.close_connection = True

    def static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        p = (WEB / path.lstrip("/")).resolve()
        if not p.is_relative_to(WEB.resolve()) or not p.is_file() or any(part.startswith(".") for part in p.relative_to(WEB.resolve()).parts):
            return self.json(404, {"error": "non trovato"})
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        cache = "public, max-age=604800, immutable" if "/vendor/" in str(p) else "no-cache"
        return self.send(200, p.read_bytes(), ctype, cache=cache)


STATES = {"working", "waiting", "queued", "done", "failed", "stopped"}


def _s(v, n=200) -> str:
    return v[:n] if isinstance(v, str) else ""


def clean_snapshot(snap, env: str) -> dict | None:
    """Normalizza quello che manda un reporter remoto: campi noti, tipi giusti, lunghezze limitate."""
    if not isinstance(snap, dict) or not isinstance(snap.get("tasks"), list):
        return None
    tasks = []
    for t in snap["tasks"][:200]:
        if not isinstance(t, dict) or not isinstance(t.get("id"), str) or t.get("state") not in STATES:
            continue
        act = t.get("activity") if isinstance(t.get("activity"), dict) else {}
        helpers = [h for h in t["helpers"] if isinstance(h, dict)][:6] if isinstance(t.get("helpers"), list) else []
        tasks.append({
            "id": f"{env}:{_s(t['id'], 120).split(':', 1)[-1]}", "env": env, "via": _s(t.get("via"), 20) or "desktop",
            "provider": _s(t.get("provider"), 40), "model": _s(t.get("model"), 80), "project": _s(t.get("project"), 120),
            "title": _s(t.get("title"), 120), "firstText": _s(t.get("firstText"), 400), "state": t["state"],
            "activity": {"kind": _s(act.get("kind"), 20) or "think", "text": _s(act.get("text"), 100)},
            "helpers": [{"title": _s(h.get("title"), 90), "text": _s(h.get("text"), 400)} for h in helpers],
            "parentId": f"{env}:{_s(t['parentId'], 120).split(':', 1)[-1]}" if isinstance(t.get("parentId"), str) else None,
            "startedAt": _s(t.get("startedAt"), 40) or None, "endedAt": _s(t.get("endedAt"), 40) or None,
        })
    today = []
    for r in (snap["today"][:2000] if isinstance(snap.get("today"), list) else []):
        if isinstance(r, dict):
            today.append({"title": _s(r.get("title"), 120), "project": _s(r.get("project"), 120),
                          "provider": _s(r.get("provider"), 40), "status": _s(r.get("status"), 20),
                          "thread": _s(r.get("thread"), 120)})
    caches = {}
    raw = snap.get("providerCaches") if isinstance(snap.get("providerCaches"), dict) else {}
    g = raw.get("_guard")
    if isinstance(g, dict):
        left = g.get("left")
        caches["_guard"] = {"minLeft": g.get("minLeft") if isinstance(g.get("minLeft"), (int, float)) else None,
                            "off": bool(g.get("off")), "at": _s(g.get("at"), 40) or None,
                            "left": left if isinstance(left, (int, float)) else None,
                            "resetsAt": _s(g.get("resetsAt"), 40) or None}
    for pid in ("codex", "codex_consiglio"):
        c = raw.get(pid)
        if not isinstance(c, dict):
            continue
        usage = c.get("usageLimits") if isinstance(c.get("usageLimits"), dict) else {}
        windows = []
        for w in (usage.get("windows") or [])[:6] if isinstance(usage.get("windows"), list) else []:
            if isinstance(w, dict):
                used = w.get("usedPercent")
                windows.append({"id": _s(w.get("id"), 30), "kind": _s(w.get("kind"), 30), "label": _s(w.get("label"), 40),
                                "usedPercent": used if isinstance(used, (int, float)) else None,
                                "resetsAt": _s(w.get("resetsAt"), 40) or None, "isExhausted": bool(w.get("isExhausted"))})
        caches[pid] = {"enabled": bool(c.get("enabled", True)), "status": _s(c.get("status"), 30),
                       "checkedAt": _s(c.get("checkedAt"), 40) or None, "authStatus": _s(c.get("authStatus"), 30),
                       "message": _s(c.get("message"), 160),
                       "models": [_s(m, 60) for m in (c.get("models") or [])[:40] if isinstance(m, str)] if isinstance(c.get("models"), list) else [],
                       "usageLimits": {"checkedAt": _s(usage.get("checkedAt"), 40) or None,
                                       "unavailable": bool(usage.get("unavailable")), "windows": windows}}
    return {"tasks": tasks, "today": today, "providerCaches": caches}


def public_config(cfg: dict) -> dict:
    c = json.loads(json.dumps(cfg))
    for o in c["offices"]:
        o.pop("keywords", None)
    c.pop("projects", None)
    return c


# ───────────────────────── CLI ─────────────────────────

def cmd_serve(a):
    global WORLD, SESSIONS
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    WORLD = World()
    SESSIONS = Sessions()
    WORLD.poll_local()
    WORLD.rebuild()
    threading.Thread(target=WORLD.loop, daemon=True).start()
    if not os.environ.get("AGENTOPOLI_NO_SONDA"):
        sonda.Prober().start()   # misura velocità e disponibilità dei modelli, uno alla volta
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    srv.daemon_threads = True
    print(f"Agentopoli su http://{a.host}:{a.port}", flush=True)
    srv.serve_forever()


def cmd_password(a):
    pw = os.environ.get("AGENTOPOLI_PASSWORD") or getpass.getpass("Nuova password: ")
    if len(pw) < 8:
        sys.exit("almeno 8 caratteri")
    if not os.environ.get("AGENTOPOLI_PASSWORD") and getpass.getpass("Ripeti: ") != pw:
        sys.exit("le password non coincidono")
    save_json(AUTH_PATH, hash_password(pw))
    Sessions().clear()
    print("Password salvata (solo l'hash). Sessioni aperte chiuse.")


def cmd_token(a):
    tok = "ag_" + secrets.token_urlsafe(32)
    t = load_json(TOKENS_PATH, {})
    t[a.name] = hashlib.sha256(tok.encode()).hexdigest()
    save_json(TOKENS_PATH, t)
    out = DATA / f".token-{a.name}"
    out.write_text(tok + "\n")
    os.chmod(out, 0o600)
    print(f"Token per '{a.name}' salvato in {out} (copialo sul dispositivo in ~/.agentopoli-token).")


def cmd_state(a):
    global WORLD
    WORLD = World()
    WORLD.poll_local()
    WORLD.rebuild()
    print(json.dumps(WORLD.full, ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser(prog="agentopoli")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=int(os.environ.get("AGENTOPOLI_PORT", 8150)))
    s.set_defaults(fn=cmd_serve)
    sub.add_parser("password").set_defaults(fn=cmd_password)
    t = sub.add_parser("token")
    t.add_argument("name")
    t.set_defaults(fn=cmd_token)
    sub.add_parser("state").set_defaults(fn=cmd_state)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
