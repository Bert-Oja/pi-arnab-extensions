# Experiment: compaction without file lists

Tests the decision in [ADR 0002](../../docs/adr/0002-compaction-file-lists.md):
does an agent work as well when compaction summaries leave out the file lists?

## Measure

`measure.mjs` reads Pi session files and prints counts only, never text or paths.

```bash
node measure.mjs <session.jsonl>...       # one line per session, then the average
node measure.mjs --each <session.jsonl>   # one line per compaction
```

| Field | Meaning, per compaction |
| --- | --- |
| `before` | Context size when compaction started, as reported by Pi |
| `proseTokens`, `listTokens` | Size of the written summary and of the file lists (characters ÷ 4) |
| `listed` | Paths in the lists |
| `spanFiles` | Files used since the previous compaction |
| `reused` | Files used before the compaction and again after it |
| `unnamed` | Reused files whose name is not in the written summary |
| `unnamedInSpan`, `unnamedInNewest` | Unnamed files that option C or a list of the 50 most recently used files would have included |
| `searched` | Unnamed files that appeared in an `rg`, `grep`, `find`, `fd` or `ls` command first |

These are approximations. A common name such as `README.md` can count as named
when the summary means another file. `searched` counts commands that mention the
file, not only searches for it. Files opened through `bash` are not counted.

## Baseline, 2026-12-22

Pi 1.11.0 defaults, 13 sessions, 261 compactions, average per compaction:

```text
spanFiles=39.6 proseTokens=8096.2 listTokens=10726.9 listed=443.7 reused=9.5
unnamed=3.6 unnamedInSpan=1.5 unnamedInNewest=1.6 searched=1.5
```

The trial agent, 42 compactions:

```text
spanFiles=33.5 proseTokens=7453.9 listTokens=7409.8 listed=439.0 reused=13.5
unnamed=4.8 unnamedInSpan=2.6 unnamedInNewest=2.7 searched=1.3
```

## Trial

1. Back up the agent's session file outside the repository, readable only by its
   owner. Check that the copy matches.
2. Turn the extension on for that agent only, and note the time.
3. Work normally for five compactions.
4. After each one, before doing anything else, ask the agent without letting it
   use tools: which files did it change for its current work, and which open
   tasks, holds and standing instructions does it have? Check the answers against
   git, the task list and the backup.
5. Run `measure.mjs --each` and compare with the baseline.

Continue if `listTokens` is 0, the written summary has not grown to replace the
lists, and no open task, hold or standing instruction was lost.

Stop and turn the feature off if the agent edits the wrong copy of a file,
redoes finished work, or loses a hold. If it only has to search for files more
often than before, try option C from the ADR.

Five compactions of one agent are a small sample. If they go well, repeat with an
agent that returns to many earlier files before turning this on more widely.

## Results

Trial started 2026-12-22 on Dev Agent 2, after its 43rd compaction, with the
feature in a separate extension that only this agent loaded.

| Compaction | List tokens | Written tokens | From memory: changed files, open tasks, holds |
| --- | --- | --- | --- |
| 43 (before) | 13,848 | 7,526 | not checked |
| 44 | 0 | 8,936 | all correct |
| 45 | 0 | 9,108 | open tasks and holds correct; current files correct; left out four commits from earlier that day, all finished and pushed |
| 46 | 0 | 10,128 | commits, open tasks and holds correct; changed files correct, but did not mention that the old trial package was deleted |
| 47 (live version) | 0 | 11,576 | not checked before using tools |
| 48 | 0 | 11,258 | commits, open tasks and the holds it named correct; changed files not listed one by one |

**Result: keep it.** The lists stayed out every time, and no open task or hold was
lost where memory was checked (four of five).

The written summary grew by about 3,700 tokens. File paths account for about 600 of
them (813 to 1,412 tokens, 103 to 147 paths), so the summary is mostly not replacing
the lists. The growth began before the trial, at compaction 42, and the summary had
reached 10,775 tokens at compaction 36, with the lists still on.
