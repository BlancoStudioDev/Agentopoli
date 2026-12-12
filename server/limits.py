#!/usr/bin/env python3
"""Limiti e stato dei modelli e dei provider di Agentopoli.

Legge, sempre in sola lettura:
  * le cache dei provider di T3 Code (`~/.t3/caches/*.json`);
  * il database di OmniRoute (`~/.omniroute/storage.sqlite`): connessioni, quote e chiamate
    delle ultime 24 ore;
  * la configurazione del mondo (`config/world.json`), per nomi, ruoli e limiti di contesto;
  * le regole dichiarate dei provider (`config/provider_facts.json`): quote e quando si azzerano;
  * le misure della sonda (`data/sonde.json`, vedi sonda.py): velocità vera e disponibilità;
  * il traffico vero degli ultimi 7 giorni in OmniRoute: quante volte un modello risponde davvero.

Per ogni modello calcola un verdetto per chi deve scegliere (il presidente del Consiglio, gli agenti):
usa · cautela · riserva (solo se non c'è altro) · no, con i motivi.

Restituisce un dizionario pronto per la UI (JSON) con `providers`, `models` e `alerts`.
Non espone mai segreti: chiavi, token, email e URL non entrano nell'output. Solo libreria standard.
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None

try:
    import sonda
except ImportError:  # importato come server.limits
    from . import sonda

__all__ = ["collect_limits"]

# ───────────────────────── costanti ─────────────────────────

T3_LABELS = {
    "claudeAgent": "Claude",
    "antigravity": "Gemini (Antigravity)",
    "opencode": "OpenCode",
    "codex": "OpenAI (Codex, Mac)",
    "cursor": "Cursor",
    "fx": "FX",
    "grok": "Grok",
    "kiro": "Kiro",
    "muse": "Muse",
    "pi": "Pi",
}

OMNIROUTE_LABELS = {
    "openrouter": "OpenRouter",
    "xkiro": "xKiro",
    "groq": "Groq",
    "tokenharbor": "Token Harbor",
    "runcrate": "Runcrate",
    "cohere": "Cohere",
    "cloudflare-ai": "Cloudflare AI",
    "kilo-gateway": "Kilo Gateway",
    "llm7": "LLM7",
    "ovhcloud": "OVHcloud",
    "nvidia": "NVIDIA NIM",
    "gemini": "Gemini (Google AI Studio)",
    "openai-compatible-chat-gonkabroker": "Gonka Broker",
}

# Ordine di utilità: prima i provider principali, i disabilitati finiscono comunque in fondo.
PROVIDER_ORDER = {
    "claudeAgent": 0,
    "antigravity": 1,
    "codex": 1.5,
    "opencode": 2,
    "omniroute:openrouter": 10,
    "omniroute:xkiro": 11,
    "omniroute:groq": 12,
    "omniroute:tokenharbor": 13,
    "omniroute:runcrate": 14,
    "omniroute:cohere": 15,
}

WINDOW_LABELS = {
    "credits": "Crediti",
    "free_daily": "Quota giornaliera",
    "free_rpm": "Quota al minuto",
    "five_hour": "Sessione",
    "seven_day": "Settimanale",
}

WINDOW_ORDER = {"credits": 0, "free_daily": 1, "free_rpm": 2}

READY_STATES = {"ready", "ok", "active", "authenticated", "available", "connected"}
ERROR_STATES = {"error", "failed", "invalid", "unauthorized", "expired", "revoked"}
HEALTHY_TEST_STATES = {"", "active", "ok", "ready", "passed", "success", "healthy"}

WARNING_PERCENT = 80.0        # da qui un provider/modello è in avviso
AVOID_PERCENT = 90.0          # da qui un modello non è consigliato
CREDITS_ALERT_PERCENT = 30.0  # crediti OpenRouter sotto questa soglia: avviso
MIN_CALLS_FOR_RATE = 5        # sotto questo numero il tasso di errori non è affidabile
BAD_ERROR_RATE = 0.5          # >= 50% di errori con almeno 5 chiamate: non consigliato
RECENT_HOURS = 24

_URL_RE = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)
_EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_BEARER_RE = re.compile(r"\bbearer\s+\S+", re.IGNORECASE)
_SECRET_PAIR_RE = re.compile(
    r"\b(?:api\s*[_-]?\s*key|access\s*[_-]?\s*token|refresh\s*[_-]?\s*token|"
    r"id\s*[_-]?\s*token|token|secret|password)\s*[:=]\s*\S+",
    re.IGNORECASE,
)
_SECRETISH_RE = re.compile(
    r"\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{6,}\b"
    r"|\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{6,}\b"
    r"|\bxox[abprs]-[A-Za-z0-9-]{6,}\b"
    r"|\bAIza[A-Za-z0-9_-]{10,}\b",
    re.IGNORECASE,
)
_LONG_TOKEN_RE = re.compile(r"[A-Za-z0-9_\-]{24,}")
_SPACES_RE = re.compile(r"\s+")


# ───────────────────────── utilità ─────────────────────────

def _coerce_now(value: datetime | None) -> datetime:
    if value is None:
        return datetime.now(timezone.utc)
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_ts(value) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _str_or_none(value) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _num(value) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _int_or_none(value) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _clamp_percent(value: float | None) -> float | None:
    if value is None:
        return None
    return round(max(0.0, min(100.0, float(value))), 1)


def _pct(value: float | None) -> str:
    if value is None:
        return "—"
    value = float(value)
    if abs(value - round(value)) < 0.05:
        return f"{value:.0f}%"
    return f"{value:.1f}%"


def _max_ts(values) -> str | None:
    """Restituisce la stringa del timestamp più recente (ISO), o None."""
    best_raw, best_dt = None, None
    for value in values:
        dt = _parse_ts(value)
        if dt is None:
            continue
        if best_dt is None or dt > best_dt:
            best_raw, best_dt = str(value), dt
    return best_raw


def _short_ts(value) -> str:
    dt = _parse_ts(value)
    if dt is None:
        return str(value)[:16]
    return dt.strftime("%d/%m %H:%M")


def _sanitize_error(value) -> str | None:
    """Solo codice HTTP o breve etichetta generica: mai URL, email o token."""
    if not value:
        return None
    text = str(value)
    code = re.search(r"\b([45]\d{2})\b", text)
    if code:
        return f"HTTP {code.group(1)}"
    text = _URL_RE.sub(" ", text)
    text = _EMAIL_RE.sub(" ", text)
    text = _BEARER_RE.sub(" ", text)
    text = _SECRET_PAIR_RE.sub(" ", text)
    text = _SECRETISH_RE.sub(" ", text)
    text = _LONG_TOKEN_RE.sub(" ", text)
    text = _SPACES_RE.sub(" ", text).strip(" .,:;!?-–—")
    if not text:
        return None
    if len(text) > 60:
        text = text[:59].rstrip() + "…"
    return text


def _clean_label(value, limit: int = 60) -> str | None:
    if value is None:
        return None
    text = _URL_RE.sub(" ", str(value))
    text = _EMAIL_RE.sub(" ", text)
    text = _BEARER_RE.sub(" ", text)
    text = _SECRET_PAIR_RE.sub(" ", text)
    text = _SECRETISH_RE.sub(" ", text)
    text = _LONG_TOKEN_RE.sub(" ", text)
    text = _SPACES_RE.sub(" ", text).strip(" .,:;!?-–—")
    if not text:
        return None
    if len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text


def _read_json(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


# ───────────────────────── T3 Code ─────────────────────────

def _model_catalog(data: dict) -> list[dict]:
    out = []
    for item in data.get("models") or []:
        if not isinstance(item, dict):
            continue
        slug = _str_or_none(item.get("slug"))
        if not slug:
            continue
        out.append({
            "slug": slug,
            "name": _str_or_none(item.get("name")) or slug,
            "default": bool(item.get("isDefault")),
        })
    return out


def _t3_window_label(window: dict) -> str:
    kind = str(window.get("kind") or "").lower()
    wid = str(window.get("id") or "").lower()
    if kind == "session" or wid in ("five_hour", "session"):
        return "sessione"
    if kind == "weekly" or wid in ("seven_day", "weekly"):
        return "settimanale"
    label = _str_or_none(window.get("label")) or wid
    return (label or "quota").lower()


def _t3_windows(data: dict) -> list[dict]:
    usage = data.get("usageLimits")
    if not isinstance(usage, dict):
        return []
    out = []
    for raw in usage.get("windows") or []:
        if not isinstance(raw, dict):
            continue
        used = _clamp_percent(_num(raw.get("usedPercent")))
        remaining = None if used is None else _clamp_percent(100.0 - used)
        out.append({
            "id": _str_or_none(raw.get("id")) or _str_or_none(raw.get("kind")) or "window",
            "label": _t3_window_label(raw),
            "usedPercent": used,
            "remainingPercent": remaining,
            "resetsAt": _str_or_none(raw.get("resetsAt")),
            "isExhausted": bool(raw.get("isExhausted")) or (used is not None and used >= 100.0),
        })
    return out


def _t3_status(enabled: bool, cache_status: str | None, windows: list[dict]) -> str:
    if not enabled or (cache_status or "").lower() == "disabled":
        return "disabled"
    if any(window["isExhausted"] for window in windows):
        return "exhausted"
    if any((window["usedPercent"] or 0) >= WARNING_PERCENT for window in windows):
        return "warning"
    state = (cache_status or "").lower()
    if state and state not in READY_STATES:
        return "error" if state in ERROR_STATES else "warning"
    return "ok"


def _t3_summary(pid: str, data: dict, windows: list[dict], model_count: int = 0) -> str:
    if windows:
        ordered = sorted(
            windows,
            key=lambda w: (w["usedPercent"] is None, -(w["usedPercent"] or 0)),
        )
        return " · ".join(
            f"{_pct(window['usedPercent'])} {window['label']}" for window in ordered
        )
    usage = data.get("usageLimits")
    if isinstance(usage, dict) and usage.get("unavailable"):
        return "Limiti non disponibili"
    if pid == "opencode":
        return f"Pronto · {model_count} modelli" if model_count else "Pronto"
    return "Pronto"


def _t3_provider(
    pid: str,
    label: str,
    enabled: bool,
    status: str,
    summary: str,
    checked_at: str | None,
    windows: list[dict],
) -> dict:
    return {
        "id": pid,
        "label": label,
        "group": "t3",
        "enabled": bool(enabled),
        "status": status,
        "summary": summary,
        "checkedAt": checked_at,
        "windows": windows,
        "rateLimitedUntil": None,
    }


def _read_t3(caches: Path) -> tuple[list[dict], dict[str, list[dict]]]:
    providers: list[dict] = []
    catalogs: dict[str, list[dict]] = {}
    if not caches.is_dir():
        return providers, catalogs

    # Claude: quote numeriche (sessione di 5 ore + settimanale).
    data = _read_json(caches / "claudeAgent.json")
    if data is not None:
        enabled = bool(data.get("enabled", True))
        windows = _t3_windows(data)
        catalog = _model_catalog(data)
        catalogs["claudeAgent"] = catalog
        usage = data.get("usageLimits") if isinstance(data.get("usageLimits"), dict) else {}
        checked = _str_or_none(data.get("checkedAt")) or _max_ts([usage.get("checkedAt")])
        providers.append(_t3_provider(
            "claudeAgent",
            T3_LABELS["claudeAgent"],
            enabled,
            _t3_status(enabled, _str_or_none(data.get("status")), windows),
            _t3_summary("claudeAgent", data, windows, len(catalog)),
            checked,
            windows,
        ))

    # Antigravity: più istanze (antigravity.json, antigravity_2.json, ...) = più account.
    instances = []
    for path in sorted(caches.glob("antigravity*.json")):
        item = _read_json(path)
        if item is not None:
            instances.append(item)
    if instances:
        def ready(item: dict) -> bool:
            auth = item.get("auth") if isinstance(item.get("auth"), dict) else {}
            return (
                bool(item.get("enabled", True))
                and str(item.get("status") or "").lower() != "disabled"
                and str(auth.get("status") or "").lower() in ("authenticated", "ready", "ok")
            )

        ready_count = sum(1 for item in instances if ready(item))
        enabled = any(bool(item.get("enabled", True)) for item in instances)
        if not enabled:
            status = "disabled"
        elif ready_count < len(instances):
            status = "warning"
        else:
            status = "ok"

        if ready_count > 1:
            summary = f"{ready_count} account pronti"
        elif ready_count == 1:
            summary = "Account pronto"
        else:
            summary = "Nessun account pronto"
        if 0 < ready_count < len(instances):
            summary += f" · {len(instances) - ready_count} non pronti"

        catalog, seen = [], set()
        for item in instances:
            for model in _model_catalog(item):
                if model["slug"].lower() not in seen:
                    seen.add(model["slug"].lower())
                    catalog.append(model)
        catalogs["antigravity"] = catalog
        checked = _max_ts(
            [item.get("checkedAt") for item in instances]
            + [
                (item.get("auth") or {}).get("checkedAt")
                for item in instances
                if isinstance(item.get("auth"), dict)
            ]
        )
        providers.append(_t3_provider(
            "antigravity",
            T3_LABELS["antigravity"],
            enabled,
            status,
            summary,
            checked,
            [],
        ))

    # OpenCode: nessuna quota numerica disponibile, ma lo stato del provider serve.
    data = _read_json(caches / "opencode.json")
    if data is not None:
        enabled = bool(data.get("enabled", True))
        catalog = _model_catalog(data)
        catalogs["opencode"] = catalog
        usage = data.get("usageLimits") if isinstance(data.get("usageLimits"), dict) else {}
        checked = _str_or_none(data.get("checkedAt")) or _max_ts([usage.get("checkedAt")])
        providers.append(_t3_provider(
            "opencode",
            T3_LABELS["opencode"],
            enabled,
            _t3_status(enabled, _str_or_none(data.get("status")), []),
            _t3_summary("opencode", data, [], len(catalog)),
            checked,
            [],
        ))

    # Gli altri provider T3 (codex, cursor, grok, ...): quasi sempre disabilitati.
    handled = {"claudeAgent.json", "opencode.json"}
    for path in sorted(caches.glob("*.json")):
        if path.name in handled or path.name.startswith("antigravity"):
            continue
        data = _read_json(path)
        if data is None:
            continue
        if not any(key in data for key in ("enabled", "status", "models")):
            continue
        pid = path.stem
        enabled = bool(data.get("enabled", True))
        state = _str_or_none(data.get("status"))
        status = _t3_status(enabled, state, [])
        if status == "disabled":
            summary = "Disabilitato"
        elif status == "ok":
            summary = "Pronto"
        else:
            summary = "Non pronto"
        label = _clean_label(data.get("displayName")) or T3_LABELS.get(pid) or pid.replace("-", " ").title()
        providers.append(_t3_provider(pid, label, enabled, status, summary, _str_or_none(data.get("checkedAt")), []))

    return providers, catalogs


# ───────────────────────── provider T3 degli altri computer ─────────────────────────
# Codex (OpenAI, GPT-6.2 Sol) gira solo sul Mac: il reporter del Mac manda stato e quote,
# il server li salva in data/remote_providers.json. Qui diventano il provider "codex".

REMOTE_STALE_S = 10 * 60      # oltre questo silenzio il Mac è considerato spento


def _remote_codex(remote: dict, now: datetime) -> dict:
    envs = remote.get("envs") if isinstance(remote.get("envs"), dict) else {}
    provs = remote.get("providers") if isinstance(remote.get("providers"), dict) else {}
    # per il Consiglio conta il suo Codex (codex_consiglio), sempre acceso; quello di Tommaso può essere spento dal limite
    entry = provs.get("codex_consiglio") or provs.get("codex")
    guard = ((provs.get("_guard") or {}).get("cache")) if isinstance(provs.get("_guard"), dict) else None
    env = (entry or {}).get("env") or "mac"
    seen = _num((entry or {}).get("seen")) or _num(envs.get(env))
    seen_dt = datetime.fromtimestamp(seen, timezone.utc) if seen else None
    label = T3_LABELS["codex"]
    if seen_dt is None or (now - seen_dt).total_seconds() > REMOTE_STALE_S:
        when = f" dal {_short_ts(_iso(seen_dt))}" if seen_dt else ""
        return _t3_provider("codex", label, True, "error",
                            f"Il Mac non risponde{when}: GPT non è raggiungibile finché non si riaccende",
                            _iso(seen_dt) if seen_dt else None, [])
    cache = (entry or {}).get("cache")
    if not isinstance(cache, dict):
        return _t3_provider("codex", label, True, "ok",
                            "Sul Mac · quote non ancora note (il reporter del Mac va aggiornato)", _iso(seen_dt), [])
    enabled = bool(cache.get("enabled", True))
    windows = _t3_windows(cache)
    status = _t3_status(enabled, _str_or_none(cache.get("status")), windows)
    auth = (_str_or_none(cache.get("authStatus")) or "").lower()
    if status == "ok" and auth in ("unauthenticated", "expired", "error"):
        status = "error"
        summary = "Codex sul Mac non è collegato all'account OpenAI"
    elif status == "disabled":
        summary = "Disabilitato in T3 Code sul Mac"
    else:
        summary = _t3_summary("codex", cache, windows) + " · sul Mac"
    if isinstance(guard, dict) and guard.get("minLeft") is not None:
        if guard.get("off"):
            back = f" fino alle {_short_ts(guard['resetsAt'])}" if guard.get("resetsAt") else ""
            summary += f" · il Codex di Tommaso è spento dal limite{back}; il Consiglio lo usa ancora"
        else:
            summary += f" · il Codex di Tommaso si spegne al {guard['minLeft']:g}% rimasto delle 5 ore"
    return _t3_provider("codex", label, enabled, status, summary,
                        _str_or_none(cache.get("checkedAt")) or _iso(seen_dt), windows)


# ───────────────────────── OmniRoute ─────────────────────────

def _base_model(model: str, provider: str | None) -> str:
    """Da 'omniroute/xkiro/qwen/...' a 'qwen/...'; toglie il provider se già prefisso."""
    text = (model or "").strip()
    if text.lower().startswith("omniroute/"):
        text = text[len("omniroute/"):]
    provider = (provider or "").strip()
    if provider and text.lower().startswith(provider.lower() + "/"):
        text = text[len(provider) + 1:]
    return text


def _omni_provider_of(model: str, hint: str | None, known: set[str]) -> str:
    text = (model or "").strip()
    if text.lower().startswith("omniroute/"):
        text = text[len("omniroute/"):]
    first = text.split("/", 1)[0].strip().lower()
    if first in known:
        return first
    hint = (hint or "").strip().lower()
    if hint.startswith("omniroute:"):
        return hint.split(":", 1)[1]
    if hint and hint != "omniroute":
        return hint
    return first or "unknown"


def _infer_provider(model: str, known: set[str]) -> str | None:
    text = (model or "").strip()
    if text.lower().startswith("omniroute/"):
        text = text[len("omniroute/"):]
    first = text.split("/", 1)[0].strip().lower()
    return first if first in known else None


def _open_db(path: Path):
    try:
        if not path.is_file():
            return None
        return sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
    except (OSError, sqlite3.Error):
        return None


def _rows(connection, sql: str, params: tuple = ()):
    try:
        return list(connection.execute(sql, params))
    except sqlite3.Error:
        return []


def _conn_healthy(conn: dict) -> bool:
    state = (conn.get("test_status") or "").strip().lower()
    return state in HEALTHY_TEST_STATES and not conn.get("error_code")


def _read_omniroute(path: Path, now: datetime) -> dict:
    data = {"connections": {}, "quotas": {}, "calls": {}, "providers": set()}
    connection = _open_db(path)
    if connection is None:
        return data
    connection.row_factory = sqlite3.Row
    try:
        for row in _rows(connection, """
            SELECT provider, is_active, test_status, default_model, backoff_level,
                   rate_limited_until, error_code, last_error, last_tested
            FROM provider_connections
        """):
            provider = (row["provider"] or "").strip().lower()
            if not provider:
                continue
            data["providers"].add(provider)
            data["connections"].setdefault(provider, []).append({
                "active": bool(int(_num(row["is_active"]) or 0)),
                "test_status": _str_or_none(row["test_status"]),
                "default_model": _str_or_none(row["default_model"]),
                "backoff": int(_num(row["backoff_level"]) or 0),
                "rate_limited_until": _str_or_none(row["rate_limited_until"]),
                "error_code": _str_or_none(row["error_code"]),
                "last_error": _str_or_none(row["last_error"]),
                "last_tested": _str_or_none(row["last_tested"]),
            })

        # Per ogni (provider, finestra) vale la riga più recente.
        for row in _rows(connection, """
            SELECT provider, window_key, remaining_percentage, is_exhausted,
                   next_reset_at, created_at
            FROM quota_snapshots
            ORDER BY id DESC
        """):
            provider = (row["provider"] or "").strip().lower()
            window = (row["window_key"] or "").strip().lower()
            if not provider or not window:
                continue
            key = (provider, window)
            if key in data["quotas"]:
                continue
            remaining = _clamp_percent(_num(row["remaining_percentage"]))
            data["quotas"][key] = {
                "provider": provider,
                "window": window,
                "remaining": remaining,
                "exhausted": bool(_num(row["is_exhausted"]) or 0) or (
                    remaining is not None and remaining <= 0.0
                ),
                "resets_at": _str_or_none(row["next_reset_at"]),
                "created_at": _str_or_none(row["created_at"]),
            }
            data["providers"].add(provider)

        cutoff = (now - timedelta(hours=RECENT_HOURS)).strftime("%Y-%m-%d %H:%M:%S")
        for row in _rows(connection, """
            SELECT provider, model, status
            FROM call_logs
            WHERE model IS NOT NULL
              AND model <> 'connection-test'
              AND timestamp IS NOT NULL
              AND datetime(timestamp) >= datetime(?)
        """, (cutoff,)):
            raw_model = (row["model"] or "").strip()
            if not raw_model:
                continue
            provider = (row["provider"] or "").strip().lower()
            if not provider:
                provider = _infer_provider(raw_model, data["providers"]) or "unknown"
            base = _base_model(raw_model, provider)
            if not base:
                continue
            data["providers"].add(provider)
            stat = data["calls"].setdefault((provider, base.lower()), {
                "calls": 0, "errors": 0, "rate_limits": 0,
            })
            status = _num(row["status"]) or 0
            stat["calls"] += 1
            if status >= 400:
                stat["errors"] += 1
            if status == 429:
                stat["rate_limits"] += 1
    finally:
        try:
            connection.close()
        except sqlite3.Error:
            pass
    return data


def _omni_window_label(window: str) -> str:
    return WINDOW_LABELS.get(window, window.replace("_", " ").capitalize())


def _primary_window(windows: list[dict]) -> dict | None:
    if not windows:
        return None
    return sorted(windows, key=lambda w: (WINDOW_ORDER.get(w["id"], 50), w["id"]))[0]


def _omni_exhausted_text(window: dict) -> str:
    label = window["label"]
    if window["id"] == "credits":
        return "Crediti esauriti"
    if window["id"] in ("free_daily", "free_rpm") or label.lower().startswith("quota"):
        return f"{label} esaurita"
    return f"{label} esauriti"


def _omni_summary(
    enabled: bool,
    status: str,
    windows: list[dict],
    active_count: int,
    healthy_count: int,
    rate_until: str | None,
) -> str:
    if not enabled:
        return "Disabilitato"
    if rate_until:
        return f"Limite attivo fino a {_short_ts(rate_until)}"
    primary = _primary_window(windows)
    if primary is not None:
        if primary["isExhausted"]:
            return _omni_exhausted_text(primary)
        remaining = primary["remainingPercent"]
        amount = _pct(remaining) if remaining is not None else "—"
        if primary["id"] == "credits":
            return f"{amount} crediti rimasti"
        if primary["id"] == "free_daily":
            return f"{amount} quota giornaliera"
        if primary["id"] == "free_rpm":
            return f"{amount} quota al minuto"
        return f"{amount} {primary['label'].lower()}"
    if status == "error":
        return "Errore di connessione"
    if healthy_count > 1:
        return f"{healthy_count} account pronti"
    if healthy_count == 1:
        return "Account pronto"
    if active_count:
        return "Nessun account pronto"
    return "Visto di recente"


def _omni_providers(data: dict, now: datetime) -> tuple[list[dict], dict[str, list[str]]]:
    providers: list[dict] = []
    issues: dict[str, list[str]] = {}

    for provider in sorted(data["providers"]):
        conns = data["connections"].get(provider, [])
        active = [conn for conn in conns if conn["active"]]
        calls_present = any(key[0] == provider for key in data["calls"])
        quota_rows = [row for (p, _), row in data["quotas"].items() if p == provider]

        if conns:
            enabled = bool(active)
        else:
            enabled = bool(quota_rows or calls_present)

        windows = []
        for row in quota_rows:
            remaining = row["remaining"]
            used = None if remaining is None else _clamp_percent(100.0 - remaining)
            windows.append({
                "id": row["window"],
                "label": _omni_window_label(row["window"]),
                "usedPercent": used,
                "remainingPercent": remaining,
                "resetsAt": row["resets_at"],
                "isExhausted": row["exhausted"],
            })
        windows.sort(key=lambda w: (WINDOW_ORDER.get(w["id"], 50), w["id"]))

        rate_until, rate_dt = None, None
        for conn in conns:
            value = conn["rate_limited_until"]
            dt = _parse_ts(value)
            if dt is not None and dt > now and (rate_dt is None or dt > rate_dt):
                rate_until, rate_dt = value, dt

        checked = _max_ts(
            [conn["last_tested"] for conn in conns]
            + [row["created_at"] for row in quota_rows]
        )

        if not enabled:
            status = "disabled"
        elif any(window["isExhausted"] for window in windows):
            status = "exhausted"
        elif active and all(not _conn_healthy(conn) for conn in active):
            status = "error"
        elif (
            rate_until
            or (active and any(not _conn_healthy(conn) for conn in active))
            or any(conn["backoff"] > 0 or conn["error_code"] for conn in active)
            or any((window["usedPercent"] or 0) >= WARNING_PERCENT for window in windows)
            or any(
                window["id"] == "credits"
                and window["remainingPercent"] is not None
                and window["remainingPercent"] <= CREDITS_ALERT_PERCENT
                for window in windows
            )
        ):
            status = "warning"
        else:
            status = "ok"

        provider_issues = []
        for conn in active:
            if _conn_healthy(conn):
                continue
            detail = _sanitize_error(conn["last_error"]) or _sanitize_error(conn["error_code"])
            state = _clean_label(conn["test_status"])
            if detail and state:
                message = f"{state} — {detail}"
            else:
                message = detail or state or "non attivo"
            provider_issues.append(f"Test connessione: {message}")
        if provider_issues:
            issues[f"omniroute:{provider}"] = provider_issues

        label = OMNIROUTE_LABELS.get(provider) or (provider.replace("-", " ").title() if provider != "unknown" else "OmniRoute")
        providers.append({
            "id": f"omniroute:{provider}",
            "label": label,
            "group": "omniroute",
            "enabled": enabled,
            "status": status,
            "summary": _omni_summary(
                enabled, status, windows, len(active),
                sum(1 for conn in active if _conn_healthy(conn)), rate_until,
            ),
            "checkedAt": checked,
            "windows": windows,
            "rateLimitedUntil": rate_until,
        })

    return providers, issues


# ───────────────────────── modelli ─────────────────────────

def _config_members(cfg: dict) -> list[dict]:
    members = []
    for section in ("council", "crew"):
        block = cfg.get(section)
        if not isinstance(block, dict):
            continue
        for member in block.get("members") or []:
            if isinstance(member, dict) and member.get("model"):
                members.append(member)
    return members


def _raw_model(
    mid: str,
    label: str,
    pid: str,
    base: str,
    max_input_tokens: int | None,
    role: str | None,
    omni_provider: str | None = None,
) -> dict:
    return {
        "id": mid,
        "label": label,
        "provider": pid,
        "base": base,
        "maxInputTokens": max_input_tokens,
        "role": role,
        "omniProvider": omni_provider,
        "ids": [],
    }


def _model_from_member(member: dict, known_omni: set[str]) -> dict:
    model = str(member.get("model") or "").strip()
    hint = str(member.get("provider") or "").strip()
    if hint == "antigravity_2":
        hint = "antigravity"
    if hint.startswith("codex"):        # codex_consiglio: il Codex del Consiglio, stesso account OpenAI
        hint = "codex"
    label = _clean_label(member.get("name"), 80) or model.rsplit("/", 1)[-1]
    max_tokens = _int_or_none(member.get("maxInputTokens"))
    role = _clean_label(member.get("role"), 80)

    first = model[len("omniroute/"):].split("/", 1)[0].lower() if model.lower().startswith("omniroute/") else ""
    is_omni = (
        model.lower().startswith("omniroute/")
        or hint == "omniroute"
        or (hint not in ("opencode", "claudeAgent", "antigravity", "codex") and first in known_omni)
    )
    mid = str(member.get("id") or "")
    if is_omni:
        provider = _omni_provider_of(model, hint, known_omni)
        base = _base_model(model, provider)
        return _with_ids(_raw_model(
            f"omniroute/{provider}/{base}",
            label,
            f"omniroute:{provider}",
            base,
            max_tokens,
            role,
            provider,
        ), mid)

    pid = hint if hint in ("claudeAgent", "antigravity", "opencode", "codex") else "opencode"
    return _with_ids(_raw_model(model, label, pid, model, max_tokens, role), mid)


def _with_ids(raw: dict, mid: str) -> dict:
    if mid:
        raw["ids"] = [mid]
    return raw


def _add_raw(raws: list[dict], index: dict[str, dict], raw: dict) -> None:
    key = raw["id"].lower()
    existing = index.get(key)
    if existing is None:
        index[key] = raw
        raws.append(raw)
        return
    if existing.get("maxInputTokens") is None and raw.get("maxInputTokens") is not None:
        existing["maxInputTokens"] = raw["maxInputTokens"]
    if not existing.get("role") and raw.get("role"):
        existing["role"] = raw["role"]
    for mid in raw.get("ids") or []:
        if mid not in existing["ids"]:
            existing["ids"].append(mid)


def _default_catalog_model(catalog: list[dict], pid: str) -> dict | None:
    if not catalog:
        return None
    if pid == "opencode":
        for model in catalog:
            if model["slug"].lower() == "opencode/deepseek-v4.1-flash-free":
                return model
    for model in catalog:
        if model.get("default"):
            return model
    return catalog[0]


def _pick_quota_window(base: str, windows: list[dict]) -> dict | None:
    if not windows:
        return None
    by_id = {window["id"]: window for window in windows}
    if base.lower().endswith(":free") and "free_daily" in by_id:
        return by_id["free_daily"]
    if "credits" in by_id:
        return by_id["credits"]
    if "free_daily" in by_id:
        return by_id["free_daily"]
    if "free_rpm" in by_id:
        return by_id["free_rpm"]
    return windows[0]


def _worst_window(windows: list[dict]) -> dict | None:
    if not windows:
        return None
    return max(windows, key=lambda w: (w["usedPercent"] is not None, w["usedPercent"] or 0.0))


def _model_status(provider_status: str, window: dict | None, calls: int, errors: int) -> str:
    if provider_status == "disabled":
        return "disabled"
    if provider_status == "exhausted" or (window is not None and window["isExhausted"]):
        return "exhausted"
    rate = (errors / calls) if calls else 0.0
    if provider_status == "error" or (calls >= MIN_CALLS_FOR_RATE and rate >= BAD_ERROR_RATE):
        return "error"
    if provider_status == "warning" and (
        window is None or (window["usedPercent"] or 0) >= WARNING_PERCENT
    ):
        # Un avviso del provider (es. crediti OpenRouter bassi) non penalizza un modello
        # gratuito con la propria quota ancora piena.
        return "warning"
    if window is not None and (window["usedPercent"] or 0) >= WARNING_PERCENT:
        return "warning"
    if calls >= MIN_CALLS_FOR_RATE and rate >= 0.2:
        return "warning"
    return "ok"


def _model_note(
    status: str,
    window: dict | None,
    calls: int,
    errors: int,
    rate_limits: int,
    role: str | None,
    free: bool,
    missing_provider: bool,
) -> str:
    parts: list[str] = []
    if missing_provider:
        parts.append("Provider non rilevato")
    elif status == "disabled":
        parts.append("Provider disabilitato")
    elif status == "exhausted":
        parts.append("Quota esaurita — non usare")
    elif window is not None:
        used = window["usedPercent"]
        remaining = window["remainingPercent"]
        label = window["label"].lower()
        if used is not None and used >= AVOID_PERCENT:
            parts.append(f"{_pct(used)} {label} usato — evitare se non urgente")
        elif used is not None and used >= WARNING_PERCENT:
            parts.append(f"{_pct(used)} {label} usato — quasi al limite")
        elif remaining is not None and free:
            parts.append(f"Gratis · {_pct(remaining)} disponibile")
        elif remaining is not None:
            parts.append(f"{_pct(remaining)} disponibile")

    if calls >= MIN_CALLS_FOR_RATE and errors / calls >= BAD_ERROR_RATE:
        parts.append(f"{errors}/{calls} errori nelle ultime 24h")
    elif rate_limits >= 3:
        parts.append(f"{rate_limits} risposte 429 nelle ultime 24h")

    if not parts:
        if role:
            parts.append(role)
        elif status == "ok":
            parts.append("Disponibile")
        elif status == "error":
            parts.append("Errori recenti — non usare")
        else:
            parts.append("Stato da verificare")
    return " · ".join(parts[:2])


def _provider_label(pid: str) -> str:
    if pid.startswith("omniroute:"):
        provider = pid.split(":", 1)[1]
        return OMNIROUTE_LABELS.get(provider, provider.replace("-", " ").title())
    return T3_LABELS.get(pid, pid.replace("-", " ").title())


# ───────────────────────── composizione ─────────────────────────

def _provider_sort_key(provider: dict):
    priority = PROVIDER_ORDER.get(provider["id"])
    if priority is None:
        priority = 20 if provider["group"] == "t3" else 30
    return (
        0 if provider["enabled"] else 1,
        priority,
        provider["label"].lower(),
        provider["id"],
    )


_STATUS_RANK = {"ok": 0, "warning": 1, "exhausted": 2, "error": 3, "disabled": 4}


# ───────────────────────── limiti visti nei lavori veri (T3 Code) ─────────────────────────
# Le quote di OpenCode Zen, Gemini (Antigravity) e dei provider gratuiti di OmniRoute non hanno
# un contatore leggibile: il segnale vero sono gli errori «limite raggiunto» dei thread di T3 Code.
# Un errore resta valido fino al suo resetAt; se non lo dice, finché non arriva una risposta
# riuscita dallo stesso provider e modello (al massimo 24 ore per le quote, 2 ore per i rallentamenti).

EXHAUST_TTL = timedelta(hours=24)
THROTTLE_TTL = timedelta(hours=2)


def _failure_kind(failure: dict) -> str | None:
    cls = str(failure.get("class") or "").lower()
    code = str(failure.get("code") or "")
    msg = str(failure.get("message") or "").lower()
    if code == "provider.rate-limit" or "cooling down" in msg or "[529]" in msg or "capacity is full" in msg or "[429]" in msg or "too many requests" in msg:
        return "throttled"
    if cls == "usage_limit" or code in ("RESOURCE_EXHAUSTED", "provider.free-limit") or "limit reached" in msg or "quota" in msg or "insufficient credit" in msg:
        return "exhausted"
    return None


def _failure_reason(failure: dict, kind: str) -> str:
    code = str(failure.get("code") or "")
    msg = str(failure.get("message") or "").lower()
    if code == "provider.free-limit":
        return "quota gratuita esaurita"
    if code == "RESOURCE_EXHAUSTED" or "individual quota" in msg:
        return "quota dell'account esaurita"
    if "cooling down" in msg:
        return "tutte le chiavi in raffreddamento"
    if "capacity is full" in msg or "[529]" in msg:
        return "capacità gratuita piena"
    if "[429]" in msg or "too many requests" in msg:
        return "troppe richieste"
    return "quota esaurita" if kind == "exhausted" else "rallentato"


def _read_t3_failures(db: Path, now: datetime) -> dict:
    """Errori di quota degli ultimi 7 giorni e ultime risposte riuscite, per (istanza, modello)."""
    out = {"failures": [], "ok": {}}
    conn = _open_db(db)
    if conn is None:
        return out
    since = (now - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%S")
    try:
        for at, instance, run_json, item_json in _rows(conn, """
            SELECT t.updated_at, r.provider_instance_id, r.payload_json, t.payload_json
            FROM orchestration_v2_projection_turn_items t
            JOIN orchestration_v2_projection_runs r ON r.run_id = t.run_id
            WHERE t.type = 'error' AND t.updated_at >= ?""", (since,)):
            try:
                failure = (json.loads(item_json) or {}).get("failure") or {}
                run = json.loads(run_json) or {}
            except (TypeError, ValueError):
                continue
            kind = _failure_kind(failure)
            if not kind:
                continue
            model = str(((run.get("modelSelection") or {}).get("model")) or "")
            out["failures"].append({
                "at": at, "instance": instance or "", "model": model, "kind": kind,
                "reason": _failure_reason(failure, kind), "resetsAt": _str_or_none(failure.get("resetAt")),
            })
        for instance, run_json, done in _rows(conn, """
            SELECT provider_instance_id, payload_json, completed_at FROM orchestration_v2_projection_runs
            WHERE status = 'completed' AND completed_at >= ?""", (since,)):
            try:
                model = str(((json.loads(run_json) or {}).get("modelSelection") or {}).get("model") or "")
            except (TypeError, ValueError):
                continue
            key = (instance or "", model)
            if done and (key not in out["ok"] or done > out["ok"][key]):
                out["ok"][key] = done
    finally:
        conn.close()
    return out


def _failure_target(instance: str, model: str) -> tuple[str, str | None, str]:
    """(id provider della scheda, provider OmniRoute o None, modello base)."""
    if instance.startswith("antigravity"):
        return "antigravity", None, model
    if instance == "claudeAgent":
        return "claudeAgent", None, model
    if model.lower().startswith("omniroute/"):
        rest = model[len("omniroute/"):]
        omni, _, base = rest.partition("/")
        return f"omniroute:{omni.lower()}", omni.lower(), base
    return instance or "opencode", None, model


def _active_limits(data: dict, now: datetime) -> list[dict]:
    """Un limite attivo per (istanza, modello): il più recente, se non è ancora passato."""
    latest: dict[tuple, dict] = {}
    for f in data["failures"]:
        key = (f["instance"], f["model"])
        if key not in latest or f["at"] > latest[key]["at"]:
            latest[key] = f
    active = []
    for (instance, model), f in latest.items():
        at = _parse_ts(f["at"])
        if at is None:
            continue
        reset = _parse_ts(f["resetsAt"]) if f["resetsAt"] else None
        if reset is not None:
            if reset <= now:
                continue
        else:
            ok = data["ok"].get((instance, model))
            if ok and ok > f["at"]:
                continue
            if now - at > (EXHAUST_TTL if f["kind"] == "exhausted" else THROTTLE_TTL):
                continue
        active.append(dict(f))
    active.sort(key=lambda f: f["at"], reverse=True)
    return active


def _account_label(instance: str) -> str:
    m = re.match(r"antigravity(?:_(\d+))?$", instance)
    if m:
        return f"Account {m.group(1) or 1}"
    return instance


def _limit_text(f: dict) -> str:
    when = f"torna {_short_ts(f['resetsAt'])}" if f["resetsAt"] else f"dalle {_short_ts(f['at'])} · ritorno non indicato"
    return f"{f['reason'][0].upper()}{f['reason'][1:]} · {when}"


def _apply_live_limits(providers: list[dict], active: list[dict], antigravity_accounts: list[str]) -> dict:
    """Aggiorna stato e righe dei provider con i limiti visti nei lavori veri.
    Restituisce {(provider_id, base_lower): limite} per marcare i modelli."""
    by_id = {p["id"]: p for p in providers}
    per_model: dict[tuple, dict] = {}
    grouped: dict[str, list[dict]] = {}
    for f in active:
        pid, _omni, base = _failure_target(f["instance"], f["model"])
        grouped.setdefault(pid, []).append(f)
        per_model.setdefault((pid, base.lower()), f)
        if pid == "antigravity":
            per_model.setdefault(("antigravity", "*"), f)
    for pid, provider in by_id.items():
        provider.setdefault("lines", [])
        lims = grouped.get(pid, [])
        if pid == "antigravity" and antigravity_accounts:
            # una riga per account: esaurito (con il ritorno) oppure libero
            hit = {f["instance"]: f for f in lims}
            free = 0
            for inst in antigravity_accounts:
                f = hit.get(inst)
                if f:
                    provider["lines"].append({"label": _account_label(inst), "text": _limit_text(f), "tone": "bad" if f["kind"] == "exhausted" else "warn"})
                else:
                    free += 1
                    provider["lines"].append({"label": _account_label(inst), "text": "Disponibile", "tone": "ok"})
            exhausted = [f for f in lims if f["kind"] == "exhausted"]
            if exhausted and free == 0:
                provider["status"] = "exhausted"
                first = min((f["resetsAt"] for f in exhausted if f["resetsAt"]), default=None)
                provider["summary"] = f"Tutti gli account esauriti{' · il primo torna ' + _short_ts(first) if first else ''}"
            elif lims:
                provider["status"] = "warning" if provider["status"] == "ok" else provider["status"]
                provider["summary"] = f"{free} account su {len(antigravity_accounts)} disponibili"
            continue
        if not lims:
            continue
        for f in lims:
            _p, _o, base = _failure_target(f["instance"], f["model"])
            name = base.rsplit("/", 1)[-1] or "modelli gratuiti"
            provider["lines"].append({"label": name, "text": _limit_text(f), "tone": "bad" if f["kind"] == "exhausted" else "warn"})
        if pid == "opencode":
            # su OpenCode il limite riguarda i suoi modelli gratuiti (Zen): i modelli OmniRoute passano da un'altra parte
            exhausted = [f for f in lims if f["kind"] == "exhausted"]
            if exhausted:
                provider["status"] = "exhausted"
                provider["summary"] = "Quota gratuita esaurita · " + (f"torna {_short_ts(exhausted[0]['resetsAt'])}" if exhausted[0]["resetsAt"] else f"dalle {_short_ts(exhausted[0]['at'])}")
            continue
        if any(f["kind"] == "exhausted" for f in lims) and provider["status"] in ("ok", "warning"):
            provider["status"] = "warning"
        elif provider["status"] == "ok":
            provider["status"] = "warning"
        n = len(lims)
        provider["summary"] = f"{n} model{'lo' if n == 1 else 'li'} con limiti attivi"
    return per_model



# ───────────────────────── velocità, contesto, regole e verdetto ─────────────────────────

ROOT = Path(__file__).resolve().parent.parent
TRAFFIC_DAYS = 7
VERDICT_RANK = {"usa": 0, "cautela": 1, "riserva": 2, "no": 3}
VERDICT_ORDER = ("usa", "cautela", "riserva", "no")
KIND_TEXT = {
    "throttled": "troppe richieste o capacità piena", "timeout": "nessuna risposta in tempo",
    "exhausted": "quota esaurita", "odd": "risposta sbagliata", "down": "il provider non risponde",
    "gone": "modello ritirato o non più gratuito", "auth": "chiave rifiutata",
}


def _load_facts(path: Path) -> dict:
    data = _read_json(path) or {}
    provs = data.get("providers")
    return provs if isinstance(provs, dict) else {}


def _next_reset(kind: str | None, now: datetime) -> str | None:
    """Prossimo azzeramento per le regole fisse; None se il provider non ne ha uno noto."""
    if kind == "daily-utc":
        d = (now.astimezone(timezone.utc) + timedelta(days=1)).date()
        return _iso(datetime(d.year, d.month, d.day, tzinfo=timezone.utc))
    if kind == "daily-pt" and ZoneInfo is not None:
        tz = ZoneInfo("America/Los_Angeles")
        d = (now.astimezone(tz) + timedelta(days=1)).date()
        return _iso(datetime(d.year, d.month, d.day, tzinfo=tz))
    if kind == "weekly-mon":
        u = now.astimezone(timezone.utc)
        days = (7 - u.weekday()) % 7 or 7
        d = (u + timedelta(days=days)).date()
        return _iso(datetime(d.year, d.month, d.day, tzinfo=timezone.utc))
    if kind == "monthly":
        u = now.astimezone(timezone.utc)
        y, m = (u.year + 1, 1) if u.month == 12 else (u.year, u.month + 1)
        return _iso(datetime(y, m, 1, tzinfo=timezone.utc))
    return None


def _read_traffic(path: Path, now: datetime) -> dict:
    """Chiamate vere degli ultimi giorni per (provider, modello): quante, quante riuscite, durata tipica."""
    out: dict[tuple, dict] = {}
    conn = _open_db(path)
    if conn is None:
        return out
    cutoff = (now - timedelta(days=TRAFFIC_DAYS)).strftime("%Y-%m-%d %H:%M:%S")
    try:
        for provider, model, status, duration in _rows(conn, """
            SELECT provider, model, status, duration FROM call_logs
            WHERE path LIKE '/v1/%' AND model IS NOT NULL AND model <> 'connection-test'
              AND datetime(timestamp) >= datetime(?)""", (cutoff,)):
            provider = (provider or "").strip().lower()
            base = _base_model(model or "", provider).lower()
            if not provider or not base:
                continue
            st = out.setdefault((provider, base), {"calls": 0, "ok": 0, "aborted": 0, "_d": []})
            code = int(_num(status) or 0)
            if code == 499:       # interrotte dal cliente: non dicono nulla sul provider
                st["aborted"] += 1
                continue
            st["calls"] += 1
            if code == 200:
                st["ok"] += 1
                if duration:
                    st["_d"].append(float(duration))
    finally:
        conn.close()
    for st in out.values():
        st["medianMs"] = sonda.median(st.pop("_d"))
    return out


def _norm_base(base: str) -> str:
    b = (base or "").lower()
    if b.endswith(":free"):
        b = b[:-5]
    return b.rsplit("/", 1)[-1]


def _read_contexts(omni_db: Path, opencode_cfg: Path) -> dict:
    """Finestra di contesto per modello: prima la configurazione di OpenCode, poi il catalogo di OmniRoute."""
    out: dict[str, int] = {}
    conn = _open_db(omni_db)
    if conn is not None:
        try:
            for mid, ctx in _rows(conn, "SELECT model_id, limit_context FROM model_capabilities WHERE limit_context > 0"):
                key = _norm_base(mid or "")
                # la variante :free spesso ha un contesto diverso: vale il più piccolo, per prudenza
                if key and (key not in out or int(ctx) < out[key]):
                    out[key] = int(ctx)
        finally:
            conn.close()
    try:
        text = opencode_cfg.read_text()
        text = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("//"))
        cfg = json.loads(text)
        for prov, block in (cfg.get("provider") or {}).items():
            for mid, spec in (block.get("models") or {}).items():
                ctx = ((spec or {}).get("limit") or {}).get("context")
                if ctx:
                    out[_norm_base(mid)] = int(ctx)
    except (OSError, ValueError, AttributeError):
        pass
    return out


def _probe_limits(probes: dict) -> tuple[list[dict], dict]:
    """Ultima prova della sonda come limite attivo (quota finita, capacità piena) o come risposta riuscita."""
    failures, ok = [], {}
    for key, hist in (probes or {}).items():
        if not hist:
            continue
        last = hist[-1]
        oks = [h for h in hist if h.get("ok")]
        if oks:
            ok[("opencode", key)] = oks[-1]["at"]
        if not last.get("ok") and last.get("kind") in ("exhausted", "throttled"):
            kind = last["kind"]
            reason = _failure_reason({"message": last.get("error") or ""}, kind)
            failures.append({"at": last["at"], "instance": "opencode", "model": key, "kind": kind,
                             "reason": reason, "resetsAt": last.get("resetsAt")})
    return failures, ok


def _secs(ms) -> str:
    if ms is None:
        return "?"
    s = ms / 1000
    return f"{s:.1f} s" if s < 10 else f"{round(s)} s" if s < 120 else f"{round(s / 60)} min"


def _ctx_text(n: int | None) -> str:
    if not n:
        return "?"
    return f"{round(n / 1_000_000, 1):g}M" if n >= 1_000_000 else f"{round(n / 1000)}k"


def _verdict(model: dict, probe: dict | None, traffic: dict | None, request_cap: int | None) -> tuple[str, list[str]]:
    """usa · cautela · riserva · no, con i motivi in ordine di importanza."""
    level = "usa"
    reasons: list[str] = []

    def at_least(lv: str, why: str) -> None:
        nonlocal level
        if VERDICT_RANK[lv] > VERDICT_RANK[level]:
            level = lv
        reasons.append(why)

    status = model["status"]
    if status == "disabled":
        at_least("no", "provider disabilitato")
    elif status == "exhausted":
        at_least("no", (model.get("note") or "quota esaurita").split(" — ")[0])
    elif status == "error":
        calls, errs = model.get("calls24h") or 0, model.get("errors24h") or 0
        at_least("no", f"{errs} errori su {calls} chiamate nelle ultime 24 ore" if calls else "provider in errore")

    if probe:
        kind = probe.get("lastKind")
        if not probe["lastOk"] and kind == "gone":
            at_least("no", f"non più disponibile: {probe.get('lastError') or kind}")
        elif not probe["lastOk"] and kind == "auth":
            at_least("no", "chiave rifiutata dal provider")
        elif probe["nRecent"] >= 2 and probe["okRecent"] == 0:
            at_least("no", f"non ha risposto a nessuna delle ultime {probe['nRecent']} prove ({KIND_TEXT.get(probe.get('lastKind'), 'errore')})")
        elif not probe["lastOk"] and probe["okRecent"] == 0 and kind in ("down", "timeout"):
            at_least("no", "ultima prova: " + KIND_TEXT.get(kind, kind) + (f" (errore {re.search(r'errore (\d{3})', probe.get('lastError') or '').group(1)})" if re.search(r"errore (\d{3})", probe.get("lastError") or "") else ""))
        elif not probe["lastOk"]:
            why = "ultima prova: " + KIND_TEXT.get(kind, kind or "errore")
            code = re.search(r"\berrore (\d{3})", probe.get("lastError") or "")
            if kind == "down" and code:
                why += f" (errore {code.group(1)})"
            fails = probe["nRecent"] - probe["okRecent"]
            at_least("riserva" if fails >= 2 and probe["okRecent"] <= probe["nRecent"] / 2 else "cautela", why)
        sc = sonda.speed_class(probe)
        if sc == "lentissimo":
            at_least("riserva", f"lentissimo: {_secs(probe['totalMs'])} per una domanda breve")
        elif sc == "lento":
            at_least("cautela", f"lento: {_secs(probe['totalMs'])} per una domanda breve")

    if traffic and traffic["calls"] >= 8:
        rate = traffic["ok"] / traffic["calls"]
        # se le ultime prove vanno, i fallimenti dei giorni scorsi pesano meno
        recovered = bool(probe and probe["lastOk"] and probe["okRecent"] >= 2)
        if rate < 0.5 and not recovered:
            at_least("riserva", f"nei lavori veri risponde {traffic['ok']} volte su {traffic['calls']}")
        elif rate < 0.5:
            at_least("cautela", f"nei lavori veri ha risposto {traffic['ok']} volte su {traffic['calls']}, ma le ultime prove vanno")
        elif rate < 0.8:
            at_least("cautela", f"nei lavori veri risponde {traffic['ok']} volte su {traffic['calls']}")

    used = model.get("usedPercent")
    if used is not None and used >= AVOID_PERCENT:
        at_least("riserva", f"quota usata al {_pct(used)}")
    elif used is not None and used >= WARNING_PERCENT:
        at_least("cautela", f"quota usata al {_pct(used)}: sta per finire")
    elif status == "warning" and level == "usa":
        at_least("cautela", model.get("note") or "avviso del provider")

    if request_cap:
        reasons.append(f"richieste piccole: massimo ~{_ctx_text(request_cap)} token a richiesta")
    if not probe and model["provider"] not in ("claudeAgent", "antigravity", "codex"):
        reasons.append("velocità non ancora misurata")
    return level, reasons


def collect_limits(
    cfg: dict | None = None,
    now: datetime | None = None,
    t3_caches_dir: Path | None = None,
    omniroute_db: Path | None = None,
    t3_state_db: Path | None = None,
    probes_path: Path | None = None,
    facts_path: Path | None = None,
    opencode_cfg: Path | None = None,
    remote_path: Path | None = None,
) -> dict:
    """Fotografa limiti, stato e consigli su provider e modelli.

    Tutte le fonti sono opzionali: se un file o una tabella manca, la sezione corrispondente
    resta vuota senza sollevare eccezioni. L'output non contiene mai credenziali.
    """
    moment = _coerce_now(now)
    caches = Path(t3_caches_dir).expanduser() if t3_caches_dir else Path.home() / ".t3" / "caches"
    db_path = Path(omniroute_db).expanduser() if omniroute_db else Path.home() / ".omniroute" / "storage.sqlite"
    cfg = cfg if isinstance(cfg, dict) else {}

    providers, catalogs = _read_t3(caches)
    omni = _read_omniroute(db_path, moment)
    omni_providers, omni_issues = _omni_providers(omni, moment)
    providers.extend(omni_providers)

    state_db = Path(t3_state_db).expanduser() if t3_state_db else Path.home() / ".t3" / "userdata" / "statev2.sqlite"
    accounts = sorted(p.stem for p in caches.glob("antigravity*.json")) if caches.is_dir() else []
    real = not t3_caches_dir   # nei test si passano solo le fonti volute
    # Codex: quello di questo server è spento, vale quello del Mac (se il mondo ha un membro Codex)
    if remote_path or real:
        remote = _read_json(Path(remote_path) if remote_path else ROOT / "data" / "remote_providers.json") or {}
        if remote or any(m.get("provider") == "codex" for m in _config_members(cfg)):
            providers = [p for p in providers if p["id"] != "codex"]
            providers.append(_remote_codex(remote, moment))
    fdata = _read_t3_failures(state_db, moment) if (t3_state_db or real) else {"failures": [], "ok": {}}
    probes = sonda.load(Path(probes_path)) if probes_path else (sonda.load() if real else {})
    p_fail, p_ok = _probe_limits(probes)
    fdata["failures"].extend(p_fail)
    for k, v in p_ok.items():
        if k not in fdata["ok"] or v > fdata["ok"][k]:
            fdata["ok"][k] = v
    live = _active_limits(fdata, moment)
    live_by_model = _apply_live_limits(providers, live, accounts)

    facts = _load_facts(Path(facts_path)) if facts_path else (_load_facts(ROOT / "config" / "provider_facts.json") if real else {})
    traffic = _read_traffic(db_path, moment)
    contexts = _read_contexts(db_path, Path(opencode_cfg) if opencode_cfg else (
        Path.home() / ".config" / "opencode" / "opencode.jsonc" if real else Path("/nonexistent")))
    for provider in providers:
        fact = facts.get(provider["id"]) or {}
        provider["rules"] = fact.get("rules")
        provider["nextResetAt"] = _next_reset(fact.get("reset"), moment)

    known_omni = set(omni["providers"]) | {
        "openrouter", "xkiro", "groq", "tokenharbor", "runcrate", "cohere",
    }
    providers_by_id = {provider["id"]: provider for provider in providers}

    raws: list[dict] = []
    index: dict[str, dict] = {}

    # 1. Modelli citati nel mondo (Consiglio + equipaggio).
    for member in _config_members(cfg):
        _add_raw(raws, index, _model_from_member(member, known_omni))

    # 2. Modelli principali dei provider T3, se il mondo non li cita già.
    for pid in ("claudeAgent", "antigravity", "opencode"):
        if any(raw["provider"] == pid for raw in raws):
            continue
        model = _default_catalog_model(catalogs.get(pid, []), pid)
        if model is not None:
            _add_raw(raws, index, _raw_model(
                model["slug"],
                _clean_label(model["name"], 80) or model["slug"],
                pid,
                model["slug"],
                None,
                None,
            ))

    # 3. Modello predefinito delle connessioni OmniRoute attive.
    for provider, conns in omni["connections"].items():
        for conn in conns:
            if not conn["active"] or not conn["default_model"]:
                continue
            base = _base_model(conn["default_model"], provider)
            if not base:
                continue
            _add_raw(raws, index, _raw_model(
                f"omniroute/{provider}/{base}",
                base.rsplit("/", 1)[-1],
                f"omniroute:{provider}",
                base,
                None,
                None,
                provider,
            ))

    # 4. Modelli visti nelle chiamate delle ultime 24 ore.
    for (provider, base), _stat in sorted(omni["calls"].items()):
        _add_raw(raws, index, _raw_model(
            f"omniroute/{provider}/{base}",
            base.rsplit("/", 1)[-1],
            f"omniroute:{provider}",
            base,
            None,
            None,
            provider,
        ))

    models = []
    for raw in raws:
        provider = providers_by_id.get(raw["provider"])
        missing_provider = provider is None
        pstatus = provider["status"] if provider else "disabled"

        if raw["omniProvider"] is not None:
            window = _pick_quota_window(raw["base"], provider["windows"] if provider else [])
            stat = omni["calls"].get((raw["omniProvider"], raw["base"].lower()), {})
        else:
            window = _worst_window(provider["windows"] if provider else [])
            stat = omni["calls"].get((raw["provider"], raw["base"].lower()), {})

        calls = int(stat.get("calls", 0))
        errors = int(stat.get("errors", 0))
        rate_limits = int(stat.get("rate_limits", 0))

        status = _model_status(pstatus, window, calls, errors)
        lim = live_by_model.get((raw["provider"], raw["base"].lower()))
        if lim is None and raw["provider"] == "antigravity" and pstatus == "exhausted":
            lim = live_by_model.get(("antigravity", "*"))
        if lim is None and raw["provider"] == "opencode" and pstatus == "exhausted":
            lim = {"kind": "exhausted", "reason": "quota gratuita esaurita", "resetsAt": None, "at": None}
        if lim is not None:
            status = "exhausted" if lim["kind"] == "exhausted" else ("warning" if status == "ok" else status)
        used = window["usedPercent"] if window else None
        remaining = window["remainingPercent"] if window else None
        free = raw["base"].lower().endswith(":free")

        recommended = lim is None
        if status in ("exhausted", "error", "disabled"):
            recommended = False
        elif used is not None and used >= AVOID_PERCENT:
            recommended = False
        elif calls >= MIN_CALLS_FOR_RATE and errors / calls >= BAD_ERROR_RATE:
            recommended = False

        pkey = raw["id"]
        psum = sonda.summarize(probes.get(pkey) or [])
        tkey = (raw["omniProvider"], raw["base"].lower()) if raw["omniProvider"] else None
        tstat = traffic.get(tkey) if tkey else None
        fact = facts.get(raw["provider"]) or {}
        cap = (fact.get("requestCap") or {}).get(raw["base"])
        ctx = contexts.get(_norm_base(raw["base"]))

        models.append({
            "ids": raw["ids"],
            "context": ctx,
            "requestCap": cap,
            "speed": None if not psum else {
                "class": sonda.speed_class(psum), "totalMs": psum["totalMs"], "ttftMs": psum["ttftMs"],
                "tokS": psum["tokS"], "thinks": psum["thinks"], "lastAt": psum["lastAt"], "lastOk": psum["lastOk"],
                "lastKind": psum["lastKind"], "okRecent": psum["okRecent"], "nRecent": psum["nRecent"],
            },
            "_probe": psum,
            "traffic": None if not tstat else {"calls": tstat["calls"], "ok": tstat["ok"], "medianMs": tstat["medianMs"], "days": TRAFFIC_DAYS},
            "rules": fact.get("rules"),
            "nextResetAt": _next_reset(fact.get("reset"), moment),
            "id": raw["id"],
            "label": raw["label"],
            "provider": raw["provider"],
            "providerLabel": provider["label"] if provider else _provider_label(raw["provider"]),
            "status": status,
            "recommended": recommended,
            "usedPercent": used,
            "remainingPercent": remaining,
            "resetsAt": window["resetsAt"] if window else None,
            "maxInputTokens": raw["maxInputTokens"],
            "calls24h": calls,
            "errors24h": errors,
            "rateLimits24h": rate_limits,
            "note": (provider["summary"] if lim and raw["provider"] == "antigravity" and pstatus == "exhausted" else _limit_text(lim) if lim and lim.get("at") else (lim["reason"].capitalize() + " — non usare") if lim else _model_note(
                status, window, calls, errors, rate_limits,
                raw["role"], free, missing_provider,
            )),
        })

    keep_cautious = {m["id"] for m in _config_members(cfg) if m.get("cautela") and m.get("id")}
    for model in models:
        level, reasons = _verdict(model, model.pop("_probe"), model["traffic"], model["requestCap"])
        # «cautela» in world.json: Tommaso lo vuole in uso anche se poco affidabile; resta «no» solo se è giù o senza quota
        if level == "riserva" and set(model["ids"]) & keep_cautious:
            level = "cautela"
            reasons.append("in uso con cautela per scelta di Tommaso: se non risponde si va avanti senza")
        model["verdict"] = level
        model["verdictReasons"] = reasons
        model["recommended"] = level in ("usa", "cautela")
        if level in ("riserva", "no") and reasons and model["status"] == "ok":
            model["note"] = reasons[0][0].upper() + reasons[0][1:]

    # Provider che non risponde a nessuna prova della sonda: è giù, anche se la quota sembra piena.
    probe_down: dict[str, list[dict]] = {}
    for model in models:
        if model["speed"]:
            probe_down.setdefault(model["provider"], []).append(model)
    for pid, ms in probe_down.items():
        prov = providers_by_id.get(pid)
        if not prov or any(m["speed"]["lastOk"] for m in ms):
            continue
        kinds = {m["speed"]["lastKind"] for m in ms}
        if not kinds <= {"down", "timeout", "gone", "auth"} or kinds == {"gone"}:
            continue
        since = min(m["speed"]["lastAt"] for m in ms if m["speed"]["lastAt"])
        prov["status"] = "error"
        prov["summary"] = f"Non risponde alle prove ({', '.join(sorted(KIND_TEXT.get(k, k) for k in kinds))}) · ultima prova {_short_ts(since)}"
        for m in ms:
            if m["verdict"] != "no":
                m["verdict"], m["recommended"] = "no", False
                m["verdictReasons"].insert(0, "il provider non risponde")

    # 5. Avvisi: quote critiche, limiti di richieste, test di connessione, modelli in errore.
    alerts: list[dict] = []

    def add_alert(level: str, provider_id: str, text: str) -> None:
        alerts.append({"level": level, "provider": provider_id, "text": text})

    for provider in providers:
        if provider["status"] == "disabled":
            continue
        label = provider["label"]
        if provider["status"] == "exhausted" and not provider["windows"]:
            add_alert("error", provider["id"], f"{label}: {provider['summary'][0].lower()}{provider['summary'][1:]}" if provider.get("lines") else f"{label}: quota esaurita")
        if provider["status"] == "error" and provider["summary"].startswith("Non risponde alle prove"):
            add_alert("error", provider["id"], f"{label}: {provider['summary'][0].lower()}{provider['summary'][1:]}")
        if provider["status"] == "error" and not provider["windows"] and provider["group"] == "t3":
            add_alert("error", provider["id"], f"{label}: provider non disponibile")
        for window in provider["windows"]:
            used = window["usedPercent"]
            remaining = window["remainingPercent"]
            if window["id"] == "credits":
                if remaining is not None and remaining <= CREDITS_ALERT_PERCENT:
                    level = "error" if window["isExhausted"] or remaining <= 10 else "warning"
                    add_alert(level, provider["id"], f"{label}: {_pct(remaining)} crediti rimasti")
                continue
            if used is not None and used >= WARNING_PERCENT:
                level = "error" if window["isExhausted"] or used >= 100 else "warning"
                text = f"{label}: {window['label'].lower()} al {_pct(used)}"
                if window["resetsAt"]:
                    text += f" (si azzera {_short_ts(window['resetsAt'])})"
                add_alert(level, provider["id"], text)
        if provider["rateLimitedUntil"]:
            add_alert(
                "warning",
                provider["id"],
                f"{label}: limite di richieste attivo fino a {_short_ts(provider['rateLimitedUntil'])}",
            )
        for issue in omni_issues.get(provider["id"], []):
            level = "error" if provider["status"] == "error" else "warning"
            add_alert(level, provider["id"], f"{label}: {issue}")

    for model in models:
        if model["calls24h"] >= MIN_CALLS_FOR_RATE and model["errors24h"] / model["calls24h"] >= BAD_ERROR_RATE:
            level = "error" if model["errors24h"] / model["calls24h"] >= 0.8 else "warning"
            add_alert(
                level,
                model["provider"],
                f"{model['label']}: {model['errors24h']}/{model['calls24h']} errori nelle ultime 24h",
            )

    providers.sort(key=_provider_sort_key)
    provider_position = {provider["id"]: i for i, provider in enumerate(providers)}
    models.sort(key=lambda model: (
        VERDICT_RANK.get(model["verdict"], 9),
        _STATUS_RANK.get(model["status"], 5),
        provider_position.get(model["provider"], 99),
        model["label"].lower(),
    ))

    unique: dict[tuple, dict] = {}
    for alert in alerts:
        unique[(alert["level"], alert["provider"], alert["text"])] = alert
    alerts = sorted(
        unique.values(),
        key=lambda alert: (
            0 if alert["level"] == "error" else 1,
            provider_position.get(alert["provider"], 99),
            alert["text"],
        ),
    )

    return {
        "updatedAt": _iso(moment),
        "providers": providers,
        "models": models,
        "alerts": alerts,
    }
