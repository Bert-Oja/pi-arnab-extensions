# pi-compact-no-file-lists

Leaves the file lists out of Pi's compaction summaries. **This is a trial:** see
[ADR 0002](../../docs/adr/0002-compaction-file-lists.md) for the reasons and
risks, and the [experiment](../../experiments/compaction-file-lists/README.md)
for how it is being tested.

Pi adds the path of every file the agent has read or changed to each summary, and
carries the whole list into the next one. In a session that runs for weeks this
can reach tens of thousands of tokens. With this extension, Pi writes the summary
as usual but without the lists. The summary's own text still names files.

It acts only in the session of a registered team agent (see
[Agentic Team](../agentic-team/README.md)). In any other session, including those
of subagents, Pi compacts as it always does.

## Use

Loading the extension turns it on. It is not among the extensions this repository
loads by default. To turn it on for one project, add it to that project's
`.pi/settings.json`, then run `/reload`:

```json
{ "extensions": ["/path/to/pi-agent-team/packages/pi-compact-no-file-lists/src/index.ts"] }
```

It takes effect at the agent's next compaction. To turn it off, remove the line and reload. Pi
then starts its lists again; paths from before that point are not added back, but
they remain in the session file.

## Pi updates

Pi may fix this itself. Before the extension first changes anything after a load,
it compacts a small made-up session in memory, without calling a model, to check
that Pi still carries every old path forward. If Pi does not, the extension
does nothing and shows one warning, and Pi's own behaviour applies. Then review
the ADR and remove the extension if it is no longer needed.

It also relies on Pi behaviour that Pi does not document. If that changes, Pi's
lists come back; no conversation is lost. To test a new version before updating:

```bash
PI_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent npm test
```
