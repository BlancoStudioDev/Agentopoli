"""Test del limite OpenAI di Tommaso (collector.OpenAIGuard): python3 -m unittest server.test_openai_guard"""
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

try:
    from server import collector
except ImportError:  # lanciato da server/
    import collector


def now(h, m=0):
    return datetime(2026, 12, 12, h, m, tzinfo=timezone.utc)


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / "userdata").mkdir()
        (self.tmp / "caches").mkdir()
        self.db = self.tmp / "userdata" / "statev2.sqlite"
        self.db.write_text("")
        self.settings = self.tmp / "userdata" / "settings.json"
        self.settings.write_text(json.dumps({"theme": "x", "providerInstances": {"codex": {"driver": "codex", "enabled": True}}}))
        self.guard = self.make_guard()

    def make_guard(self):
        return collector.OpenAIGuard(self.db, 30, self.tmp / "state.json")

    def usage(self, used, resets="2026-12-12T20:00:00Z", name="codex_consiglio.json", checked="2026-12-12T18:00:00Z"):
        (self.tmp / "caches" / name).write_text(json.dumps({"usageLimits": {"checkedAt": checked, "windows": [
            {"id": "five_hour", "kind": "session", "usedPercent": used, "resetsAt": resets},
            {"id": "seven_day", "kind": "weekly", "usedPercent": 5, "resetsAt": "2026-12-17T00:00:00Z"}]}}))

    def tick(self, at):
        self.guard.last = 0
        return self.guard.tick(at)

    def inst(self):
        return json.loads(self.settings.read_text())["providerInstances"]

    def test_creates_council_instance_and_keeps_other_settings(self):
        self.usage(10)
        self.tick(now(18))
        inst = self.inst()
        self.assertEqual(inst["codex_consiglio"]["driver"], "codex")
        self.assertTrue(inst["codex_consiglio"]["enabled"])
        self.assertTrue(inst["codex"]["enabled"])
        self.assertEqual(json.loads(self.settings.read_text())["theme"], "x")

    def test_turns_off_at_30_left_only_mine(self):
        self.usage(69)
        self.tick(now(18))
        self.assertTrue(self.inst()["codex"]["enabled"])
        self.usage(70)
        msg = self.tick(now(18, 5))
        self.assertIn("spento", msg)
        self.assertFalse(self.inst()["codex"]["enabled"])
        self.assertTrue(self.inst()["codex_consiglio"]["enabled"])

    def test_manual_reenable_is_undone_and_reset_turns_on(self):
        self.usage(80)
        self.tick(now(18))
        s = json.loads(self.settings.read_text())
        s["providerInstances"]["codex"]["enabled"] = True
        self.settings.write_text(json.dumps(s))
        self.usage(95)
        self.tick(now(19))
        self.assertFalse(self.inst()["codex"]["enabled"])
        # lo stato sopravvive al riavvio del reporter
        self.guard = self.make_guard()
        self.usage(2, resets="2026-12-13T01:00:00Z", checked="2026-12-12T20:01:00Z")
        msg = self.tick(now(20, 1))
        self.assertIn("riacceso", msg)
        self.assertTrue(self.inst()["codex"]["enabled"])

    def test_reset_time_alone_turns_on(self):
        self.usage(75)
        self.tick(now(18))
        self.assertFalse(self.inst()["codex"]["enabled"])
        self.tick(now(20, 0))   # resetsAt raggiunto anche senza dati nuovi
        self.assertTrue(self.inst()["codex"]["enabled"])

    def test_no_window_does_nothing(self):
        self.tick(now(18))
        self.assertTrue(self.inst()["codex"]["enabled"])


if __name__ == "__main__":
    unittest.main()
