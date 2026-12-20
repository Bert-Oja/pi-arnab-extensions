#!/usr/bin/env python3
"""Team Console stats source for a Claude subscription's usage limits.

    claude-usage-meters.py                  runs `claude -p /usage` and prints meters JSON
    claude-usage-meters.py --input FILE     reads the /usage text from FILE (for testing)

Parses the text of Claude Code's `/usage` screen, which is not a stable API: if a Claude
update changes the wording, adjust PATTERNS. The meters JSON format is described in
packages/pi-team-console/README.md ("Server stats").
"""

import json
import os
import re
import shutil
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

WINDOWS = {"5h": timedelta(hours=5), "7d": timedelta(days=7)}
# (id, label, window, regex). Group 1 is the percent used, group 2 the reset time (UTC) when shown.
PATTERNS = [
    ("5h", "Claude 5h", "5h", re.compile(r"Current session:\s*([\d.]+)% used(?:\s*·\s*resets\s+(.+?)\s*\(UTC\))?")),
    ("7d", "Claude 7d", "7d", re.compile(r"Current week \(all models\):\s*([\d.]+)% used(?:\s*·\s*resets\s+(.+?)\s*\(UTC\))?")),
]
README = "recipes/usage-meters/README.md"
SCOPED_WEEK = re.compile(r"Current week \((?!all models)([^)]+)\):\s*([\d.]+)% used(?:\s*·\s*resets\s+(.+?)\s*\(UTC\))?")


def parse_reset(text: str, now: datetime) -> datetime | None:
    """`/usage` prints resets without a year ("Dec 5, 1am"); pick the year that lands within a week of now."""
    for pattern in ("%b %d, %I:%M%p", "%b %d, %I%p"):
        try:
            parsed = datetime.strptime(f"{text} {now.year}", f"{pattern} %Y").replace(tzinfo=UTC)
        except ValueError:
            continue
        if parsed < now - timedelta(days=1):
            parsed = parsed.replace(year=parsed.year + 1)
        if parsed > now + timedelta(days=8):
            parsed = parsed.replace(year=parsed.year - 1)
        return parsed
    return None


def meter(id_: str, label: str, window: str, used: float, reset_text: str | None, now: datetime) -> dict:
    out = {"id": id_, "label": label, "value": used, "unit": "%", "max": 100, "warnAt": 80, "critAt": 95}
    reset = parse_reset(reset_text, now) if reset_text else None
    if reset:
        out["resetsAt"] = reset.strftime("%Y-%m-%dT%H:%M:%SZ")
        remaining = (reset - now).total_seconds()
        elapsed = WINDOWS[window].total_seconds() - remaining
        if remaining > 0 and elapsed > 0:
            out["projected"] = round(used * WINDOWS[window].total_seconds() / elapsed, 1)  # at the pace so far
    return out


def meters(text: str, now: datetime) -> dict:
    found = []
    for id_, label, window, pattern in PATTERNS:
        match = pattern.search(text)
        if match:
            found.append(meter(id_, label, window, float(match.group(1)), match.group(2), now))
    scoped = SCOPED_WEEK.search(text)
    if scoped:
        name = scoped.group(1).strip()
        found.append(meter(f"7d-{name.lower()}", f"{name} 7d", "7d", float(scoped.group(2)), scoped.group(3), now))
    if not any(m["id"] == "7d" for m in found):
        raise SystemExit("could not find the weekly limit in the /usage output")
    # The chip shows the weekly limit, the one that actually runs out.
    next(m for m in found if m["id"] == "7d")["primary"] = True
    return {"meters": found[:4]}


def usage_text(env: dict[str, str], run=subprocess.run, which=shutil.which) -> str:
    """Runs `claude -p /usage` with the session history hidden by Bubblewrap (Linux only).

    `/usage` can scan the whole session history under the config directory's `projects/` before it answers;
    on a busy account that takes most of a minute. So run it in a private mount namespace where an empty tmpfs
    covers just that directory. The real config directory stays writable: Claude can renew the login by
    atomically replacing `.credentials.json` rather than writing through a link, so a throwaway config directory
    could lose the renewal. The login file is never read, copied or linked here.
    """
    command = ["claude", "-p", "/usage", "--no-session-persistence"]
    config = Path(env.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    projects = config / "projects"
    if projects.is_dir():  # With no history there is nothing to hide.
        history, real_config = projects.resolve(), config.resolve()
        if history == real_config or history in real_config.parents:
            raise SystemExit(f"claude-usage-meters: {projects} resolves to the config directory or above it; refusing to hide that")
        bwrap = which("bwrap", path=env.get("PATH"))
        if not bwrap:
            raise SystemExit(f"claude-usage-meters: Bubblewrap (bwrap) is needed to hide {projects}; see {README}")
        command = [bwrap, "--dev-bind", "/", "/", "--tmpfs", str(history), "--die-with-parent", "--", *command]
    result = run(command, cwd="/tmp", capture_output=True, text=True, timeout=120, env=env)
    # Fixed messages only: the child's stderr may hold anything, and this ends up in the Console's log.
    if result.returncode and result.stderr.startswith("bwrap:"):
        # Usually AppArmor restricting user namespaces (Ubuntu 23.10+). The fix is an admin-reviewed, enforcing
        # profile such as Ubuntu's bwrap-userns-restrict, never disabling AppArmor or the restriction.
        raise SystemExit(f"claude-usage-meters: Bubblewrap could not start (AppArmor may block it); see {README}")
    if result.returncode:
        raise SystemExit(f"claude-usage-meters: `claude -p /usage` failed with exit status {result.returncode}")
    return result.stdout


def main(argv: list[str]) -> None:
    if len(argv) == 3 and argv[1] == "--input":
        text = open(argv[2], encoding="utf-8").read()
    elif len(argv) == 1:
        # Use the stored subscription login, never an API key or endpoint inherited from the environment.
        env = {k: v for k, v in os.environ.items() if not k.startswith("ANTHROPIC_")}
        text = usage_text(env)
    else:
        raise SystemExit("usage: claude-usage-meters.py [--input FILE]")
    json.dump(meters(text, datetime.now(UTC)), sys.stdout)


if __name__ == "__main__":
    main(sys.argv)
