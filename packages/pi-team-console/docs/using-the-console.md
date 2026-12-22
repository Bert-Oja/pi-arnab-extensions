# Use Team Console

[Team Console](../README.md) · [Configuration](configuration.md) · [Deployment](deployment.md)

Start with the [quick start](../README.md#setup) if the hub and bridge are not
running yet. What you can see or do depends on [your account’s access](configuration.md#access-who-may-see-and-talk-to-which-agent).

<img src="phone-chat.webp" alt="The chat on a phone" width="320"> <img src="phone-board.webp" alt="The board on a phone" width="320">

## On this page

- [Find agents and read their status](#what-you-see)
- [Edit the sidebar layout](#edit-the-sidebar-layout)
- [Browse all tasks](#browse-all-tasks)
- [Send a message](#sending-a-chat-message)
- [Use slash commands](#slash-commands-in-the-web-chat)
- [Reload agents when idle](#reload-agents-when-idle)
- [Choose a model and thinking level](#choose-a-model-and-thinking-level)
- [Start or close a session](#start-and-close-unregistered-sessions)
- [Use the terminal](#use-the-pi-terminal)
- [Install as an app and get notifications](#install-as-an-app-and-notifications)
- [Agent tools](#agent-tools)

## What you see

### Find agents

- **Sidebar**: pinned agents first. If the hub has
  [a team layout](configuration.md#optional-group-agents-in-the-sidebar), the
  remaining team agents can appear in collapsible groups. A group header counts
  open reviews (⚑) and highlights (★) for you from its non-lead members, not
  unread conversations. When there are any, the header gets an orange tint for
  a review or a yellow one for a highlight only, with a thin line under it, and
  the badges stay while the group is open. The lead's own card shows the lead's
  marks, so they never tint the header. Expand the group to see the badges and
  unread dots on the individual rows. Click a group title to show or hide its other members;
  the lead's card stays visible and opens
  their conversation without expanding the group. A pinned lead keeps their
  full card under **Pinned** and gets a **Lead:** shortcut in the group when
  other members match the filters. A muted lead stays under **Muted**. Filters apply
  to the lead just as they do to other rows. Group expansion is remembered in
  this browser. Without a layout, agents appear in a flat alphabetical list
  by alias. Registered agents use their
  registry name and team tags. Unregistered sessions you can access appear
  under **Other sessions** (the default label is the workspace name).
  The grey line under the name also shows the agent's current model without its
  provider (`· sonnet-5-5`; the full id is the tooltip); offline agents show none,
  and the search box matches the model too.
  Team chips filter by the registry's team tags. `⚑ Needs you` shows agents
  with open flags; `● Unread` shows agents with unread replies. Aliases are
  UI-only and the original name is always shown too.
- **Mute**: the 🔕 button on a sidebar row (or beside the agent's name in the
  chat header) silences that agent's unread dots for you only. The agent moves
  to a collapsed "Muted" section at the bottom of the sidebar (it opens by
  itself when you search, use `⚑ Needs you`, or have a muted agent selected).
  Muting does not hide open reviews or highlights: their chips, `⚑ Needs you`
  and the tab-title count keep working, and the section header shows the
  open-review count. Talking to a muted agent does not unmute it. It is stored
  per person on the hub.

### Edit the sidebar layout

If you have [layout edit permission](configuration.md#edit-the-shared-layout-in-the-browser),
open **Agents → ⋯ Agent actions → Edit layout…**. Use the editor to make a draft
of the shared sidebar. On desktop, drag groups to reorder them or drag an agent
to a different group. The move menus and group ordering buttons work on phones
and with a keyboard.

To set a lead, use the agent's **Set as lead** control in its group. The previous
lead stays in the group as an ordinary member. Use **Remove lead** to leave the
slot empty. Explicit placement overrides team-tag grouping; clearing that
placement lets the existing tag rules choose the group again.

**Save** publishes the layout for everyone; **Cancel** discards the draft.
Team tags, access rules, pins, and mutes are not changed by the editor.

### Read agent status

- **State dot**: grey is offline; green is idle and spending no tokens; amber
  pulsing is the agent's own turn running (with or without subagents); a hollow
  amber ring is an idle agent waiting on running subagents, whose tokens are
  still being spent. Background jobs and watchers are plain processes and do
  not change the dot. The colours are CSS variables at the top of [`styles.css`](../web/styles.css).
- **Compaction**: while Pi compacts the conversation, started by `/compact`,
  by the context filling up, or in the terminal, the agent shows as working with
  "compacting context…" and the chat gets a note when it starts and when it ends
  or fails. Compaction spends tokens, so it is not shown as idle. The start note
  says why: the context nearly full, overflowed, reached your `pi-compact-at`
  limit, or was requested manually.
- **Compaction limit** (optional [`pi-compact-at`](../../pi-compact-at)): when that
  extension is loaded in an agent, the context popover shows "Compacts at 250,000
  tokens (70,000 to go)", marked "default" when it comes from the default in
  `pi-compact-at.json`, and the context bar carries a dimmed tick at the limit, with the stretch beyond it hatched.
  `/compact-at 250k`, `off`, `default` and `global 250k` work from the chat box
  and answer in the extension's own words, as in the terminal. The display
  follows a hand edit of the file within a moment, even for an idle agent. The
  console only talks to the extension over `pi.events`, so agents without it
  show nothing and `/compact-at` is not offered for them.
- **Status bar**: idle/busy and current tool, running jobs, watchers and
  subagents, model and thinking level, context usage. Tapping the jobs,
  watchers or subagents pill opens a list of what is running (name, how long,
  and for subagents their type, effective model, and tokens used so far, cache reads excluded);
  tapping the context pill shows the exact numbers (tokens used of the window,
  tokens left, model; "unknown" right after a compaction, until the next
  response; it is Pi's estimate, so it can differ a little from the provider's
  count); hovering a pill or a sidebar chip shows the same as a tooltip. The "waiting"
  state names the subagents. Lists keep at most 10 items per kind and show
  "…and N more" beyond that. Watcher commands are never sent, only name, mode
  and interval. Jobs and watchers are named by the `pi-background-jobs` and
  `pi-watch` status APIs; subagents by the `subagents:*` events.
- **Waiting for input** appears in the status bar and agent list when a live Pi
  session reports a blocking extension UI prompt, with the current tool name
  when known. It is separate
  from waiting on subagents and clears when the prompt closes or the agent goes
  offline. Web chat does not mirror prompt text or actions. Respond in Pi,
  locally or through the [Terminal tab](#use-the-pi-terminal) on an eligible
  session. Screens that do not emit Pi's `ui_prompt_start` / `ui_prompt_end`
  events are not detected.
- **Subagent models**: the top status bar and inline `Agent` and
  `SubagentWorkflow` chips show reported models, not requested launch settings.
  The labels appear once the subagent has reported work. Hover or open a chip
  for the full reported names. If some running subagents have not reported a
  model, the status bar shows `…` after the models it knows. Inline labels stay
  in chat history after the subagent finishes.
- **Tasks**: a ☑️ pill ("N open tasks") and a sidebar chip count the agent's
  open tasks (pending or in progress). Tap the pill for up to 20 tasks, with work
  in progress first. Select a row for read-only details: the description,
  creator (if different from the selected agent), creation and update times,
  and unfinished prerequisites. A prerequisite shows its assignee only when
  different from the selected agent. Cross-agent names, titles, and statuses
  appear only if you can view the associated agent. Imported creator attribution
  is marked **inferred**. Select the row again to collapse it. Older bridges and
  legacy providers can still show basic rows.
  [Worklist](../../pi-worklist/README.md), the suite default, counts all open
  tasks assigned to this agent, even beyond the 20 shown. The panel breaks them
  down into **in progress**, **pending** and **blocked**. A task waiting on a
  prerequisite counts only as blocked, even if work has started. The counts
  update when a teammate makes a change.
  If [`@tintinweb/pi-tasks`](https://www.npmjs.com/package/@tintinweb/pi-tasks)
  is enabled, Worklist steps aside and the Console also shows recent completions
  struck through. The bridge reads the session file `pi-tasks`
  writes (`<cwd>/.pi/tasks/tasks-<session>.json`, or the one under
  `~/.pi/agent/tasks/sessions/`, or the `PI_TASKS` override) when a `Task*` tool
  ends, when a run starts or settles, and a second after a subagent ends. The
  project-wide (`tasks.json`) and in-memory scopes are not shown. Without either
  provider nothing appears.

### Read and navigate chat

- **History**: the chat opens on the newest 50 entries (including tool chips).
  It loads up to 100 older entries as you near the top, including automatically
  when the first page doesn't fill the chat pane. Images load near the viewport.
  "Jump to message" (board cards, quoted replies) on a
  message that is not loaded fetches a window of history around it (about 60
  messages either side), not the whole history; scrolling up or down from there
  keeps loading in that direction. While you are away from the newest message
  a **↓ Latest** button appears (counting new messages, `↓ 3 new`); it
  reloads the newest page, or scrolls down when you were only scrolled up.
  `Ctrl+End` does the same, and sending a message returns you to the newest.
  New messages are not inserted into a window in the middle (that would leave a
  hole), and the read cursor does not advance until the newest are shown.
- **Mermaid diagrams**: fenced `mermaid` blocks in agent replies render as
  diagrams when scrolled into view, fitted to the chat bubble. Pinch to zoom
  and drag to pan inside the chart, or use **−**, **+** and **Fit**. At Fit,
  a one-finger swipe still scrolls the chat. **View larger** opens any rendered
  diagram in its own view. It starts at **Fit** (shown as **1×** in the zoom bar)
  and has the same zoom and pan controls. **Back to chat** (or Escape) returns
  to the same spot without changing your draft.
  **Show source** reveals the code in the chat. Unsupported or invalid diagrams
  remain plain code. Earlier replies also work: the Console keeps the original
  Markdown, not the rendered image. A connected agent gets a short
  hint when its hub supports Mermaid, even if no browser tab is open.
- **Phones**: scrolling the chat down folds the header, status bar and tabs away
  and leaves a slim line with the agent's name, state and open reviews;
  scrolling up, reaching the top, or tapping the slim line brings them back.
  Only your own scrolling does this, not new messages or history loading. They
  also fold while the message box has focus (the on-screen keyboard leaves
  little room) and return when it loses focus. Send is a ➤ icon, and Stop (a ■
  icon) only appears while the agent is busy. On desktop Stop is greyed out
  while the agent is idle; typing `/stop` works either way.
- **Copy**: the 📋 button in a message's hover actions (tap the message on a
  touch screen) copies its markdown as written; a card's `[Review Needed]` or
  `[Highlight]` label is left out. Images have no copy button.
- **Chat**: assistant text and [tool-call chips](configuration.md#tool-call-details),
  as in Discord; no reasoning or tool output. Team messages, jobs and watches
  can also appear as [notification notes](configuration.md#notification-text).
  The agent sees messages from people as `[Name (id: user-id)]: …`.
- Long messages fold (> ~14 lines) unless they are flagged, highlighted,
  yours, or images.

### Reviews, highlights and bookmarks

- **Signals**, loudest first:
  - **Flag**: the agent calls `web_request_review`. Shows
    `⚑ N` and the title in the sidebar. Replying with the quote button prefixes
    `[Re: <title>]` and clears the flag (untick to keep it); **Reviewed** clears
    it without a reply.
  - **Highlight**: the agent calls `web_highlight`, shown as `★ N`.
  - **Unread** per user; **Bookmark** 🔖 is private to you. An agent you have
    bookmarked shows a `🔖 N` chip in the sidebar (your own open bookmarks only,
    never anyone else's); the bookmarks themselves are on that agent's board, Mine tab.
  - Text tags such as `[Review Needed]` written in an ordinary message are
    just text; only the [agent tools](#agent-tools) create flags and highlights.
- **Board** per agent (only items for you or for everyone): All (open items), Flags, Highlights, Mine and Cleared.
  Cleared items (a flag marked Reviewed, a removed highlight or bookmark) stay
  on the Cleared tab for 24 hours and are then deleted; open items never expire.

### Synthetic usage

At the bottom of the Board column, a widget shows the Synthetic plan and today's
token use. It stays hidden until there is quota or transcript data to show.

- **Plan**: the share of the weekly plan credit used, what is left, and when the
  next regeneration lands (hover the line for the exact time). The reading comes
  from Synthetic's `/v2/quotas` endpoint, relayed by a connected agent running
  `@aliou/pi-synthetic`; the hub never stores the API key. **↻** asks for fresh
  numbers, otherwise they are refreshed at most every five minutes.
- **Today**: requests, uncached input, cached input and output tokens per model,
  for the hub's local day. Totals are summed from the Synthetic assistant
  messages in Pi's session transcripts under `$PI_CODING_AGENT_DIR/sessions`
  (or `~/.pi/agent/sessions`). **Uncached** is input not served from cache
  (cache writes included); **Cached** is cache reads; **Out** is output tokens
  as Pi records them. Hover a model or number for the full id and exact count.

On a phone the widget sits at the bottom of the Board tab.

## Browse all tasks

The **Tasks** pages show every [Worklist](../../pi-worklist/README.md) task, open or closed, whichever agent owns it. They are separate from the agent you have selected. Switch to them with the view menu in the header, next to the Console's name: **Agents ▾** opens a menu of **Agents** and **Tasks**, and the label names the view you are on. The Tasks pages open where you left them: the view (List or Chart), the status you had chosen and the chart's period are remembered in this browser. The first time, you get the open tasks. Search text, the agent filter and the task you were reading are not remembered, so a return visit never starts on a narrowed list. An address you type or bookmark is taken as written, so `#/tasks` is still the whole list.

While you are on Tasks, an orange dot on the label (and on **Agents** in the menu) means an agent needs you, and a blue one means an agent you have not muted has unread messages, since the agent list is hidden there.

While you are on a Tasks page, the sidebar holds the Tasks navigation in place of the agent list, and the chat is hidden. **← Agents** returns to the agent you were reading. The sidebar has:

- **Views**: **List** (with the number of tasks you can see) and **Chart**. ↻ reloads the data.
- **Agent**: a menu that narrows both views to one agent.
- **Status** (All, Open, Blocked, Completed, Cancelled, each with a count) and **Search**. These apply to the list, so the chart view dims them.

On a phone the same navigation is the drawer behind the ☰ button. Choosing a view or a status closes the drawer.

### List

- Newest first, 50 at a time (**Load more** for older tasks). Each row has its state, number, subject and assignee. Cancelled tasks are struck through, and an open task waiting on another one reads as **Blocked**.
- **Find a task**: type a number (`1092`, `#1092` or `T#1092`) to see just that task, whatever else is filtered. Press Enter to open it. Anything else searches subjects and descriptions, ignoring case. Counts follow your search and agent choice.
- **Read a task**: selecting a row shows its description, result, times, assignee and creator beside the list. On a phone the task replaces the list, with **← Tasks** to return. **Blocked by** and **Blocks** list the prerequisites and the tasks that wait on this one. Each is a link, so you can follow a chain of dependencies. A prerequisite that is still open is marked blocked or pending; a completed one shows ✔. An agent named on a task (**Assigned to**, **Created by**, **Closed by**) is a link: it closes the Tasks page and selects that agent in the sidebar. An agent the team registry no longer lists is shown with a muted **(retired)** and no link, since the sidebar has no entry for it; the same marker follows its name in the list and under linked tasks. You get a link only for agents you may see.

### Chart

One chart of **open tasks by status** at the end of each day, stacked as **In progress**, **Pending** and **Blocked**, for the last 14, 21 or 90 days or for everything. Move across it, tap it, or use the arrow keys to read a day; the numbers above the chart show that day. **Show the numbers** lists every day as a table. The chart uses your browser's time zone for what counts as a day.

The records limit what it can say:

- Tasks imported from the old tracker have no history before the import, so days before it show their open tasks as **Status not recorded** (hatched) without a split, and a dashed line marks where recorded history starts.
- **Blocked** is worked out from each task's links as they are today. A link added or removed later is not replayed.
- A task that was reopened counts as open again from the reopening.

### Addresses and access

- The list is at `#/tasks`, one task at `#/tasks/1092` and the chart at `#/tasks/chart`. Search, status and agent stay in the address (and the chart's period as `days=90`), so you can bookmark or share a view, and the browser's Back button steps through the tasks you opened. Switching between List and Chart keeps your selection.
- **Read-only.** To change a task, ask its agent. The pages refresh when you open them, tap ↻, or return to the tab after a while.
- **Who sees what.** The same access rules as the rest of the Console apply, with the assignee deciding. You see a task if you may view its assignee. Other tasks are left out of the list, the counts, the search and the chart's totals, and a link to one shows only its number. Opening one directly says it does not exist or is not available to you. A task whose agent is no longer in the team registry shows only if no team rule of yours could have hidden it, or you hold an explicit rule for that agent. Descriptions and results are shown with the same best-effort secret scrubbing as tool details, and long text is shortened.
- **Requirements.** The hub reads the Worklist database directly and read-only, on its own host, so it must run as the account that runs the agents. It uses `PI_WORKLIST_DIR` or `~/.pi/agent/pi-worklist/worklist.db`, the same place Worklist writes. If there is no database, or one from an incompatible version, the pages say so and nothing else changes. Tasks kept by [`@tintinweb/pi-tasks`](https://www.npmjs.com/package/@tintinweb/pi-tasks) session files do not appear here.

## Sending a chat message

Send keeps your draft and quote in the open tab until the hub confirms that the
message was saved in chat. If the connection drops, the console checks for the
saved message on reconnect. It does not send the draft automatically. If the
hub did not find it, **Retry** reuses the same submission for up to 15 minutes,
so a lost acknowledgement does not create a second message. Use **Unlock draft**
to edit or start over; check the chat first if the original outcome is unclear.
Drafts do not survive a page reload or closing the tab.

Saved in chat does not mean Pi received or ran the message. A hub or bridge
failure between saving and forwarding can leave a saved message that Pi never
saw. Retry will not forward a message the hub already saved.

## Slash commands in the web chat

Handled by the bridge and never sent to the model: `/model [list [filter]|<name>]`,
`/thinking [level]`, `/reload` (queued while busy), `/compact [instructions]`
(refused while the agent is working, because Pi's compaction would interrupt the
turn), `/compact-at [250k|off|default|global 250k]` (only for agents with `pi-compact-at`), `/stop` (also cancels a running compaction), `/help`. An unknown
`/command` is rejected. The console trims leading whitespace before checking for
commands. Paths such as `/home/me/x` are ordinary text. Discord keeps its `!`
commands.

`/model list [filter]` refreshes the selected agent’s model catalog before
listing it. If the refresh fails or times out, the reply warns that the results
may be cached. `/model <name>` retries a missing model once after refreshing;
switching to a model already in the catalog does not refresh.

## Reload agents when idle

If your account has [team reload permission](configuration.md#team-reload-permission),
open **⋯ (Agent actions)** beside **+** and Search in the Agents sidebar and
choose **Reload agents when idle…**. On a phone, open the Agents drawer first.
Review the number of eligible agents and how many are busy, then select
**Queue reloads**. Opening the dialog does not start a reload.

The preview includes connected, active team registrations you can chat with
and whose bridges support the feature. It does not include unregistered
sessions, offline agents, or older bridges. Sidebar search and filters do not
change the scope. A batch can include up to 128 agents. The preview expires
after a minute, and new arrivals are not added to a confirmed batch.

The hub offers reloads one at a time. Each Pi bridge checks again at execution:
it waits through turns, compaction, open prompts, queued messages, subagent or
workflow work reported by supported integrations, and an unsent terminal draft.
This uses the normal Pi reload without sending a model message. Existing
background jobs and watches that support Pi reload can continue. The bridge
cannot detect all local activity: wait for interactive `!` shell commands and
untracked third-party extension work to finish before confirming.

Open the same menu to see how many agents are waiting, reloading, reloaded,
skipped, or unconfirmed. Waiting agents are listed by name with the reason the
hub or bridge reported, such as an open Pi prompt or an unsent terminal draft.
The draft itself is never sent. Older bridges may only report that they're busy.
**Cancel waiting reloads** leaves any reload already
offered alone. An agent that disconnects or loses eligibility while waiting is
skipped. Waiting requests expire after 15 minutes and are not persisted through
a hub restart. **Hide** keeps the batch running in the background, as does
reconnecting the browser. An unconfirmed reload was not acknowledged by the new bridge; the
hub does not retry it automatically. There is no force option.

## Choose a model and thinking level

Click the model chip on a connected agent you can chat with. The picker refreshes
that agent’s catalog, groups models by provider, and respects its Pi model scope.
If a refresh fails, the picker warns that the list may be stale. Choose a model
and, optionally, one of its supported thinking levels. **Apply** changes only the
current session. You can browse while the agent is busy, but must wait until it
is idle to apply. With no thinking override, a model switch uses Pi’s normal
selection behavior; if the model is unchanged, its current thinking level stays
in effect.

**Favorites** are personal presets, saved on the hub and shared across your
browsers. Save up to 24 model-and-thinking combinations, including the same model
at different levels. A favorite fills in the selection without applying it. If
its model or thinking level is unavailable for the agent, it can’t be applied.
View-only and offline agents don’t offer model switching. After upgrading the
hub, reload each agent’s bridge once to enable the picker for that agent.

An operator can [limit model switches per user](configuration.md#limit-model-switches-per-user).

## Start and close unregistered sessions

When ephemerals are enabled, users with ephemeral `chat` access can start and
close sessions. `view` does not grant either control. Give ephemeral `chat` only
to trusted users: Pi runs as the hub's OS account, and the usual ephemeral ACL
applies to the new session, not just to the person who started it.

Choose **+ (New session)** beside the sidebar search, then **Scratch → Start**
to create an empty, owner-only directory at
`~/pi-scratch/<session-id>/` on the hub host. It shows up as `Scratch · a1b2c3d`
using a short prefix that grows if needed to distinguish it from another Scratch
session. The workspace and history still use the full session ID. It is a working
directory, **not a sandbox**. Neither closing the session nor console history
cleanup deletes its files. No extra config is required.

**Close session** requests Pi's graceful shutdown; it is not the **Stop** button
that interrupts a turn. It works only on connected, idle, unregistered sessions
with an updated bridge and no active jobs, watches, subagents, or UI prompt.
There is no forced kill. Closing preserves the chat under normal ephemeral
retention. A currently registered session must be closed outside these controls.

See [session launch settings](configuration.md#session-launch-settings) for custom
profiles and [launch requirements and troubleshooting](deployment.md#launch-requirements-and-troubleshooting)
if a session cannot start or connect.

## Use the Pi terminal

Open **Terminal** on a connected Pi TUI session to see plain-text snapshots of
its current screen. Scratch sessions still work. Other registered or unregistered
sessions must run in tmux on the hub's Linux host under the same OS user as the
hub. Pi can run directly in the pane or as a shell job that owns the foreground
process group. For scripted launches, `exec pi` avoids leaving a wrapper as the
foreground group leader. Synchronized panes and copy mode are not supported.
The hub trusts local processes on its private bridge socket and the tmux server's
configuration, including hooks. For an older bridge, run `/reload` when Pi is
idle or restart Pi normally.

Anyone with `chat` access to an eligible session can see its **unredacted**
current screen and take keyboard control, including operating menus and approving
prompts. No extra permission is needed; the start/close allowlist only applies to
starting and closing sessions. `view` grants no terminal access. Give `chat` only
to users you trust with the terminal, not just the chat transcript.

Select **Take keyboard** to send input; only one browser tab controls the pane at
a time. On desktop, focus the screen before typing. Tab moves browser focus; use
the keypad's Tab button to send Tab to Pi. On a phone, use the arrow, Enter, Esc,
Tab, and Backspace buttons. Use the text field for longer input or a phone keyboard.
The **Ctrl+C** button sends Ctrl+C to Pi: it can clear the editor, and a second
press can exit Pi. Your browser’s physical Ctrl+C shortcut is not forwarded.
Release control when done; it also expires after 90 seconds without input.

The mirror shows whatever is visible in the pane, including any previous shell
text still on screen. It is not a new shell, terminal emulator, or scrollback
viewer. Pi sessions outside tmux, RPC sessions, and offline sessions are not
supported. Snapshots are not added to chat history or sent as
notifications. Revoking access stops further snapshots and queued keystrokes; it
cannot undo anything delivered already.

## Install as an app, and notifications

The console is an installable web app (PWA). In Firefox on Android open the menu and
choose **Install** (or **Add to Home screen**); Chrome offers the same. It then opens
full screen with its own icon. This needs the console to be reached over HTTPS (or
`localhost`).

**Notifications** tell you when an agent posts a **review request** or a **highlight**
addressed to you, even while the app is closed:

1. Sign in, open the menu under your name, and tap **Turn on notifications**. The
   browser asks for permission; the prompt only appears after a tap.
2. When a card is for you, your phone shows "Review needed" or "Highlight" and the
   agent's name. Tapping it opens that agent. The notification carries **no message
   text**: the push services only ever see an encrypted payload, and your lock screen
   shows just the agent.

Four switches in the same menu choose what you hear about. They belong to you and
apply to all your devices; all four start **on**:

| Switch | A card of this kind, from an agent you have... |
| --- | --- |
| Reviews | not muted |
| Reviews from muted agents | muted |
| Highlights | not muted |
| Highlights from muted agents | muted |

Muting an agent keeps it quiet (no unread dots) while a card that is **addressed to
you** can still get through, which is why the muted variants exist. Replies, "agent
finished" and cards addressed to someone else never notify. "Addressed to you" means
your id is in the card's `to` list, or the card is for `all`.

Other rules:

- Notifications are **silent** by default. See [Web Push settings](configuration.md#web-push-settings-and-storage)
  for the server setting and browser limits.
- Nothing is sent while the console is on screen on one of your devices.
- Each device opts in on its own. **Sign out** turns notifications off for that device,
  so someone else signing in on a shared phone is not notified for you. A device that
  expires without signing out keeps its subscription until you turn it off.
- On Android the small status-bar icon belongs to the browser: Firefox installs the
  console as a shortcut inside Firefox, so notifications are labelled Firefox. A
  custom small icon needs a Chromium browser, which installs it as its own app.

## Agent tools

The bridge registers these tools only while connected to the hub. The tool
descriptions tell agents how to use them.

| Tool | Arguments | Purpose |
| --- | --- | --- |
| `web_request_review` | `title`, optional `details` (markdown), optional `to` (user ids or `all`) | Ask the person for a decision. Posts a card and a board item; the answer arrives as `[Re: <title>]`. |
| `web_highlight` | same | Keep a key result easy to find. |
| `web_list_users` | none | The ids and display names that `to` accepts. |
| `web_send_image` | `path` or `base64`, optional `filename`, `caption` | Show an image in the chat. |

The hub validates every request and returns a readable error the agent can fix
(for example `unknown user id "reviewr"; valid ids: operator, reviewer`).
`title` is one line of at most 100 characters; `details` at most 20,000.

`to` says who an item is for. With more than one user it is required (user ids,
or `["all"]` for everyone); with a single user it may be omitted. Items show a
muted `[Review Needed @operator @reviewer]` line above the card (your own id in
bold). The message is in the chat for everyone who can open the agent, but
those it is not addressed to see it in a muted colour, and it counts in the
sidebar, `⚑ Needs you` and the board (every tab) only for the people it is
addressed to. The board is your to-do list, not a log of what others were told.

Clearing is per person. **Reviewed** or **Remove** hides an item from your own
lists and counts only; other addressees keep theirs. Replying to a review (the
quote button, unless you untick "clear flag") answers it for everyone, and
others see "✓ Answered by Maintainer". Each person's cleared items stay on their
Cleared tab for 24 hours. Nobody is required to clear anything.
