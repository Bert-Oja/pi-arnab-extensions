# Install and run the extensions

Start with a working Pi install. To load Agentic Team, Watch, Background Jobs,
and Compact At, install the Git package:

```bash
pi install git:github.com/hirak99/pi-arnab-extensions@main
```

If you have a checkout instead, use its absolute path:

```bash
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

## Run the first agent

Follow the [getting-started recipe](../recipes/getting-started/README.md). Agents
that work together need the same `PI_TEAM_DIR` on the host; if none set it,
they use `~/.pi/agentic-team/`. Run `/team-agent-register` with duties, or ask
the agent to call `team_register`. Use `team_list_agents` to find teammates.
[Agentic Team](../packages/agentic-team/README.md) documents registration and
messaging in detail.

## Add an interface if you need one

- **[Team Console](../packages/pi-team-console/README.md#setup)** has a local hub
  and a Pi bridge. Run `npm install` in the checkout, initialize and start the
  hub, and load `packages/pi-team-console/src/bridge/index.ts` in the Pi sessions
  you want to connect. You can try it for one run with `pi -e` or add its absolute
  path to `extensions` in Pi settings. Check with `/web status`. The hub and
  the agent bridges run on the same host under the same OS account. Read the
  console's access and public-serving guidance before enabling remote access.
- **[Discord Remote](../packages/discord-remote/README.md#installing-this-fork)**
  is the alternative for chat and steering through Discord. In this checkout,
  run `npm install && npm run build`, then load the absolute path to
  `packages/discord-remote/dist/index.js` with `pi -e` or via
  `extensions` in Pi settings. Configure Discord as described in the package
  README. The npm package named `pi-discord-remote` is not this build.

A `git:` install leaves the checkout at the location Pi reports. Use that
checkout for the optional setup above, or use a separate explicit clone. Neither
interface loads by default, and `team_*` is available without either one.
