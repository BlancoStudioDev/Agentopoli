#!/usr/bin/env python3
"""Consulto diretto a un modello gratuito di OmniRoute, senza OpenCode e senza strumenti.

Serve ai modelli che non reggono il prompt di sistema di OpenCode (Groq: Qwen 3.8 27B, GPT-OSS 120B,
limite di ~8000 token al minuto). Il fascicolo va tutto nel messaggio: il modello non legge file.
Mentre lavora, l'astronauta compare ad Agentopoli (file in data/consulti, letto dal server).

    python3 server/consulto.py --chi qwen-27b --titolo "Consiglio · Qwen 3.8 27B · revisione login" < fascicolo.md
    python3 server/consulto.py --chi gpt-oss --file fascicolo.md
    python3 server/consulto.py --chi nemotron-ultra --revisore qwen-max --titolo "Nemotron 3 Ultra 550B · parser date" --file compito.md
    python3 server/consulto.py --chi nemotron-vl --immagine schermata.png --file domanda.md
    python3 server/consulto.py --elenco

Con --revisore la bozza passa subito a un modello più forte, che elenca i problemi e restituisce la versione
corretta (Bottega degli apprendisti: il lavoro dei Nemotron va sempre rivisto da qualcuno più in alto).

Uscita: la risposta su stdout. Codici: 0 ok, 1 errore del modello o della rete, 2 uso sbagliato,
3 fascicolo troppo lungo per quel modello, 4 bozza pronta ma revisione fallita,
5 modello da non usare adesso (quota finita, ritirato o giù: vedi strumenti.py; --forza per chiamarlo lo stesso).
Solo libreria standard. La chiave di OmniRoute si legge da file e non viene mai stampata.
"""
from __future__ import annotations

import argparse
import base64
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


def ask(model: str, system: str, text: str, max_tokens: int, image: Path | None = None) -> str:
    key = KEY_FILE.read_text().strip()
    content: object = text
    if image:
        mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}.get(image.suffix.lower(), "image/png")
        url = f"data:{mime};base64,{base64.b64encode(image.read_bytes()).decode()}"
        content = [{"type": "text", "text": text}, {"type": "image_url", "image_url": {"url": url}}]
    body = json.dumps({
        "model": model, "max_tokens": max_tokens, "temperature": 0.2,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": content}],
    }).encode()
    for attempt in (1, 2):
        req = urllib.request.Request(f"{BASE_URL}/chat/completions", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=240) as r:
                d = json.load(r)
            choice = (d.get("choices") or [{}])[0]
            msg = choice.get("message") or {}
            out = (msg.get("content") or "").strip()
            if not out:
                if choice.get("finish_reason") == "length" and attempt == 1:
                    # modello che ragiona (es. ERNIE): ha speso tutti i token nel ragionamento.
                    # Si riprova una volta con il doppio dello spazio.
                    print(f"risposta vuota: token esauriti nel ragionamento, riprovo con max_tokens={max_tokens * 2}",
                          file=sys.stderr, flush=True)
                    max_tokens *= 2
                    body = json.dumps({**json.loads(body), "max_tokens": max_tokens}).encode()
                    continue
                raise RuntimeError(f"risposta vuota (finish_reason={choice.get('finish_reason')})")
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


def availability(member: dict) -> tuple[str, list[str]] | None:
    """Verdetto attuale del modello (strumenti.py); None se non si riesce a calcolarlo."""
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import limits
        cfg = json.loads((ROOT / "config" / "world.json").read_text())
        data = limits.collect_limits(cfg)
    except Exception:  # noqa: BLE001 — il controllo non deve mai impedire il consulto per un suo errore
        return None
    for mod in data.get("models") or []:
        if member["id"] in (mod.get("ids") or []):
            return mod.get("verdict") or "usa", mod.get("verdictReasons") or []
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description="Consulto diretto a un modello gratuito di OmniRoute")
    ap.add_argument("--chi", help="id, nome o alias dell'astronauta (es. qwen-27b, gpt-oss, 'Qwen 3.8 27B')")
    ap.add_argument("--titolo", help="titolo visibile ad Agentopoli; per il consiglio: 'Consiglio · <Nome> · <tema>'")
    ap.add_argument("--file", type=Path, help="fascicolo da leggere (altrimenti stdin)")
    ap.add_argument("--sistema", help="istruzioni di sistema (facoltative)")
    ap.add_argument("--max-output", type=int, default=None)
    ap.add_argument("--revisore", help="chi rivede subito la bozza (es. qwen-max): restituisce problemi e versione corretta")
    ap.add_argument("--immagine", type=Path, help="immagine da far guardare (solo modelli con vision, es. nemotron-vl)")
    ap.add_argument("--elenco", action="store_true", help="mostra gli astronauti disponibili e i loro limiti")
    ap.add_argument("--forza", action="store_true", help="chiama anche un modello col verdetto «no» (quota finita, giù)")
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
    rv = find(crew, a.revisore) if a.revisore else None
    if a.revisore and not rv:
        print(f"non conosco il revisore «{a.revisore}»: usa --elenco", file=sys.stderr)
        return 2
    if a.immagine and not (m.get("vision") and a.immagine.is_file()):
        print(f"{m['name']} non legge immagini, oppure il file non esiste", file=sys.stderr)
        return 2
    for who in (m, rv):
        if not who:
            continue
        av = availability(who)
        if av and av[0] == "no" and not a.forza:
            print(f"{who['name']} adesso non si usa: {'; '.join(av[1]) or 'non disponibile'}. "
                  "Guarda `python3 server/strumenti.py` e scegli un altro modello.", file=sys.stderr)
            return 5
        if av and av[0] in ("riserva", "cautela"):
            print(f"attenzione, {who['name']} è «{av[0]}»: {'; '.join(av[1])}", file=sys.stderr)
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
        out = ask(model_key(m["model"]), system, text, max_out, a.immagine)
    except Exception as e:  # noqa: BLE001
        spool.end(False)
        print(f"{m['name']} non ha risposto: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    spool.end(True)
    if not rv:
        print(out)
        return 0
    # revisione di un modello più forte: la bozza da sola non si usa
    rsys = (f"Sei {rv['name']}, revisore dell'equipaggio di Agentopoli. Ricevi il compito dato a un apprendista "
            f"({m['name']}) e la sua bozza. Controlla che rispetti il compito, cerca errori, casi limite e problemi di "
            "sicurezza. Rispondi in italiano con: 1) i problemi trovati, in breve; 2) la versione corretta completa, "
            "oppure «la bozza è corretta» se non c'è niente da cambiare. Non inventare requisiti che il compito non chiede.")
    rtext = f"## Compito\n\n{text}\n\n## Bozza di {m['name']}\n\n{out}"
    tail = title.split("·", 1)[-1].strip() if "·" in title else title
    rspool = Spool(rv, f"Revisione · {rv['name']} · {tail}")
    try:
        review = ask(model_key(rv["model"]), rsys, rtext, int(rv.get("maxOutputTokens") or 8000))
    except Exception as e:  # noqa: BLE001
        rspool.end(False)
        print(f"## Bozza di {m['name']} (NON revisionata)\n\n{out}")
        print(f"{rv['name']} non ha risposto: {type(e).__name__}: {e}", file=sys.stderr)
        return 4
    rspool.end(True)
    print(f"## Bozza di {m['name']}\n\n{out}\n\n## Revisione di {rv['name']}\n\n{review}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
