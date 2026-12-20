# Usage meters

Show how much of a subscription's usage limit is used (5-hour and weekly, with the
pace it is heading for) as a chip in the Team Console header. Two small, standalone,
stdlib-only scripts; use the one for the subscription you have.

| Script | Reads | Needs |
| --- | --- | --- |
| `claude-usage-meters.py` | the text of Claude Code's `/usage` screen (`claude -p /usage`) | the `claude` CLI, logged in with your subscription, and Linux with [Bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`) |
| `kimi-usage-meters.py` | Kimi's coding usage endpoint, with the key fetched from Pi at run time (`pi auth print-api-key --provider kimi-coding`) | Pi logged in to the `kimi-coding` provider |

Both print the Console's [server stats JSON](../../packages/pi-team-console/docs/configuration.md#server-stats-optional) and
accept `--input FILE` to parse a saved answer instead of calling out. The weekly limit is
marked `primary`, so it is the one the pinned chip shows.

Add them to `serverStats` in the hub's `config.json` (use absolute paths), then reload it
with `systemctl --user reload pi-team-console` or `kill -HUP`:

```json
"serverStats": {
  "sources": [
    { "id": "claude", "label": "Claude", "pin": true, "everySeconds": 600, "timeoutSeconds": 60,
      "command": ["/abs/path/to/recipes/usage-meters/claude-usage-meters.py"] },
    { "id": "kimi", "label": "Kimi", "pin": true, "everySeconds": 600, "timeoutSeconds": 60,
      "command": ["/abs/path/to/recipes/usage-meters/kimi-usage-meters.py"] }
  ]
}
```

- **Large Claude history:** `claude -p /usage` can scan its whole session history (`projects/` in
  the config directory) before it answers, so on a busy account the check can take most of a minute.
  The Claude script runs it under Bubblewrap with an empty, private tmpfs over just that directory.
  Everything else, including the real config directory, stays as it is and writable, so if Claude
  renews the login during the check, the renewal is kept. The script never reads, copies or links
  the login file. If `bwrap` is missing or cannot start, the script fails with a message instead of
  running unisolated. That makes the Claude script Linux only; on macOS, adapt `usage_text` first.
- **Ubuntu and AppArmor:** Ubuntu 23.10 and later restrict unprivileged user namespaces, so `bwrap`
  can fail with `setting up uid map: Permission denied`. Allow it with a narrow, enforcing AppArmor
  profile: for example Ubuntu's `bwrap-userns-restrict` from the `apparmor-profiles` package, which
  lets Bubblewrap create the namespace and denies capabilities to what runs inside. An administrator
  should review it and load it with `apparmor_parser`. Don't disable AppArmor, set
  `kernel.apparmor_restrict_unprivileged_userns=0`, or add an unconfined `userns` profile for `bwrap`.
- **Fragile by nature:** neither source is a documented public API. If a provider changes
  its wording or JSON, the script fails and the chip keeps its last numbers, dimmed and
  marked stale; fix the parsing in the script.
- **Other providers:** anything that can print the same JSON works; copy one of these.
- **Safety:** nothing here stores or prints a key. The Claude script removes `ANTHROPIC_*`
  variables so a stray API key is never used instead of your subscription login.
- **Test:** `python3 -m unittest recipes/usage-meters/test_usage_meters.py`
