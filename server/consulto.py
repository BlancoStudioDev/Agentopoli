#!/usr/bin/env python3
"""Consulto diretto a un modello gratuito di OmniRoute, senza OpenCode e senza strumenti.

Serve ai modelli che non reggono il prompt di sistema di OpenCode (Groq: Qwen 3.8 27B, GPT-OSS 120B,
limite di ~8000 token al minuto). Il fascicolo va tutto nel messaggio: il modello non legge file.
Mentre lavora, l'astronauta compare ad Agentopoli (file in data/consulti, letto dal server).

    python3 server/consulto.py --chi qwen-27b --titolo "Consiglio · Qwen 3.8 27B · revisione login" < fascicolo.md
    python3 server/consulto.py --chi gpt-oss --file fascicolo.md
    python3 server/consulto.py --elenco

Uscita: la risposta su stdout. Codici: 0 ok, 1 errore del modello o della rete, 2 uso sbagliato,
3 fascicolo troppo lungo per quel modello.
Solo libreria standard. La chiave di OmniRoute si legge da file e non viene mai stampata.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import secrets
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPOOL = ROOT / "data" / "consulti"
BASE_URL = os.environ.get("OMNIROUTE_URL", "http://127.0.0.1:20128/v1").rstrip("/")
KEY_FILE = Path(os.environ.get("OMNIROUTE_KEY_FILE", str(Path.home() / ".config/omniroute/opencode-key"))).expanduser()
CHARS_PER_TOKEN = 3.0   # stima prudente per italiano e codice


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", s).strip()


def model_key(model: str) -> str:
    m = (model or "").strip().lower()
    return m[len("omniroute/"):] if m.startswith("omniroute/") else m


def load_crew() -> list[dict]:
    for p in (ROOT / "config" / "world.json", Path.home() / ".agentopoli" / "config" / "world.json"):
        if p.is_file():
            return (json.loads(p.read_text()).get("crew") or {}).get("members", [])
    return []


def find(crew: list[dict], who: str) -> dict | None:
    w = norm(who)
    for m in crew:
        if w in (norm(m["id"]), norm(m.get("name", "")), model_key(m.get("model", "")), *map(norm, m.get("aliases", []))):
            return m
    return None


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-4] + "Z"


class Spool:
    """Un file per consulto: Agentopoli lo legge e fa lavorare l'astronauta giusto."""

    def __init__(self, member: dict, title: str):
        self.path = None
        self.rec = {"id": secrets.token_hex(8), "title": title, "model": model_key(member["model"]),
                    "crew": member["id"], "state": "working", "startedAt": now_iso(), "endedAt": None, "pid": os.getpid()}
        try:
            SPOOL.mkdir(parents=True, mode=0o700, exist_ok=True)
            self.path = SPOOL / f"{int(time.time())}-{self.rec['id']}.json"
            self._write()
        except OSError:
            self.path = None   # senza cartella il consulto funziona lo stesso, solo non si vede nel mondo

    def _write(self):
        if not self.path:
            return
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.rec, ensure_ascii=False))
        os.chmod(tmp, 0o600)
        tmp.replace(self.path)

    def end(self, ok: bool):
        self.rec.update(state="done" if ok else "failed", endedAt=now_iso())
        try:
            self._write()
        except OSError:
            pass


def ask(model: str, system: str, text: str, max_tokens: int) -> str:
    key = KEY_FILE.read_text().strip()
    body = json.dumps({
        "model": model, "max_tokens": max_tokens, "temperature": 0.2,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": text}],
    }).encode()
    for attempt in (1, 2):
        req = urllib.request.Request(f"{BASE_URL}/chat/completions", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=240) as r:
                d = json.load(r)
            msg = (d.get("choices") or [{}])[0].get("message") or {}
            out = (msg.get("content") or "").strip()
            if not out:
                raise RuntimeError("risposta vuota")
            return out
        except urllib.error.HTTPError as e:
            detail = e.read()[:300].decode("utf-8", "replace")
            if e.code == 429 and attempt == 1:
                # limite al minuto di Groq: si aspetta e si riprova una volta
                wait = e.headers.get("Retry-After") or "30"
                try:
                    wait_s = min(65.0, max(2.0, float(wait)))
                except ValueError:
                    wait_s = 30.0
                print(f"limite di richieste raggiunto, riprovo tra {wait_s:.0f}s", file=sys.stderr, flush=True)
                time.sleep(wait_s)
                continue
            raise RuntimeError(f"HTTP {e.code}: {detail}") from None
    raise RuntimeError("limite di richieste ancora attivo")


def main() -> int:
    ap = argparse.ArgumentParser(description="Consulto diretto a un modello gratuito di OmniRoute")
    ap.add_argument("--chi", help="id, nome o alias dell'astronauta (es. qwen-27b, gpt-oss, 'Qwen 3.8 27B')")
    ap.add_argument("--titolo", help="titolo visibile ad Agentopoli; per il consiglio: 'Consiglio · <Nome> · <tema>'")
    ap.add_argument("--file", type=Path, help="fascicolo da leggere (altrimenti stdin)")
    ap.add_argument("--sistema", help="istruzioni di sistema (facoltative)")
    ap.add_argument("--max-output", type=int, default=None)
    ap.add_argument("--elenco", action="store_true", help="mostra gli astronauti disponibili e i loro limiti")
    a = ap.parse_args()
    crew = load_crew()
    if a.elenco or not a.chi:
        for m in crew:
            lim = f"max ~{m['maxInputTokens']} token" if m.get("maxInputTokens") else "contesto ampio"
            print(f"{m['id']:12} {m['name']:36} {m.get('via', ''):9} {lim}")
        return 0 if a.elenco else 2
    m = find(crew, a.chi)
    if not m:
        print(f"non conosco «{a.chi}»: usa --elenco", file=sys.stderr)
        return 2
    text = a.file.read_text() if a.file else sys.stdin.read()
    if not text.strip():
        print("fascicolo vuoto", file=sys.stderr)
        return 2
    system = a.sistema or (f"Sei {m['name']}, {m.get('role', 'consulente')} dell'equipaggio di Agentopoli. "
                           "Rispondi in italiano, conciso e concreto. Non hai strumenti: lavora solo sul testo che ricevi "
                           "e, se ti manca qualcosa per giudicare, dillo invece di inventare.")
    max_out = a.max_output or int(m.get("maxOutputTokens") or 4000)
    need = math.ceil((len(text) + len(system)) / CHARS_PER_TOKEN)
    budget = m.get("maxInputTokens")
    if budget and need > budget:
        print(f"fascicolo troppo lungo per {m['name']}: circa {need} token, massimo {budget}. "
              "Accorcialo (solo le parti importanti) o scegli un modello che lavora con OpenCode.", file=sys.stderr)
        return 3
    title = a.titolo or f"Consulto · {m['name']}"
    spool = Spool(m, title)
    try:
        out = ask(model_key(m["model"]), system, text, max_out)
    except Exception as e:  # noqa: BLE001
        spool.end(False)
        print(f"{m['name']} non ha risposto: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    spool.end(True)
    print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
