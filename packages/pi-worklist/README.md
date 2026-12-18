# pi-worklist

Give Pi a personal list of open tasks. Add [agentic-team](../agentic-team/README.md)
to delegate work by team UUID, or [Team Console](../pi-team-console/README.md)
to see open work next to an agent. Both integrations are optional.

## Try it separately

Worklist is **opt-in**. It provides the same four tool names and `/tasks` as
`pi-tasks`. Don't enable both providers in one Pi runtime. Worklist doesn't
import or change existing `pi-tasks` files.

From the repository root, after `npm install`, use Node 22.19 or newer and a
fresh directory to try it without loading your other extensions:

```bash
PI_WORKLIST_DIR="$(mktemp -d)" pi --no-extensions -e ./packages/pi-worklist/src/index.ts
```

Ask Pi to create a task and use `/tasks` to see what's open. By default, the
database is `worklist.db` under `~/.pi/agent/pi-worklist` (or the `pi-worklist`
subdirectory of `PI_CODING_AGENT_DIR`). Set `PI_WORKLIST_DIR` to pick a different
location. Sessions sharing that directory share a task sequence and can read
one another's work. Use separate directories for unrelated worklists.

## Working with tasks

- `TaskCreate` needs just a `subject`. Add a description, an `assignee` (one
  registered team UUID), or a `blockedBy` list of earlier task IDs as needed.
- `TaskList` shows your own open work. Use `assignee: "all"` for global work,
  or filter by a list of team UUIDs. `createdBy` accepts the same filters. Use
  `status: "blocked"` to find blocked work, or `query` to search subjects and
  descriptions with a case-insensitive regular expression.
- `TaskUpdate` changes just the fields you supply. An open task can be reassigned;
  only its assignee can edit it. Completing or cancelling delegated work requires
  a `result` for the creator. For your own work the result is optional.
- `TaskGet` retrieves a task by ID (for example `T#345`), even after it leaves
  the open list. Set `history: true` to see transitions. Use `TaskList` with
  `status: "completed"`, `"cancelled"`, or `"all"` to search older work.

Assignments, outcomes and dependency changes can notify an agent and wake an
idle session. Notifications wait in the shared database until a recipient runs
Worklist. See the [notification rules](src/notifications.ts) and the
[design decision](../../docs/adr/0001-pi-worklist.md).
