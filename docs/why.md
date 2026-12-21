# Why a team of agents

*Arnab · December 2026*

Working with one coding agent in a terminal is easy for a simple task. What gets tedious is keeping several agents up to date on each other's work.

Even a moderately complex project can involve several ML research problems, a few large services and the infrastructure they run on. Each area takes time to understand. I wanted agents to specialize and talk to each other when their work overlapped.

I also wanted to mix models from different providers and direct the team remotely. I couldn't do all of that with the tools I tried. An earlier project of mine, [Peer Agent](https://github.com/hirak99/peer-agent), let one agent consult another. That worked well for a pair, but as the project grew in scope and complexity, two agents were no longer enough. These extensions for [Pi](https://pi.dev/) grew out of that project.

I drew inspiration from how human teams work. Teams sort out most questions internally. Each team has a lead, and whoever owns an area is the point of contact for other teams. To make that work with agents, I needed three things.

## 1. The team is the unit, not the session

Each team member is a named Pi session with an ongoing role. I can go back to the same lead a week later with a follow-up question.

- **Standing roles.** Each agent registers with a name, a team and a description of its responsibilities. Anyone on the team can look up who owns what.
- **A lead.** I give the lead a goal. It decides how to split up the work and who to involve.
- **Direct communication.** An agent can go straight to its counterpart on another team. A message can steer a busy agent or wake an idle one.
- **Persistent records.** Messages and tasks are saved on disk. I can look up who agreed to do what.
- **Tasks with dependencies.** If a review depends on three checks, the lead can link them to the review task and get notified when all three are complete.

I don't need to relay messages between teams. If they disagree on a tradeoff, I want to hear what the options are and which one they recommend.

## 2. Manage the complexity, don't just display it

I can follow five chats. With thirty, it's chaos, and I don't enjoy managing it. I work mostly with a few leads, so that's how I organized the web interface, Team Console.

- **See only the leads you work with** by collapsing their teams in the sidebar. Expand a team to talk to anyone in it.
- **See who needs you.** A collapsed group's header still flags requests for your attention.
- **Review cards and highlights.** Agents across teams reach each other by direct message. They reach me through the board: a review card when they need a decision, a highlight when there's a result worth keeping. I can catch up when I'm back without reading every chat.
- **Readable conversations.** Read Markdown and Mermaid diagrams, collapse tool calls and reply to an earlier message.
- **Control.** Switch models, use slash commands, open a live terminal for agents in tmux or queue reloads as agents become idle.
- **Multi-user.** Choose which agents each person can see and which ones they can talk to.
- **Phone.** Install the Console as a web app and get push notifications for review requests.

## 3. Persistence and team tools

A test suite can take two hours to run. A code review can take a day. Neither should tie up an agent.

- **Team registry.** Look up teammates and their responsibilities, send a direct message or broadcast to a team.
- **Shared task list.** Assign work, record prerequisites and see what's still blocking a task.
- **Background jobs.** Start a command, keep working, and get notified when it finishes. Output is stored privately and read on demand.
- **Watches.** Agents write their own checks or listen to a stream of events. For instance, a script can check for review comments every few minutes without calling the model. It wakes the agent when there's a new comment.

Jobs and watches survive Pi's `/reload`. Shutting Pi down stops running jobs.

I wanted these tools to be easy for agents to use. In practice, “follow up on this review” is often enough for an agent to set a watch on its own.

## Dependencies and hosting

**Pi.** I chose Pi because it's well maintained, supports multiple model providers and has an active ecosystem of extensions.

**Optional web interface.** Team Console is self-hosted. You don't need it to run a team.

**tmux works.** Messaging, delegation, jobs and watches all work in tmux. You’ll miss two things when you use tmux alone:

1. Review cards and the ability to reply directly to an earlier message.
2. Easy navigation as the number of agents grows.

## Where to start

Start with two agents. Ask one to make a change and the other to review it. Let them discuss the feedback directly. The [getting started recipe](../recipes/getting-started/README.md) walks you through setting up your first team. [Team policies](team-policies.md) covers leads, delegation, and review. Add the [Team Console](../packages/pi-team-console/README.md) when tmux gets crowded.
