# pi-team-console

Team Console is an optional, sign-in-protected web interface for working with a
team of Pi agents. See who is working or needs a decision, pick up conversations,
and keep reviews and highlights on a board.

![Team Console on a desktop: agent roster, provider meters, inline tool calls, and a merge review](docs/desktop.webp)

The **hub** serves the web app and stores chat history. It runs independently
of Pi. The **bridge** is an opt-in extension that forwards session activity to
the hub and delivers prompts from the browser. Both run on the same host under
the same OS account. The separate `team_*` tools work without either one.

## Setup

Use an existing Pi installation and a checkout of this repository. See
[Install and run the extensions](../../docs/installation.md) for the suite setup.

### 1. Start the hub

From the repository root, run:

```bash
npm install
./node_modules/.bin/pi-team-console init --user operator --name 'Console Operator'
./node_modules/.bin/pi-team-console serve
```

`init` prompts for a password and creates `~/.pi/agent/pi-team-console/config.json`
(mode `0600`). Open `http://127.0.0.1:8787/` and sign in. Use the local binary
above, not a bare `npx pi-team-console`: the package is private.

To add a user or change a password, use
`./node_modules/.bin/pi-team-console add-user reviewer --name Reviewer`.
Review the [access defaults](docs/configuration.md#access-who-may-see-and-talk-to-which-agent)
before adding users. If the hub is already running, [reload its configuration](docs/configuration.md#config-file-and-reloads)
to apply the changes. The `init` and `add-user` commands accept `--password-stdin`
for scripting. Passwords need at least 10 characters and are stored as scrypt hashes.

Equivalent npm scripts: `npm run init --workspace=pi-team-console -- --user operator`,
`npm run add-user --workspace=pi-team-console -- reviewer`, and
`npm run serve --workspace=pi-team-console`. If you want a bare command on your
PATH, use `npm link --workspace=pi-team-console`.

### 2. Load the bridge in Pi

From the repository root, open a new interactive session:

```bash
pi -e "$PWD/packages/pi-team-console/src/bridge/index.ts"
```

Run `/web status` in Pi to check the connection. Unregistered sessions that your
account can see appear in **Other sessions**. To load the bridge by default,
add its absolute path to `extensions` in `~/.pi/agent/settings.json`, then start
a fresh Pi session or run `/reload` in an idle one. Top-level TUI and RPC
sessions with the bridge loaded connect when the hub is configured.

Stop a foreground hub with `Ctrl+C` and rerun `serve` to restart it. For
unattended startup or connection problems, see [Deployment](docs/deployment.md).

## Guides

- **[Using the Console](docs/using-the-console.md):** find agents, send messages,
  handle reviews, switch models, use Scratch and the terminal, and get notified.
- **[Configuration](docs/configuration.md):** manage user access, sidebar groups,
  retention, model allowlists, launch profiles, quota meters, and push settings.
- **[Deployment](docs/deployment.md):** run the hub as a service, put it behind
  HTTPS, enable Google sign-in, and troubleshoot the bridge.

### Using the Console

- <a name="what-you-see"></a>[Sidebar, agent status, and the board](docs/using-the-console.md#what-you-see)
- <a name="sending-a-chat-message"></a>[Sending a chat message](docs/using-the-console.md#sending-a-chat-message)
- <a name="slash-commands-in-the-web-chat"></a>[Slash commands in web chat](docs/using-the-console.md#slash-commands-in-the-web-chat)
- <a name="choose-a-model-and-thinking-level"></a>[Model and thinking-level picker](docs/using-the-console.md#choose-a-model-and-thinking-level)
- <a name="start-and-close-unregistered-sessions"></a>[Start and close unregistered sessions](docs/using-the-console.md#start-and-close-unregistered-sessions)
- <a name="use-the-pi-terminal"></a>[Use the Pi terminal](docs/using-the-console.md#use-the-pi-terminal)
- <a name="install-as-an-app-and-notifications"></a>[Install the app and turn on notifications](docs/using-the-console.md#install-as-an-app-and-notifications)
- <a name="agent-tools"></a>[Agent tools](docs/using-the-console.md#agent-tools)

### Configuration

- <a name="optional-group-agents-in-the-sidebar"></a>[Group agents in the sidebar](docs/configuration.md#optional-group-agents-in-the-sidebar)
- <a name="access-who-may-see-and-talk-to-which-agent"></a>[Who can see and talk to each agent](docs/configuration.md#access-who-may-see-and-talk-to-which-agent)
- <a name="unregistered-session-visibility-and-retention"></a>[Unregistered session visibility and retention](docs/configuration.md#unregistered-session-visibility-and-retention)
- <a name="applying-access-changes"></a>[Apply access changes](docs/configuration.md#applying-access-changes)
- <a name="limit-model-switches-per-user"></a>[Limit model switches per user](docs/configuration.md#limit-model-switches-per-user)
- <a name="tool-call-details"></a>[Tool call details](docs/configuration.md#tool-call-details) and <a name="notification-text"></a>[notification text](docs/configuration.md#notification-text)
- <a name="server-stats-optional"></a>[Server stats and quota meters](docs/configuration.md#server-stats-optional)

### Deployment

- <a name="running-the-hub-as-a-service"></a>[Run the hub as a service](docs/deployment.md#running-the-hub-as-a-service)
- <a name="serve-below-a-path-with-tailscale"></a>[Serve below a path with Tailscale](docs/deployment.md#serve-below-a-path-with-tailscale)
- <a name="optional-google-sign-in-for-approved-users"></a>[Google sign-in for approved users](docs/deployment.md#optional-google-sign-in-for-approved-users)
- <a name="security-model"></a>[Security model](docs/deployment.md#security-model)
- <a name="renamed-from-pi-web-ui"></a>[Migrate from `pi-web-ui`](docs/deployment.md#renamed-from-pi-web-ui)

## Development

```bash
npm run check --workspace=pi-team-console   # typecheck + tests
```

The browser app in `web/` is plain ES modules with no build step; the hub
serves `marked`, `dompurify` and `katex` from `node_modules` under `/vendor/`.
The wire protocol is in `src/protocol.ts`; the browser mirrors it by hand, so
change it additively.
