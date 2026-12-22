# Session trim recipe

Pi keeps every message, command output and image of a session in one file. Compaction
shortens what the model sees, but deletes nothing from that file, so an agent that runs
for weeks can end up with hundreds of megabytes. `trim-session.mjs` cuts the file down to
what the agent needs to continue. In one case 273 MB became 3 MB.

The agent's model sees the same conversation as before. This saves disk space and
loading time, not tokens.

## What is kept

- the session header with the same ID
- the latest compaction summary, the messages kept with it, and everything after
- small older records: model and thinking changes, system messages (Pi uses them to
  restore the agent's tools), and extension records such as a team registration

Everything else goes into a compressed archive as text. Images there are replaced by
`[image removed: <path>]`. If that file is gone or no longer holds the same image, the
script saves the image beside the archive, in `<name>.images/`. Keep the other image
files if they matter.

The live session loses its older history: `/tree` can't go back past the trim, and Pi's
cost totals and any count of compactions start over. A usage report that reads session
files must read the archives too, or it will miss everything from before the trim.

## Use it

Needs Node 22 or later, and Pi on `PATH` (or pass `--pi-dir`).

1. Try it without changing anything. This works while the agent is running:

   ```bash
   node trim-session.mjs <session.jsonl> --out ~/session-trim-test
   ```

2. When the agent is idle with no subagents, close Pi. `/reload` is not enough: Pi could
   write to the file during the swap. Closing Pi also stops background jobs and servers
   it started, so check first what must keep running and what to start again.
3. Trim and swap. Use a new output directory on the same disk as the session:

   ```bash
   node trim-session.mjs <session.jsonl> --out ~/.pi/agent/session-archives/<date>-<agent> --replace
   ```

4. Reopen the agent as usual, or with `pi --session <session.jsonl>`. Check that it
   carries on normally.
5. Once you are satisfied, delete `<name>.original.jsonl` from the output directory. The
   disk space is freed only then.

To undo, close Pi and move `<name>.original.jsonl` back over the session file. Anything
said since the trim is lost.

## Checks

The script reads both files the way Pi does and compares the model context, system
messages and extension records. It stops, leaving the original in place, if anything
differs, if the session changed meanwhile, or if it was never compacted. With `--replace`
it also stops if Pi is running in the session's directory (Linux only).

The output holds the conversation, so treat it as you would the session file. It is
readable only by you.

Test: `node --test recipes/session-trim/trim-session.test.mjs` from the repository root.
