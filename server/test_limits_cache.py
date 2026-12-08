#!/usr/bin/env python3
"""Test della cache dei limiti del server: TTL, rilettura e fallback.

    python3 -m unittest server/test_limits_cache.py
"""
from __future__ import annotations

import contextlib
import io
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from server.agentopoli import Limits  # noqa: E402

PAYLOAD = {
    "updatedAt": "2026-12-08T14:00:00Z",
    "providers": [],
    "models": [],
    "alerts": [],
}


class LimitsCacheTest(unittest.TestCase):
    def test_keeps_result_for_a_minute(self) -> None:
        cache = Limits()
        with mock.patch("server.agentopoli.limits.collect_limits", return_value=PAYLOAD) as collect:
            self.assertIs(cache.get({}), PAYLOAD)
            self.assertIs(cache.get({}), PAYLOAD)
        collect.assert_called_once()

    def test_expired_cache_reads_again(self) -> None:
        cache = Limits()
        with mock.patch("server.agentopoli.limits.collect_limits", return_value=PAYLOAD) as collect:
            cache.get({})
            cache.at -= Limits.TTL + 1
            cache.get({})
        self.assertEqual(collect.call_count, 2)

    def test_error_falls_back_to_last_good(self) -> None:
        cache = Limits()
        with mock.patch(
            "server.agentopoli.limits.collect_limits",
            side_effect=[PAYLOAD, RuntimeError("boom")],
        ):
            first = cache.get({})
            cache.at = 0
            with contextlib.redirect_stderr(io.StringIO()):
                second = cache.get({})
        self.assertIs(second, first)

    def test_error_without_previous_data_returns_alert(self) -> None:
        cache = Limits()
        with mock.patch("server.agentopoli.limits.collect_limits", side_effect=RuntimeError("boom")):
            with contextlib.redirect_stderr(io.StringIO()):
                data = cache.get({})
        self.assertEqual(data["providers"], [])
        self.assertEqual(data["models"], [])
        self.assertTrue(data["alerts"])
        self.assertEqual(data["alerts"][0]["level"], "error")


if __name__ == "__main__":
    unittest.main()
