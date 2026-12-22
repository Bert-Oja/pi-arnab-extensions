# ADR 0002: Leave file lists out of compaction summaries

**Status:** Accepted, 2026-12-22, after a five-compaction trial on one agent. Part
of Agentic Team. Checked against Pi 1.11.0.

## Context

When a session's context is nearly full, Pi replaces the older conversation with
a summary. It then adds two lists to that summary: every path the agent has
passed to `read`, and every path it has passed to `edit` or `write`.

```mermaid
flowchart TD
    A["Context is nearly full"] --> B{"Pi splits it"}
    B --> P["Previous summary, with its file lists<br/>+ older conversation"]
    B --> R["Recent conversation<br/>last ~20k tokens"]
    P --> M["A model writes<br/>an updated summary"]
    P --> F["Pi's code collects paths:<br/>all paths from last time<br/>+ any new ones"]
    M --> S["Written summary"]
    F --> L["File lists<br/>only ever grow"]
    R --> K["Recent conversation, as is"]
    S --> N["New context"]
    L --> N
    K --> N
    N -->|"context fills up again"| A
    style L fill:#f8d7da,stroke:#c0392b,color:#000
```

The model sees the lists as plain paths at the end of the summary:

```text
<summary>
## Goal
...

<read-files>
src/server.ts
/tmp/screenshot-3.png
</read-files>

<modified-files>
src/routes.ts
/work/project/src/routes.ts
</modified-files>
</summary>
```

Exact duplicates are merged, but a relative and a full path to the same file are
two entries. There are no dates or counts. A path stays after its task is done
and after the file is deleted. The previous lists are also sent to the model
that writes the next summary. If compaction falls in the middle of a turn, the
old lists can end up in the new summary a second time.

This suits a session with a few compactions. Our agents stay in one session for
weeks. We measured 13 of them; 11 had compacted, 261 times in total:

| Average per compaction | |
| --- | --- |
| Written summary | ~8,100 tokens |
| File lists | ~10,700 tokens |
| Paths listed | 444 |
| Earlier files the agent used again before the next compaction | 9.5 |
| ... of which the written summary did not name | 3.6 |

The lists were up to about 54,000 tokens in the latest summaries, and they are
part of every model call until the next compaction. Tokens are estimated as
characters ÷ 4. "Named" means the file name appears in the summary; usually the
full path does not.

## Why Pi adds the lists

**Neither Arnab nor Dev Agent 2 could find a reason for carrying every old path
forward forever.** As of 2026-12-22 we had checked Pi's compaction docs, the
commits that added the lists, and the related issues and pull requests. There may
be a reason that was not written down.

The [commit that added them](https://github.com/earendil-works/pi/commit/09d6131be)
gives no reason. Its likely origin is
[PR 314](https://github.com/earendil-works/pi/pull/314), whose author said it was
inspired by Factory's Droid. Two weeks earlier, Factory had published
[an evaluation of context compression](https://factory.com/news/evaluating-compression)
in which knowing which files were read or modified was the weakest result for all
three methods tested (2.19 to 2.45 out of 5). It concluded that this "needs
specialized handling beyond general summarization".

So the lists address a real weakness: **a written summary can forget which files
the agent changed.** That is the main risk of removing them.

The growth is a known problem.
[Issue 11297](https://github.com/earendil-works/pi/issues/11297) reports about
50,000 tokens of paths after 95 compactions. It is open, with no maintainer
decision as of this date. If Pi changes this, that issue is the likely place to
see it. The reporter of an
[earlier issue](https://github.com/earendil-works/pi/issues/9945) closed it,
calling the full lists intended and choosing to rotate long sessions instead.
Neither thread shows that old paths help an agent.

## Options

### A. Keep the 50 most recently used files

```mermaid
flowchart TD
    A["Session file: every read, edit<br/>and write, with its time"] --> B["Merge repeats, keep the<br/>last time used"]
    B --> C["Drop files that<br/>no longer exist"]
    C --> D["Modified files first, then read-only,<br/>newest first in each"]
    D --> E["Keep the first 50"]
    E --> F["Add to the summary with dates<br/>~1-2k tokens"]
```

Keeps an exact record of recent work at a bounded cost. It has the most logic. Of
the 3.6 files per compaction that the summary did not name, the 50 most recently
used files would have included 1.6. (Measured by last use only, without putting
modified files first.)

### B. Leave the lists out (chosen)

```mermaid
flowchart TD
    A["Previous summary<br/>file lists removed"] --> M["A model writes<br/>an updated summary"]
    B["Older conversation, including<br/>its read, edit and write calls"] --> M
    M --> S["Written summary<br/>names the files that matter"]
    S --> N["New context"]
    R["Recent conversation<br/>~20k tokens"] --> N
```

The simplest option, and it removes the whole cost. The model that writes the
summary still sees the paths in the calls it is summarizing, and Pi's prompt
already asks it to keep exact file paths. Nothing guarantees that it does.

### C. List only files used since the last compaction

Pi's code still builds the lists, but does not carry the old ones forward. This
came up in issue 11297. It averages about 40 paths and would have included 1.5 of
the same 3.6 files, so it does about as well as A with much less logic. It keeps
an exact record of the latest work, but not of earlier work.

## Decision

Use **B**, as a separate folder in the
[Agentic Team extension](../../packages/agentic-team/README.md#file-lists-in-summaries),
`src/drop-file-lists/`, because every long-running agent has this problem. Nothing
else depends on the folder, so it is easy to remove. It started as a separate
trial extension. If agents lose track of files, move to **C** first, then **A**.

The code handles Pi's `session_before_compact` event. It:

1. empties the collected paths in `event.preparation.fileOps`; and
2. removes the list blocks from `event.preparation.previousSummary`, leaving the
   written text unchanged, including any mention of the tag names.

Pi then writes the summary as usual, with the same model and prompt.

It acts only for a registered team agent, which it checks at each compaction.
These are the sessions that run for weeks.
Everyone else, including someone who installs our extensions but does not
register a team agent, keeps Pi's default.

Pi documents the event but not that handlers may change `preparation`. It works
because Pi passes the same object on to its summarizer. The tests run
Pi's own compaction, manual and automatic, between turns and in the middle of one,
with a stand-in for the model. They can be run against a new Pi version before
updating. If an update does break this, Pi's lists come back; no conversation is
lost.

### If Pi fixes this

Pi's fix should win. We do not check version numbers, because we cannot know which
version will have it. Instead the code tests what the running Pi does:

```mermaid
flowchart TD
    A["Compaction starts"] --> T{"Registered<br/>team agent?"}
    T -->|no| D["Pi's own behaviour"]
    T -->|yes| Q{"Does Pi still carry<br/>every old path forward?<br/>checked once per load"}
    Q -->|yes| B["Leave the lists out"]
    Q -->|"no, or the check fails"| W["Pi's own behaviour<br/>+ one warning"]
    W --> R["We review this ADR and<br/>remove the folder"]
```

The check compacts a made-up session whose last summary lists 2,000 old paths,
in memory and with a stand-in for the model. If any path is missing afterwards,
Pi has changed: a cap, an age limit, dropping files that no longer exist, or no
lists at all. It uses Pi's default settings, so it does not notice a fix that a
user has to turn on. A new Pi version is loaded only when an agent restarts, and
the check then runs again.

When it warns, compare Pi's new behaviour with options A to C. If it is good
enough, remove the folder and mark this ADR superseded.

## Consequences

- The summary for an agent with large lists shrinks to its written part. The
  agent goes longer between compactions.
- An agent may need to search for a file it used before. It should check
  `git status` or `git diff` for its changes, not rely on memory.
- Nothing is deleted. Earlier lists and every tool call remain in the session
  file.
- Removing the folder brings Pi's lists back, starting from that point.
  Paths from before then are not added back.
- Pi also adds file lists when it summarizes a branch after `/tree`. This decision
  does not change those.
- Written summaries still grow for some agents. That is a separate problem
  ([issue 12242](https://github.com/earendil-works/pi/issues/12242)).

## Trial

Follow the [experiment](../../experiments/compaction-file-lists/README.md): one
agent, five compactions, with a backup of its session file first.

**Result:** the lists stayed out of all five summaries, saving about 13,800 tokens
each time. No open task or hold was lost in the four compactions where memory was
checked. The written summary grew from 7,526 to 11,258 tokens; about 600 of those
3,700 tokens are file paths, so it is mostly not replacing the lists.

The trial covered one agent on one day. Agents that return to many older files are
still to be checked after their next compactions.
