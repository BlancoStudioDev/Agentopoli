#!/usr/bin/env python3
"""Test di `server/limits.py` con cache T3 e database OmniRoute finti.

    python3 -m unittest server/test_limits.py
"""
from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from server.limits import collect_limits  # noqa: E402
from server import limits, sonda  # noqa: E402

NOW = datetime(2026, 12, 8, 14, 0, tzinfo=timezone.utc)
FORBIDDEN_KEYS = {
    "api_key", "access_token", "refresh_token", "id_token", "email",
    "display_name", "last_error", "token", "password",
}
SECRETS = (
    "sk-live-SUPERSECRET-0123456789abcdef",
    "sk-abc12345",
    "tok_SUPERSECRET_0123456789abcdef",
    "refresh_SUPERSECRET_0123456789abcdef",
    "eyJhbGciOiJIUzI1NiJ9",
    "person@example.com",
    "api.example.com",
)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def write_json(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def claude_cache(weekly: float = 95.0) -> dict:
    return {
        "displayName": "Claude",
        "enabled": True,
        "status": "ready",
        "checkedAt": iso(NOW - timedelta(minutes=3)),
        "auth": {
            "status": "authenticated",
            "email": "person@example.com",
            "type": "Claude Pro",
        },
        "models": [
            {"slug": "claude-opus-5-5", "name": "Claude Opus 5.5", "isDefault": True},
            {"slug": "claude-sonnet-5-5", "name": "Claude Sonnet 5.5"},
        ],
        "usageLimits": {
            "checkedAt": iso(NOW - timedelta(minutes=2)),
            "windows": [
                {
                    "id": "five_hour", "kind": "session", "label": "Session",
                    "windowDurationMins": 300, "usedPercent": 13,
                    "resetsAt": iso(NOW + timedelta(minutes=30)),
                },
                {
                    "id": "seven_day", "kind": "weekly", "label": "Weekly",
                    "windowDurationMins": 10080, "usedPercent": weekly,
                    "resetsAt": iso(NOW + timedelta(days=2)),
                },
            ],
            "resetCredits": {"availableCount": 0},
        },
    }


def antigravity_cache() -> dict:
    return {
        "displayName": "Antigravity",
        "enabled": True,
        "status": "ready",
        "checkedAt": iso(NOW - timedelta(minutes=1)),
        "auth": {"status": "authenticated", "label": "Google account"},
        "models": [{"slug": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen", "isDefault": True}],
    }


def opencode_cache() -> dict:
    return {
        "displayName": "OpenCode",
        "enabled": True,
        "status": "ready",
        "checkedAt": iso(NOW - timedelta(minutes=5)),
        "auth": {"status": "authenticated"},
        "models": [
            {"slug": "opencode/deepseek-v4.1-flash-free", "name": "DeepSeek V4.1 Flash Free"},
            {"slug": "opencode/big-pickle", "name": "Big Pickle"},
        ],
        "usageLimits": {"checkedAt": iso(NOW), "windows": [], "unavailable": {"reason": "unsupported"}},
    }


def build_caches(base: Path, weekly: float = 95.0) -> Path:
    caches = base / "caches"
    caches.mkdir()
    write_json(caches / "claudeAgent.json", claude_cache(weekly))
    write_json(caches / "antigravity.json", antigravity_cache())
    write_json(caches / "antigravity_2.json", antigravity_cache())
    write_json(caches / "opencode.json", opencode_cache())
    write_json(caches / "codex.json", {
        "displayName": "Codex", "enabled": False, "status": "disabled",
        "checkedAt": iso(NOW), "models": [],
    })
    return caches


def build_db(path: Path) -> Path:
    connection = sqlite3.connect(path)
    try:
        connection.executescript("""
            CREATE TABLE provider_connections (
                id TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                name TEXT,
                is_active INTEGER DEFAULT 1,
                test_status TEXT,
                default_model TEXT,
                backoff_level INTEGER DEFAULT 0,
                rate_limited_until TEXT,
                error_code TEXT,
                last_error TEXT,
                last_tested TEXT,
                api_key TEXT,
                access_token TEXT,
                refresh_token TEXT,
                email TEXT,
                display_name TEXT,
                id_token TEXT
            );
            CREATE TABLE quota_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider TEXT NOT NULL,
                connection_id TEXT NOT NULL,
                window_key TEXT NOT NULL,
                remaining_percentage REAL,
                is_exhausted INTEGER DEFAULT 0,
                next_reset_at TEXT,
                created_at TEXT
            );
            CREATE TABLE call_logs (
                id TEXT PRIMARY KEY,
                timestamp TEXT NOT NULL,
                provider TEXT,
                model TEXT,
                status INTEGER
            );
        """)

        def conn(provider: str, **values) -> None:
            row = {
                "id": f"{provider}-1", "provider": provider, "name": provider,
                "is_active": 1, "test_status": "active", "default_model": None,
                "backoff_level": 0, "rate_limited_until": None, "error_code": None,
                "last_error": None, "last_tested": iso(NOW - timedelta(minutes=4)),
                "api_key": "sk-live-SUPERSECRET-0123456789abcdef",
                "access_token": "tok_SUPERSECRET_0123456789abcdef",
                "refresh_token": "refresh_SUPERSECRET_0123456789abcdef",
                "email": "person@example.com",
                "display_name": "Secret Person",
                "id_token": "eyJhbGciOiJIUzI1NiJ9.SECRET.SECRET",
            }
            row.update(values)
            cols = ", ".join(row)
            marks = ", ".join("?" for _ in row)
            connection.execute(f"INSERT INTO provider_connections ({cols}) VALUES ({marks})", tuple(row.values()))

        conn("openrouter")
        conn("xkiro", default_model="qwen/qwen3.8-max:free")
        conn("groq", default_model="openai/gpt-oss-120b")
        conn("runcrate", default_model="zai-org/GLM-5.3")
        conn(
            "broken",
            test_status="invalid_auth",
            error_code="invalid_auth",
            last_error=(
                "401 Unauthorized for person@example.com: "
                "https://api.example.com/v1/messages?key=sk-live-SUPERSECRET-0123456789abcdef"
            ),
        )
        conn(
            "sospetto",
            test_status="error",
            last_error="invalid api key sk-abc12345 for person@example.com https://api.example.com/v1",
        )
        conn("spento", is_active=0, test_status="disabled")
        conn("lento", rate_limited_until=iso(NOW + timedelta(hours=1)))

        def quota(provider: str, window: str, remaining: float, exhausted: int = 0,
                  resets: str | None = None, created: str | None = None) -> None:
            connection.execute(
                "INSERT INTO quota_snapshots (provider, connection_id, window_key, remaining_percentage,"
                " is_exhausted, next_reset_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    provider, f"{provider}-1", window, remaining, exhausted, resets,
                    created or iso(NOW - timedelta(minutes=10)),
                ),
            )

        # Riga vecchia: deve vincere sempre la più recente (20%, non 99%).
        quota("openrouter", "credits", 99.0, created=iso(NOW - timedelta(hours=3)))
        quota("openrouter", "credits", 20.0, resets=iso(NOW + timedelta(days=1)))
        quota("openrouter", "free_daily", 100.0, resets=iso(NOW + timedelta(hours=10)))
        quota("openrouter", "free_rpm", 100.0)
        quota("xkiro", "free_daily", 0.0, exhausted=1)

        calls = iter(range(1, 10_000))

        def call(provider: str, model: str, status: int, when: datetime) -> None:
            connection.execute(
                "INSERT INTO call_logs (id, timestamp, provider, model, status) VALUES (?, ?, ?, ?, ?)",
                (f"call-{next(calls)}", iso(when), provider, model, status),
            )

        recent = NOW - timedelta(hours=2)
        for status in (500, 500, 502, 429, 429, 200, 500, 429):
            call("groq", "openai/gpt-oss-120b", status, recent)
        call("xkiro", "qwen/qwen3.8-max:free", 200, recent)
        call("groq", "connection-test", 500, recent)
        call("groq", "old/model", 500, NOW - timedelta(hours=30))
        connection.commit()
    finally:
        connection.close()
    return path


CFG = {
    "council": {
        "members": [
            {"id": "opus", "name": "Claude Opus 5.5", "provider": "claudeAgent",
             "model": "claude-opus-5-5", "role": "Presidente"},
            {"id": "gemini", "name": "Gemini 4 Hydrogen", "provider": "antigravity",
             "model": "gemini-4-hydrogen", "role": "Revisore"},
            {"id": "deepseek", "name": "DeepSeek V4.1 Flash", "provider": "opencode",
             "model": "opencode/deepseek-v4.1-flash-free", "role": "Revisore"},
            {"id": "glm", "name": "GLM 5.3", "provider": "opencode",
             "model": "omniroute/runcrate/zai-org/GLM-5.3", "role": "Revisore"},
        ]
    },
    "crew": {
        "members": [
            {"id": "qwen-max", "name": "Qwen 3.8 Max", "via": "opencode", "provider": "opencode",
             "model": "omniroute/xkiro/qwen/qwen3.8-max:free", "maxInputTokens": 60000,
             "role": "Programmatore di missione"},
            {"id": "gpt-oss", "name": "GPT-OSS 120B", "via": "consulto", "provider": "omniroute",
             "model": "groq/openai/gpt-oss-120b", "maxInputTokens": 5000,
             "role": "Consulente lampo"},
            {"id": "qwen-27b", "name": "Qwen 3.8 27B", "via": "consulto", "provider": "omniroute",
             "model": "groq/qwen/qwen3.8-27b", "maxInputTokens": 5000},
        ]
    },
}


def by_id(items: list[dict], key: str = "id") -> dict:
    return {item[key]: item for item in items}


class LimitsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.caches = build_caches(self.base)
        self.db = build_db(self.base / "storage.sqlite")
        self.result = collect_limits(CFG, NOW, self.caches, self.db)
        self.providers = by_id(self.result["providers"])
        self.models = by_id(self.result["models"])

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_shape_and_serializable(self) -> None:
        self.assertEqual(set(self.result), {"updatedAt", "providers", "models", "alerts"})
        self.assertEqual(self.result["updatedAt"], "2026-12-08T14:00:00Z")
        json.dumps(self.result, ensure_ascii=False)

        provider_keys = {
            "id", "label", "group", "enabled", "status", "summary",
            "checkedAt", "windows", "rateLimitedUntil", "lines", "rules", "nextResetAt",
        }
        model_keys = {
            "id", "label", "provider", "providerLabel", "status", "recommended",
            "usedPercent", "remainingPercent", "resetsAt", "maxInputTokens",
            "calls24h", "errors24h", "rateLimits24h", "note",
            "ids", "context", "requestCap", "speed", "traffic", "rules", "nextResetAt",
            "verdict", "verdictReasons",
        }
        for provider in self.result["providers"]:
            self.assertEqual(set(provider), provider_keys)
            self.assertIn(provider["group"], ("t3", "omniroute"))
            self.assertIn(provider["status"], ("ok", "warning", "exhausted", "error", "disabled"))
            for window in provider["windows"]:
                self.assertEqual(
                    set(window),
                    {"id", "label", "usedPercent", "remainingPercent", "resetsAt", "isExhausted"},
                )
        for model in self.result["models"]:
            self.assertEqual(set(model), model_keys)
            self.assertIsInstance(model["maxInputTokens"], (int, type(None)))
            self.assertIsInstance(model["calls24h"], int)
            self.assertIsInstance(model["recommended"], bool)
            self.assertIn(model["verdict"], ("usa", "cautela", "riserva", "no"))

    def test_claude_near_weekly_limit(self) -> None:
        claude = self.providers["claudeAgent"]
        self.assertEqual(claude["group"], "t3")
        self.assertTrue(claude["enabled"])
        self.assertEqual(claude["status"], "warning")
        self.assertIn("95% settimanale", claude["summary"])
        self.assertIn("13% sessione", claude["summary"])
        self.assertEqual(len(claude["windows"]), 2)

        model = self.models["claude-opus-5-5"]
        self.assertEqual(model["provider"], "claudeAgent")
        self.assertEqual(model["providerLabel"], "Claude")
        self.assertEqual(model["status"], "warning")
        self.assertEqual(model["usedPercent"], 95.0)
        self.assertEqual(model["remainingPercent"], 5.0)
        self.assertFalse(model["recommended"])
        self.assertIn("95% settimanale usato", model["note"])
        self.assertIn("evitare", model["note"])

        texts = [alert["text"] for alert in self.result["alerts"]]
        self.assertTrue(any("settimanale al 95%" in text for text in texts))

    def test_antigravity_instances_are_aggregated(self) -> None:
        gemini = self.providers["antigravity"]
        self.assertEqual(gemini["label"], "Gemini (Antigravity)")
        self.assertTrue(gemini["enabled"])
        self.assertEqual(gemini["status"], "ok")
        self.assertEqual(gemini["summary"], "2 account pronti")
        self.assertEqual(len(gemini["windows"]), 0)
        model = self.models["gemini-4-hydrogen"]
        self.assertTrue(model["recommended"])
        self.assertIsNone(model["usedPercent"])

    def test_opencode_without_numeric_limits(self) -> None:
        opencode = self.providers["opencode"]
        self.assertEqual(opencode["status"], "ok")
        self.assertEqual(opencode["summary"], "Limiti non disponibili")
        deepseek = self.models["opencode/deepseek-v4.1-flash-free"]
        self.assertEqual(deepseek["provider"], "opencode")
        self.assertTrue(deepseek["recommended"])

    def test_disabled_providers_at_the_bottom(self) -> None:
        codex = self.providers["codex"]
        spento = self.providers["omniroute:spento"]
        self.assertFalse(codex["enabled"])
        self.assertEqual(codex["status"], "disabled")
        self.assertEqual(codex["summary"], "Disabilitato")
        self.assertFalse(spento["enabled"])
        self.assertEqual(spento["status"], "disabled")

        ids = [provider["id"] for provider in self.result["providers"]]
        first_disabled = min(ids.index("codex"), ids.index("omniroute:spento"))
        self.assertTrue(all(
            self.providers[pid]["enabled"] for pid in ids[:first_disabled]
        ), ids)
        self.assertGreater(ids.index("codex"), ids.index("claudeAgent"))

    def test_openrouter_credits_and_latest_snapshot(self) -> None:
        router = self.providers["omniroute:openrouter"]
        self.assertEqual(router["label"], "OpenRouter")
        self.assertTrue(router["enabled"])
        self.assertEqual(router["status"], "warning")
        self.assertEqual(router["summary"], "20% crediti rimasti")
        credits = next(w for w in router["windows"] if w["id"] == "credits")
        self.assertEqual(credits["remainingPercent"], 20.0)
        self.assertEqual(credits["usedPercent"], 80.0)
        self.assertFalse(credits["isExhausted"])
        texts = [alert["text"] for alert in self.result["alerts"]]
        self.assertTrue(any("20% crediti rimasti" in text for text in texts))

    def test_xkiro_exhausted_quota(self) -> None:
        xkiro = self.providers["omniroute:xkiro"]
        self.assertEqual(xkiro["status"], "exhausted")
        self.assertIn("esaurita", xkiro["summary"])
        qwen = self.models["omniroute/xkiro/qwen/qwen3.8-max:free"]
        self.assertEqual(qwen["provider"], "omniroute:xkiro")
        self.assertEqual(qwen["providerLabel"], "xKiro")
        self.assertEqual(qwen["status"], "exhausted")
        self.assertFalse(qwen["recommended"])
        self.assertEqual(qwen["maxInputTokens"], 60000)
        self.assertEqual(qwen["usedPercent"], 100.0)

    def test_recent_call_errors_make_model_unrecommended(self) -> None:
        gpt = self.models["omniroute/groq/openai/gpt-oss-120b"]
        self.assertEqual(gpt["calls24h"], 8)
        self.assertEqual(gpt["errors24h"], 7)
        self.assertEqual(gpt["rateLimits24h"], 3)
        self.assertEqual(gpt["status"], "error")
        self.assertFalse(gpt["recommended"])
        self.assertIn("7/8 errori nelle ultime 24h", gpt["note"])
        self.assertEqual(gpt["maxInputTokens"], 5000)

    def test_call_logs_window_and_connection_test_are_excluded(self) -> None:
        self.assertNotIn("omniroute/groq/old/model", self.models)
        for model in self.result["models"]:
            self.assertNotIn("connection-test", model["id"])

    def test_rate_limited_connection_warns(self) -> None:
        lento = self.providers["omniroute:lento"]
        self.assertEqual(lento["status"], "warning")
        self.assertTrue(lento["rateLimitedUntil"])
        self.assertIn("Limite attivo", lento["summary"])
        texts = [
            alert["text"] for alert in self.result["alerts"]
            if alert["provider"] == "omniroute:lento"
        ]
        self.assertTrue(any("limite di richieste" in text.lower() for text in texts))

    def test_failing_connection_alert_is_sanitized(self) -> None:
        broken = self.providers["omniroute:broken"]
        self.assertEqual(broken["status"], "error")
        self.assertEqual(broken["summary"], "Errore di connessione")
        texts = [alert["text"] for alert in self.result["alerts"] if alert["provider"] == "omniroute:broken"]
        self.assertTrue(texts)
        self.assertTrue(any("HTTP 401" in text for text in texts))
        self.assertTrue(any(
            alert["level"] == "error"
            for alert in self.result["alerts"]
            if alert["provider"] == "omniroute:broken"
        ))

    def test_no_secret_or_sensitive_field(self) -> None:
        payload = json.dumps(self.result, ensure_ascii=False)
        for secret in SECRETS:
            self.assertNotIn(secret, payload)

        def walk(node) -> None:
            if isinstance(node, dict):
                for key, value in node.items():
                    self.assertNotIn(key, FORBIDDEN_KEYS)
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)

        walk(self.result)

    def test_claude_exhausted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            caches = build_caches(base, weekly=100.0)
            db = build_db(base / "storage.sqlite")
            result = collect_limits(CFG, NOW, caches, db)
            claude = by_id(result["providers"])["claudeAgent"]
            self.assertEqual(claude["status"], "exhausted")
            model = by_id(result["models"])["claude-opus-5-5"]
            self.assertEqual(model["status"], "exhausted")
            self.assertFalse(model["recommended"])
            self.assertIn("esaurita", model["note"])
            alerts = [a for a in result["alerts"] if a["provider"] == "claudeAgent"]
            self.assertTrue(any(alert["level"] == "error" for alert in alerts))

    def test_missing_sources_fall_back_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            result = collect_limits(
                None,
                NOW,
                base / "cache-che-non-esiste",
                base / "db-che-non-esiste.sqlite",
            )
            self.assertEqual(result["providers"], [])
            self.assertEqual(result["models"], [])
            self.assertEqual(result["alerts"], [])
            self.assertEqual(result["updatedAt"], "2026-12-08T14:00:00Z")
            json.dumps(result)

    def test_empty_but_present_database_and_caches(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / "caches").mkdir()
            sqlite3.connect(base / "vuoto.sqlite").close()
            result = collect_limits(None, NOW, base / "caches", base / "vuoto.sqlite")
            self.assertEqual(result["providers"], [])
            self.assertEqual(result["models"], [])
            self.assertEqual(result["alerts"], [])



class LiveLimitsTest(unittest.TestCase):
    """Limiti letti dagli errori veri dei thread di T3 Code (OpenCode Zen, account Gemini)."""

    def test_errors_mark_providers_and_models(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            caches = tmp / "caches"
            caches.mkdir()
            for name in ("antigravity.json", "antigravity_2.json"):
                (caches / name).write_text(json.dumps({"enabled": True, "status": "ready", "auth": {"status": "authenticated"}, "models": [{"slug": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen"}]}))
            (caches / "opencode.json").write_text(json.dumps({"enabled": True, "status": "ready", "models": [{"slug": "opencode/deepseek-v4.1-flash-free", "name": "DeepSeek"}], "usageLimits": {"windows": [], "unavailable": {"reason": "unsupported"}}}))
            db = tmp / "state.sqlite"
            c = sqlite3.connect(db)
            c.execute("CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, provider_instance_id TEXT, payload_json TEXT, status TEXT, completed_at TEXT)")
            c.execute("CREATE TABLE orchestration_v2_projection_turn_items (run_id TEXT, type TEXT, updated_at TEXT, payload_json TEXT)")

            def fail(run, inst, model, failure, at):
                c.execute("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?)", (run, inst, json.dumps({"modelSelection": {"model": model}}), "failed", at))
                c.execute("INSERT INTO orchestration_v2_projection_turn_items VALUES (?,?,?,?)", (run, "error", at, json.dumps({"failure": failure})))

            iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%S.000Z")
            fail("r1", "antigravity", "gemini-4-hydrogen", {"class": "usage_limit", "code": "RESOURCE_EXHAUSTED", "message": "Individual quota reached.", "resetAt": iso(NOW + timedelta(days=4))}, iso(NOW - timedelta(hours=1)))
            fail("r2", "opencode", "opencode/deepseek-v4.1-flash-free", {"class": "provider_error", "code": "provider.free-limit", "message": "Free usage limit reached."}, iso(NOW - timedelta(minutes=30)))
            # un rallentamento vecchio di 5 ore non conta più
            fail("r3", "opencode", "omniroute/xkiro/qwen/qwen3.8-max:free", {"class": "usage_limit", "code": "provider.rate-limit", "message": "All credentials are cooling down"}, iso(NOW - timedelta(hours=5)))
            c.commit()
            c.close()
            result = collect_limits({}, now=NOW, t3_caches_dir=caches, omniroute_db=tmp / "none.sqlite", t3_state_db=db)
            prov = {p["id"]: p for p in result["providers"]}
            self.assertEqual(prov["antigravity"]["status"], "warning")          # un account su due libero
            self.assertEqual([l["text"].startswith("Disponibile") for l in prov["antigravity"]["lines"]], [False, True])
            self.assertEqual(prov["opencode"]["status"], "exhausted")
            self.assertTrue(any("OpenCode" in a["text"] for a in result["alerts"]))
            gem = next(m for m in result["models"] if m["provider"] == "antigravity")
            self.assertFalse(gem["recommended"])
            self.assertNotIn("omniroute:xkiro", {k for k, p in prov.items() if p["lines"]})


class SondaVerdictTest(unittest.TestCase):
    """Sonda: classificazione degli errori, ritorno dagli errori, verdetti."""

    def test_classify(self) -> None:
        self.assertEqual(sonda.classify(404, "This model is unavailable for free."), "gone")
        self.assertEqual(sonda.classify(429, "You've reached today's free-model token quota."), "exhausted")
        self.assertEqual(sonda.classify(529, "Free capacity is full right now."), "throttled")
        self.assertEqual(sonda.classify(429, "Too Many Requests"), "throttled")
        self.assertEqual(sonda.classify(None, "[521]: Provider error"), "down")

    def test_reset_from_error(self) -> None:
        at = datetime(2026, 12, 10, 8, 0, tzinfo=timezone.utc)
        self.assertEqual(sonda.reset_from_error("Please retry in 3600 seconds.", at), "2026-12-10T09:00:00Z")
        self.assertEqual(sonda.reset_from_error("Please try again in 1m30s", at), "2026-12-10T08:01:30Z")
        self.assertIsNone(sonda.reset_from_error("Too Many Requests", at))

    def test_due(self) -> None:
        now = datetime(2026, 12, 10, 8, 0, tzinfo=timezone.utc)
        t = {"omni": "xkiro"}
        self.assertTrue(sonda.due(t, [], now))
        self.assertFalse(sonda.due(t, [{"ok": True, "at": "2026-12-10T07:00:00Z"}], now))
        self.assertTrue(sonda.due(t, [{"ok": True, "at": "2026-12-10T04:00:00Z"}], now))
        self.assertTrue(sonda.due(t, [{"ok": False, "at": "2026-12-10T07:00:00Z"}], now))
        # quota finita con ritorno noto: non si riprova prima
        self.assertFalse(sonda.due(t, [{"ok": False, "at": "2026-12-10T07:00:00Z", "resetsAt": "2026-12-11T00:00:00Z"}], now))

    def _m(self, **kw):
        m = {"status": "ok", "provider": "omniroute:x", "usedPercent": None, "note": "", "calls24h": 0, "errors24h": 0}
        m.update(kw)
        return m

    def _p(self, **kw):
        p = {"lastOk": True, "lastKind": "ok", "lastError": None, "okRecent": 3, "nRecent": 3, "totalMs": 2000}
        p.update(kw)
        return p

    def test_verdicts(self) -> None:
        v = lambda *a, **k: limits._verdict(*a, **k)[0]  # noqa: E731
        self.assertEqual(v(self._m(), self._p(), None, None), "usa")
        self.assertEqual(v(self._m(status="exhausted", note="Quota esaurita"), self._p(), None, None), "no")
        self.assertEqual(v(self._m(), self._p(lastOk=False, lastKind="gone", okRecent=2), None, None), "no")
        self.assertEqual(v(self._m(), self._p(lastOk=False, lastKind="down", okRecent=0, nRecent=2), None, None), "no")
        self.assertEqual(v(self._m(), self._p(totalMs=120_000), None, None), "riserva")
        self.assertEqual(v(self._m(), self._p(totalMs=45_000), None, None), "cautela")
        self.assertEqual(v(self._m(usedPercent=85.0), self._p(), None, None), "cautela")
        self.assertEqual(v(self._m(usedPercent=95.0), self._p(), None, None), "riserva")
        # pochi successi nei lavori veri: riserva, a meno che le ultime prove vadano
        bad = {"calls": 216, "ok": 17, "medianMs": 5000}
        self.assertEqual(v(self._m(), self._p(okRecent=1, nRecent=1), bad, None), "riserva")
        self.assertEqual(v(self._m(), self._p(okRecent=3, nRecent=3), bad, None), "cautela")
        level, reasons = limits._verdict(self._m(), self._p(), None, 8000)
        self.assertEqual(level, "usa")
        self.assertTrue(any("richieste piccole" in r for r in reasons))

    def test_probe_limits_become_live(self) -> None:
        probes = {"omniroute/xkiro/qwen/qwen3.8-max:free": [
            {"ok": True, "at": "2026-12-09T10:00:00Z"},
            {"ok": False, "kind": "exhausted", "at": "2026-12-10T07:00:00Z", "error": "today's free-model token quota"},
        ]}
        fails, oks = limits._probe_limits(probes)
        self.assertEqual(len(fails), 1)
        self.assertEqual(fails[0]["kind"], "exhausted")
        self.assertEqual(oks[("opencode", "omniroute/xkiro/qwen/qwen3.8-max:free")], "2026-12-09T10:00:00Z")

    def test_next_reset(self) -> None:
        now = datetime(2026, 12, 10, 8, 30, tzinfo=timezone.utc)   # giovedì
        self.assertEqual(limits._next_reset("daily-utc", now), "2026-12-11T00:00:00Z")
        self.assertEqual(limits._next_reset("weekly-mon", now), "2026-12-14T00:00:00Z")
        self.assertEqual(limits._next_reset("monthly", now), "2027-01-01T00:00:00Z")
        self.assertEqual(limits._next_reset("daily-pt", now), "2026-12-11T08:00:00Z")
        self.assertIsNone(limits._next_reset("none", now))


class RemoteCodexTest(unittest.TestCase):
    """GPT-6.2 Sol: Codex gira sul Mac, il server ne conosce stato e quote dal reporter."""

    NOW = datetime(2026, 12, 12, 18, 0, tzinfo=timezone.utc)

    def remote(self, age_s: float, cache: dict | None) -> dict:
        seen = self.NOW.timestamp() - age_s
        out = {"envs": {"mac": seen}, "providers": {}}
        if cache is not None:
            out["providers"]["codex"] = {"env": "mac", "seen": seen, "cache": cache}
        return out

    def test_mac_silent_is_error(self) -> None:
        p = limits._remote_codex(self.remote(3600, {"enabled": True, "status": "ready"}), self.NOW)
        self.assertEqual(p["status"], "error")
        self.assertIn("Il Mac non risponde", p["summary"])
        self.assertEqual(limits._remote_codex({}, self.NOW)["status"], "error")

    def test_quota_windows(self) -> None:
        cache = {"enabled": True, "status": "ready", "authStatus": "authenticated", "usageLimits": {"windows": [
            {"id": "five_hour", "kind": "session", "usedPercent": 85, "resetsAt": "2026-12-12T20:00:00Z"},
            {"id": "seven_day", "kind": "weekly", "usedPercent": 10, "resetsAt": "2026-12-15T00:00:00Z"}]}}
        p = limits._remote_codex(self.remote(5, cache), self.NOW)
        self.assertEqual(p["status"], "warning")
        self.assertTrue(p["summary"].endswith("sul Mac"))
        cache["usageLimits"]["windows"][0]["usedPercent"] = 100
        self.assertEqual(limits._remote_codex(self.remote(5, cache), self.NOW)["status"], "exhausted")

    def test_old_reporter_and_logged_out(self) -> None:
        self.assertEqual(limits._remote_codex(self.remote(5, None), self.NOW)["status"], "ok")
        p = limits._remote_codex(self.remote(5, {"enabled": True, "status": "ready", "authStatus": "unauthenticated"}), self.NOW)
        self.assertEqual(p["status"], "error")

    def test_council_instance_and_guard(self) -> None:
        cache = {"enabled": True, "status": "ready", "usageLimits": {"windows": [
            {"id": "five_hour", "kind": "session", "usedPercent": 75, "resetsAt": "2026-12-12T20:00:00Z"}]}}
        r = self.remote(5, None)
        seen = r["envs"]["mac"]
        r["providers"]["codex"] = {"env": "mac", "seen": seen, "cache": {"enabled": False, "status": "disabled"}}
        r["providers"]["codex_consiglio"] = {"env": "mac", "seen": seen, "cache": cache}
        r["providers"]["_guard"] = {"env": "mac", "seen": seen, "cache": {"minLeft": 30, "off": True, "resetsAt": "2026-12-12T20:00:00Z"}}
        p = limits._remote_codex(r, self.NOW)
        self.assertEqual(p["status"], "ok")          # il Consiglio ha il suo Codex acceso
        self.assertIn("spento dal limite", p["summary"])
        raw = limits._model_from_member({"id": "gpt", "provider": "codex_consiglio", "model": "gpt-6.2-sol"}, set())
        self.assertEqual(raw["provider"], "codex")

    def test_member_becomes_codex_model(self) -> None:
        raw = limits._model_from_member({"id": "gpt", "name": "GPT-6.2 Sol", "provider": "codex", "model": "gpt-6.2-sol"}, set())
        self.assertEqual(raw["provider"], "codex")
        self.assertEqual(raw["ids"], ["gpt"])


if __name__ == "__main__":
    unittest.main()
