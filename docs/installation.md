# Install and run the extensions

Start with Pi and Node.js 22.19 or newer. To load Agentic Team, Worklist, Watch,
Background Jobs and Compact At, install the Git package:

```bash
pi install git:github.com/hirak99/pi-arnab-extensions@main
```

If you have a checkout instead, install its dependencies and use its absolute path:

```bash
cd /path/to/pi-arnab-extensions
npm install
pi install /path/to/pi-arnab-extensions
```

To load only Agentic Team from a checkout, use a resource filter on the package
in `~/.pi/agent/settings.json` (replace the path, and keep your other settings):

```json
{
  "packages": [
    {
      "source": "/path/to/pi-arnab-extensions",
      "extensions": ["packages/agentic-team/src/index.ts"]
    }
  ]
}
```

Review the package before enabling it. Extensions execute with Pi's OS
permissions; neither the team registry nor a console user's access grants
sandbox a Pi process.

## Choose a task provider

[Worklist](../packages/pi-worklist/README.md) is included by default. It works
on its own and is the recommended provider for delegating work between agents.
`/tasks` shows your own list, but sessions sharing the same local database can
read each other's tasks. Use separate `PI_WORKLIST_DIR` directories to keep
unrelated work apart. A package filter like the one above loads only the
extensions you list.

If `pi-tasks` or another extension already provides a Worklist tool or `/tasks`
at startup, Worklist warns and stays off. An installed but disabled package
is not a conflict. To choose a provider, run `pi config` in a terminal
(`pi config --local` for project overrides):

- **Keep `pi-tasks`:** disable the suite's `packages/pi-worklist/src/index.ts`
  to stop the warning. Team Console still reads `pi-tasks` session files.
- **Switch to Worklist:** disable `@tintinweb/pi-tasks` and leave Worklist enabled.
  Worklist does not import or modify old task files. Note any outstanding work
  before switching; old task numbers do not identify the same work in Worklist.

Run `/reload` in each affected idle session and check `/tasks`. To switch back,
reverse the selection and reload. The two providers keep separate stores.

## Run the first agent

Follow the [getting-started recipe](../recipes/getting-started/README.md). Agents
that work together need the same `PI_TEAM_DIR` on the host; if none set it,
they use `~/.pi/agentic-team/`. Run `/team-agent-register` with duties, or ask
the agent to call `team_register`. Use `team_list_agents` to find teammates.
[Agentic Team](../packages/agentic-team/README.md) documents registration and
messaging in detail.

## Add an interface if you need one

A `git:` install leaves the checkout at the location Pi reports. Use that
checkout for the optional setup below, or use a separate explicit clone. Neither
interface loads by default, and `team_*` is available without either one.

### Team Console

The [Team Console setup guide](../packages/pi-team-console/README.md#setup)
walks through starting the hub, loading the Pi bridge, and checking the connection
with `/web status`. The hub and bridges run on the same host under the same OS
account. Before enabling remote access, read the [access rules](../packages/pi-team-console/docs/configuration.md#access-who-may-see-and-talk-to-which-agent)
and [deployment guide](../packages/pi-team-console/docs/deployment.md).

### Discord Remote

From the monorepo root, install the workspace dependencies and build Discord Remote:

```bash
npm install
npm run build
```

Load `packages/discord-remote/dist/index.js` by absolute path: pass it to
`pi -e` for one invocation or add it to `extensions` in `~/.pi/agent/settings.json`
for future sessions. Start Pi from the project directory where you want to work.
Then follow [Bot setup](../packages/discord-remote/README.md#bot-setup) to
configure the bot and connect. The npm package named `pi-discord-remote` is the
upstream project, not this workspace build.
