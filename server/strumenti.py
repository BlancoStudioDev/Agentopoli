#!/usr/bin/env python3
"""Cassetta degli attrezzi del presidente: quali modelli si possono usare adesso, e come.

Prima di affidare un lavoro a un modello (Consiglio, subagente, consulto) guarda qui. Ogni modello ha un verdetto:
  usa       disponibile, veloce abbastanza, risponde davvero
  cautela   funziona ma con un limite: quota quasi finita, lento, a volte non risponde
  riserva   solo se non c'è altro: lentissimo o risponde meno di metà delle volte
  no        quota finita, ritirato o fuori servizio: non chiamarlo (c'è scritto quando torna)

La velocità viene dalla sonda (sonda.py: stessa domanda breve a tutti, ogni qualche ora); «nei lavori veri»
viene dal traffico degli ultimi 7 giorni in OmniRoute; le regole delle quote da config/provider_facts.json.

    python3 server/strumenti.py              tutto, raggruppato per verdetto
    python3 server/strumenti.py --chi glm    un modello nel dettaglio (id dell'equipaggio o del Consiglio)
    python3 server/strumenti.py --json       per i programmi
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))

import limits  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
TZ = ZoneInfo("Europe/Rome")
TITLES = {"usa": "DA USARE", "cautela": "CON CAUTELA", "riserva": "SOLO DI RISERVA (se non c'è altro)", "no": "NON USARE ADESSO"}
MARK = {"usa": "✓", "cautela": "!", "riserva": "~", "no": "✗"}
PMARK = {"ok": "✓", "warning": "!", "exhausted": "✗", "error": "✗", "disabled": "·"}


def when(iso: str | None) -> str:
    if not iso:
        return ""
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(TZ)
    except ValueError:
        return iso
    now = datetime.now(timezone.utc).astimezone(TZ)
    hours = (dt - now).total_seconds() / 3600
    rel = f"tra {round(hours * 60)} min" if 0 < hours < 1 else f"tra {round(hours)} h" if 0 < hours < 48 else ""
    return dt.strftime("%d/%m %H:%M") + (f" ({rel})" if rel else "")


def speed_text(m: dict) -> str:
    s = m.get("speed")
    if not s:
        return "non misurato" if m["provider"] not in ("claudeAgent", "antigravity", "codex") else "—"
    if s.get("totalMs") is None:
        return "mai riuscito: " + limits.KIND_TEXT.get(s.get("lastKind"), s.get("lastKind") or "?")
    t = s["totalMs"] / 1000
    txt = f"{s['class']} {t:.0f} s" if t >= 10 else f"{s['class']} {t:.1f} s"
    if s.get("tokS"):
        txt += f" · {s['tokS']:.0f} tok/s"
    if s.get("thinks"):
        txt += " · ragiona"
    return txt


def ctx_text(m: dict) -> str:
    if m.get("requestCap"):
        return f"max {limits._ctx_text(m['requestCap'])}/rich."
    parts = []
    if m.get("context"):
        parts.append(limits._ctx_text(m["context"]))
    if m.get("maxInputTokens"):
        parts.append(f"fasc. {limits._ctx_text(m['maxInputTokens'])}")
    return " · ".join(parts) or "?"


def reset_text(m: dict) -> str:
    if m["verdict"] == "no":
        for r in m.get("verdictReasons") or []:
            if "torna" in r:
                return r[r.index("torna"):]
        if m["status"] == "exhausted" and m.get("resetsAt"):
            return "torna " + when(m["resetsAt"])
        if m["status"] == "exhausted" and m.get("nextResetAt"):
            return "torna " + when(m["nextResetAt"])
        return ""
    if m.get("resetsAt"):
        return "si azzera " + when(m["resetsAt"])
    if m.get("nextResetAt"):
        return "si azzera " + when(m["nextResetAt"])
    return ""


def traffic_text(m: dict) -> str:
    t = m.get("traffic")
    if not t or not t["calls"]:
        return ""
    med = f", di solito {limits._secs(t['medianMs'])}" if t.get("medianMs") else ""
    return f"lavori veri 7 gg: {t['ok']}/{t['calls']} riusciti{med}"


def print_table(d: dict) -> None:
    print(f"Strumenti di Agentopoli · {when(d['updatedAt'])}\n")
    print("PROVIDER")
    for p in d["providers"]:
        if p["status"] == "disabled":
            continue
        reset = f" · si azzera {when(p['nextResetAt'])}" if p.get("nextResetAt") and p["status"] != "exhausted" else ""
        print(f"  {PMARK.get(p['status'], '?')} {p['label']:<26} {p.get('summary') or ''}{reset}")
        for line in p.get("lines") or []:
            print(f"      {line['label']}: {line['text']}")
        if p.get("rules"):
            print(f"      regole: {p['rules']}")
    groups: dict[str, list[dict]] = {}
    # solo i modelli del mondo (Consiglio ed equipaggio): sono quelli che si possono chiamare per nome
    others = [m for m in d["models"] if not m.get("ids")]
    for m in d["models"]:
        if m.get("ids"):
            groups.setdefault(m["verdict"], []).append(m)
    for v in limits.VERDICT_ORDER:
        ms = groups.get(v) or []
        if not ms:
            continue
        print(f"\n{TITLES[v]} · {len(ms)}")
        for m in ms:
            ids = ",".join(m.get("ids") or []) or "—"
            print(f"  {MARK[v]} {m['label'][:30]:<30} {ids[:22]:<22} {m['providerLabel'][:16]:<16} {speed_text(m):<34} {ctx_text(m):<14} {reset_text(m)}")
            extra = [r for r in (m.get("verdictReasons") or [])]
            tt = traffic_text(m)
            if tt:
                extra.append(tt)
            if extra:
                print(f"      {' · '.join(extra)}")
    if others:
        print(f"\n({len(others)} altri modelli visti in OmniRoute ma fuori dal mondo: --json per vederli)")
    print("\nVelocità: tempo per contare fino a 30 (fulmineo <3 s, veloce <10, medio <30, lento <90, lentissimo oltre).")
    print("Contesto: finestra del modello · fasc. = quanto testo gli diamo al massimo nel consulto.")


def print_one(d: dict, who: str) -> int:
    w = who.lower()
    found = [m for m in d["models"] if w in [i.lower() for i in m.get("ids") or []] or w in m["id"].lower() or w in m["label"].lower()]
    if not found:
        print(f"Nessun modello per «{who}».", file=sys.stderr)
        return 2
    for m in found:
        print(f"{m['label']} · {m['providerLabel']} · {m['id']}")
        print(f"  verdetto: {m['verdict']}" + (f" — {'; '.join(m['verdictReasons'])}" if m.get("verdictReasons") else ""))
        print(f"  quote: {m['status']} · {m.get('note') or ''}")
        print(f"  velocità: {speed_text(m)}" + (f" · prima risposta {m['speed']['ttftMs'] / 1000:.1f} s" if (m.get('speed') or {}).get('ttftMs') else "")
              + (f" · prove riuscite {m['speed']['okRecent']}/{m['speed']['nRecent']}, ultima {when(m['speed']['lastAt'])}" if m.get("speed") else ""))
        if traffic_text(m):
            print(f"  {traffic_text(m)}")
        print(f"  contesto: {ctx_text(m)}")
        if m.get("usedPercent") is not None:
            print(f"  quota usata: {m['usedPercent']:.0f}%")
        if reset_text(m):
            print(f"  {reset_text(m)}")
        if m.get("rules"):
            print(f"  regole del provider: {m['rules']}")
        print()
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--chi", help="un modello: id dell'equipaggio o del Consiglio, o parte del nome")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    cfg = json.loads((ROOT / "config" / "world.json").read_text())
    d = limits.collect_limits(cfg)
    if a.json:
        print(json.dumps(d, ensure_ascii=False, indent=1))
        return 0
    if a.chi:
        return print_one(d, a.chi)
    print_table(d)
    return 0


if __name__ == "__main__":
    sys.exit(main())
