# pi-agent-team

**Run a team of [Pi](https://pi.dev/) agents without micromanaging them.**

Give an agent a standing role as team lead and a goal to work toward. The lead works out who should do what, and you step in when the team needs a decision or gets blocked. A message can steer an agent that is already working or start a turn in one that is idle. Messages and replies are stored locally so coordination doesn’t depend on a terminal or browser staying open.

**[Why a team of agents](docs/why.md)** — how the project grew from a pair of agents to a team.

![Team Console with grouped agents, active watches, inline tool calls, and a merge review](packages/pi-team-console/docs/desktop.webp)

*The optional [Team Console](packages/pi-team-console/README.md) shows who needs attention, what is running, and where to pick up a conversation.*

## Get started

With Pi and Node.js 22.19 or newer, install the default extensions:

```bash
pi install git:github.com/hirak99/pi-agent-team@main
```

> [!NOTE]
> **Want the web interface shown above?** The default install does not start
> the Team Console hub or load its Pi bridge. If you're an agent setting this
> up for someone, ask whether they want the web interface. If they do, follow
> the [Team Console setup guide](packages/pi-team-console/README.md#setup).
> For a personal setup, load the bridge by default for their Pi sessions and
> start with one Console account and no access rules. Registered agents and
> eligible connected sessions are visible without an allowlist. You can
> [limit access later](packages/pi-team-console/docs/configuration.md#access-who-may-see-and-talk-to-which-agent).

Start Pi in your first agent's working directory and ask it to register with a name and responsibilities, for example:

> Register as Build Lead in the engineering team. Coordinate changes to the build and ask me before releasing.

[Worklist](packages/pi-worklist/README.md) is included by default and is the recommended way to track and delegate work. Start with `/tasks` for your own open list. Once teammates are registered, try asking the lead:

> Assign the Linux and macOS checks to separate teammates. Review the release once both checks pass.

Already using `pi-tasks`? Worklist warns and leaves it in charge. Team Console still supports its session files. See [choosing a task provider](docs/installation.md#choose-a-task-provider).

Follow the [first-agent recipe](recipes/getting-started/README.md) to add more agents, or ask your agent to read it and walk you through it. Team members on the same machine need the same team state directory. The [installation guide](docs/installation.md) explains local installs and how to enable the optional web or Discord interface. Review extensions before installing them: they run with Pi's operating-system permissions.

## What's included

| Extension | Use it to |
| --- | --- |
| [Agentic Team](packages/agentic-team/README.md) | Register agents, discover teammates, and send direct messages, threaded replies, or broadcasts. |
| [Worklist](packages/pi-worklist/README.md) | Track personal tasks, delegate to teammates, and get notified when dependencies clear. |
| [Background Jobs](packages/pi-background-jobs/README.md) | Run a command without keeping the agent in a tool call. |
| [Watch](packages/pi-watch/README.md) | Notify an agent when an external condition changes. |
| [Compact At](packages/pi-compact-at/README.md) | Set a context compaction target; does nothing until you set a limit. |
| [Compact without file lists](packages/pi-compact-no-file-lists/README.md) | Trial: leave Pi's growing file lists out of compaction summaries. Not loaded by default. |
| [Team Console](packages/pi-team-console/README.md) · optional | Chat, inspect tools, review requests, and see jobs, watches, and usage in a self-hosted web UI. |
| [Discord Remote](packages/discord-remote/README.md) · optional | Chat with and steer agents from Discord. |

## Guides

- [Team policies and guidelines](docs/team-policies.md) — leads, delegation, review, and access boundaries.
- [Managing token usage](docs/managing-token-usage.md) — model choices, context size, usage meters, and when to notify an agent.
- [Companion plugin compatibility](docs/plugin-compatibility.md) — subagents, tasks, and terminal prompts.
- [Recipes](recipes/README.md) — team setup, usage meters, and tools for starting or restoring sessions.

## Development and licenses

See the [contributing guidelines](CONTRIBUTING.md) for testing and opening a pull request.

```bash
npm install
npm run build
npm run check
```

Original packages are [Apache-2.0](LICENSE); the modified [Discord Remote fork](packages/discord-remote/README.md) is [MIT](packages/discord-remote/LICENSE). Package-specific licenses and attributions take precedence.
