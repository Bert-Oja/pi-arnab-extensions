# Companion plugin compatibility

The extensions here run without the companions below. Add them only where they
solve a problem. Long-lived teammates, temporary helpers, and work tracking are
separate: `team_send_message` talks to a registered teammate, not to a subagent
or a task list.

| Companion | When to use it | What the Team Console shows |
| --- | --- | --- |
| [pi-subagents](https://github.com/tintinweb/pi-subagents) | An agent needs a short-lived helper for a review, research, or a bounded task. | Running helpers and their activity, including elapsed time and tokens when reported. Effective models appear only when the plugin reports them, not from a requested launch model. Child sessions do not appear as separate Console agents. |
| [pi-tasks](https://github.com/tintinweb/pi-tasks) | Keep an existing session-based task workflow. | Open tasks and recent completions from the session's task file. Project-wide and in-memory task scopes do not appear. The Console reads this list; it does not edit it. |

[Worklist](../packages/pi-worklist/README.md) is included by default and is the
recommended task provider for teams. It supports personal lists, delegation and
cross-agent dependencies. Team Console shows only the agent's open Worklist tasks.

**Legacy support:** if `@tintinweb/pi-tasks` is enabled, Worklist warns and
steps aside. The Console continues to read the legacy session file. You don't
need to install `pi-tasks` for Worklist or the Console. See
[choosing a task provider](installation.md#choose-a-task-provider) to switch
or silence the warning.

To add temporary helpers, run `pi install npm:@tintinweb/pi-subagents`.

The subagent display depends on the events and fields the plugin emits.
`pi-tasks` needs a compatible session file; `pi-worklist` reports changes directly. For details, see
[Read agent status](../packages/pi-team-console/docs/using-the-console.md#read-agent-status). Ordinary Pi
tool extensions, such as web access, can be useful alongside these even when
they have no dedicated Console display. Install and test permission, provider,
or other workflow plugins separately rather than assuming a custom UI is
supported in web chat.

## Answering terminal prompts

When Pi reports a blocking extension dialog, the Console shows **Waiting for
input**. It does not render the dialog or its choices in chat. Answer in the
local Pi TUI, or use **Terminal → Take keyboard** on an eligible connected tmux
session. Terminal access requires `chat` access and exposes the **unredacted**
current pane; do not grant it to someone who should only read chat. RPC,
non-tmux, and offline sessions do not have this terminal view. See
[Use the Pi terminal](../packages/pi-team-console/docs/using-the-console.md#use-the-pi-terminal)
for requirements. A custom UI that does not emit Pi's prompt events may not
show the waiting indicator.
