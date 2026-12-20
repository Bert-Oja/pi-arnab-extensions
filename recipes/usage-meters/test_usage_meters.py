"""Offline tests for the usage-meters recipes: python3 -m unittest recipes/usage-meters/test_usage_meters.py"""

import importlib.util
import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).parent
NOW = datetime(2026, 12, 3, 1, 0, tzinfo=UTC)


def load(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


claude = load("claude-usage-meters")
kimi = load("kimi-usage-meters")

CLAUDE_TEXT = """Current session: 12.5% used · resets Dec 3, 4am (UTC)
Current week (all models): 40% used · resets Dec 6, 1am (UTC)
Current week (Opus): 70% used · resets Dec 6, 1am (UTC)
"""


class ClaudeTests(unittest.TestCase):
    def test_meters_from_usage_text(self):
        out = claude.meters(CLAUDE_TEXT, NOW)["meters"]
        self.assertEqual([m["id"] for m in out], ["5h", "7d", "7d-opus"])
        self.assertEqual([m["value"] for m in out], [12.5, 40.0, 70.0])
        self.assertEqual(out[1]["resetsAt"], "2026-12-06T01:00:00Z")
        self.assertEqual([m.get("primary") for m in out], [None, True, None], "the weekly limit is the one on the chip")

    def test_projection_is_the_used_share_scaled_to_the_whole_window(self):
        week = claude.meters(CLAUDE_TEXT, NOW)["meters"][1]
        # 3 of 7 days remain, so 4 have passed: 40% * 7 / 4
        self.assertEqual(week["projected"], 70.0)

    def test_reset_without_a_year_picks_the_nearest_one(self):
        late = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
        self.assertEqual(claude.parse_reset("Jan 2, 3am", late), datetime(2027, 1, 2, 3, 0, tzinfo=UTC))
        early = datetime(2027, 1, 1, 0, 30, tzinfo=UTC)
        self.assertEqual(claude.parse_reset("Dec 31, 11pm", early), datetime(2026, 12, 31, 23, 0, tzinfo=UTC), "just passed, in the old year")
        self.assertIsNone(claude.parse_reset("someday", NOW))

    def test_missing_weekly_limit_is_an_error_not_a_guess(self):
        with self.assertRaises(SystemExit):
            claude.meters("Current session: 5% used", NOW)

    def test_a_limit_without_a_reset_time_still_shows(self):
        out = claude.meters("Current week (all models): 10% used", NOW)["meters"]
        self.assertEqual(out[0]["value"], 10.0)
        self.assertNotIn("resetsAt", out[0])
        self.assertNotIn("projected", out[0])

    def test_input_file_prints_json(self):
        path = HERE / "_claude_sample.txt"
        path.write_text(CLAUDE_TEXT)
        try:
            done = subprocess.run([sys.executable, str(HERE / "claude-usage-meters.py"), "--input", str(path)], capture_output=True, text=True, check=True)
        finally:
            path.unlink()
        self.assertEqual(len(json.loads(done.stdout)["meters"]), 3)


# A stand-in for `claude`: renews the login the way Claude does (write a new file, rename it over the old one) and
# reports how much history it can see. It never contacts anything.
FAKE_CLAUDE = """#!/usr/bin/env python3
import os, pathlib
config = pathlib.Path(os.environ["CLAUDE_CONFIG_DIR"])
fresh = config / ".credentials.json.new"
fresh.write_text("renewed")
os.replace(fresh, config / ".credentials.json")
print(f"history entries: {len(list((config / 'projects').iterdir()))}")
"""


class ClaudeIsolationTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: subprocess.run(["rm", "-rf", str(self.root)], check=True))
        self.config = self.root / "config"
        self.config.mkdir()
        (self.config / ".credentials.json").write_text("original")
        history = self.root / "history"  # `projects` may be a link to another volume; the link stays put.
        history.mkdir()
        (history / "session.jsonl").write_text("{}")
        (self.config / "projects").symlink_to(history)
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        (bin_dir / "claude").write_text(FAKE_CLAUDE)
        (bin_dir / "claude").chmod(0o755)
        self.env = {"CLAUDE_CONFIG_DIR": str(self.config), "PATH": f"{bin_dir}:/usr/bin:/bin"}

    def test_only_the_history_is_covered_and_the_config_directory_stays_real(self):
        seen = {}

        def fake_run(command, **kwargs):
            seen["command"], seen["env"] = command, kwargs["env"]
            return subprocess.CompletedProcess(command, 0, stdout=CLAUDE_TEXT, stderr="")

        text = claude.usage_text(self.env, fake_run, lambda name, path=None: "/usr/bin/bwrap")
        self.assertEqual(text, CLAUDE_TEXT)
        self.assertEqual(seen["command"], ["/usr/bin/bwrap", "--dev-bind", "/", "/", "--tmpfs", str(self.root / "history"),
                                           "--die-with-parent", "--", "claude", "-p", "/usage", "--no-session-persistence"])
        self.assertEqual(seen["env"], self.env, "same config directory, no throwaway login")
        self.assertEqual(sorted(p.name for p in self.config.iterdir()), [".credentials.json", "projects"])
        self.assertEqual((self.config / ".credentials.json").read_text(), "original", "never read, copied or replaced")

    def test_an_atomic_login_renewal_lands_in_the_real_config_directory(self):
        before = (self.config / ".credentials.json").stat().st_ino

        def run_inner(command, **kwargs):  # what Bubblewrap would execute, minus the namespace
            inner = command[command.index("--") + 1:]
            return subprocess.run(inner, **kwargs)

        claude.usage_text(self.env, run_inner, lambda name, path=None: "/usr/bin/bwrap")
        login = self.config / ".credentials.json"
        self.assertEqual(login.read_text(), "renewed")
        self.assertNotEqual(login.stat().st_ino, before)
        self.assertFalse(login.is_symlink())

    def test_without_history_claude_runs_directly(self):
        (self.config / "projects").unlink()
        seen = {}

        def fake_run(command, **kwargs):
            seen["command"] = command
            return subprocess.CompletedProcess(command, 0, stdout=CLAUDE_TEXT, stderr="")

        claude.usage_text(self.env, fake_run, lambda name, path=None: None)
        self.assertEqual(seen["command"], ["claude", "-p", "/usage", "--no-session-persistence"])

    def test_missing_bubblewrap_fails_clearly_without_running_claude(self):
        def never(command, **kwargs):
            raise AssertionError("must not run unisolated")

        with self.assertRaisesRegex(SystemExit, r"Bubblewrap \(bwrap\) is needed.*README"):
            claude.usage_text(self.env, never, lambda name, path=None: None)

    def test_a_bubblewrap_start_failure_is_reported_and_claude_errors_are_not_mistaken_for_it(self):
        def denied(command, **kwargs):
            return subprocess.CompletedProcess(command, 1, stdout="", stderr="bwrap: setting up uid map: Permission denied\n")

        with self.assertRaises(SystemExit) as stopped:
            claude.usage_text(self.env, denied, lambda name, path=None: "/usr/bin/bwrap")
        self.assertRegex(str(stopped.exception), r"Bubblewrap could not start \(AppArmor may block it\); see .*README")
        self.assertNotIn("uid map", str(stopped.exception), "never forwards the child's stderr")

        def claude_failed(command, **kwargs):  # parseable output does not excuse a failed run
            return subprocess.CompletedProcess(command, 1, stdout=CLAUDE_TEXT, stderr="secret-looking detail\n")

        with self.assertRaises(SystemExit) as stopped:
            claude.usage_text(self.env, claude_failed, lambda name, path=None: "/usr/bin/bwrap")
        self.assertEqual(str(stopped.exception), "claude-usage-meters: `claude -p /usage` failed with exit status 1")

    def test_history_that_resolves_to_the_config_directory_or_above_is_refused(self):
        def never(command, **kwargs):
            raise AssertionError("must not run")

        for target in (self.config, self.root, Path("/")):
            (self.config / "projects").unlink()
            (self.config / "projects").symlink_to(target)
            with self.assertRaisesRegex(SystemExit, "refusing to hide"):
                claude.usage_text(self.env, never, lambda name, path=None: "/usr/bin/bwrap")

    @unittest.skipUnless(Path("/usr/bin/bwrap").exists(), "needs Bubblewrap")
    def test_real_bubblewrap_hides_history_and_keeps_a_renewal_or_fails_clearly(self):
        try:
            text = claude.usage_text(self.env)
        except SystemExit as stopped:
            # A host that restricts user namespaces (Ubuntu's default) must stop here, never run unisolated.
            self.assertRegex(str(stopped), r"Bubblewrap could not start \(AppArmor may block it\); see .*README")
            self.assertEqual((self.config / ".credentials.json").read_text(), "original")
            return
        self.assertEqual(text.strip(), "history entries: 0")
        self.assertEqual((self.config / ".credentials.json").read_text(), "renewed")
        self.assertEqual([p.name for p in (self.root / "history").iterdir()], ["session.jsonl"])


KIMI_JSON = {"usages": {"limit_5h": {"used_ratio": 0.25, "reset_time": "2026-12-03T03:30:00Z"}, "limit_7d": {"used_ratio": 0.5, "reset_time": "2026-12-06T01:00:00Z"}}}


class KimiTests(unittest.TestCase):
    def test_meters_from_api_answer(self):
        out = kimi.meters(KIMI_JSON, NOW)["meters"]
        self.assertEqual([(m["id"], m["value"]) for m in out], [("5h", 25.0), ("7d", 50.0)])
        self.assertEqual([m.get("primary") for m in out], [None, True])
        self.assertEqual(out[1]["projected"], 87.5)  # 3 of 7 days remain: 50% * 7 / 4

    def test_only_the_limits_present_are_shown(self):
        out = kimi.meters({"usages": {"limit_5h": {"used_ratio": 0.1}}}, NOW)["meters"]
        self.assertEqual([m["id"] for m in out], ["5h"])
        self.assertTrue(out[0]["primary"], "with no weekly limit the first one is primary")
        self.assertNotIn("resetsAt", out[0])

    def test_an_answer_without_limits_is_an_error(self):
        with self.assertRaises(SystemExit):
            kimi.meters({"usages": {}}, NOW)

    def test_the_key_is_never_part_of_the_output_or_the_source_defaults(self):
        source = (HERE / "kimi-usage-meters.py").read_text()
        self.assertIn("print-api-key", source)
        self.assertNotIn("Bearer sk-", source)


if __name__ == "__main__":
    unittest.main()
