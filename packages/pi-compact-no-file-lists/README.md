# pi-compact-no-file-lists

Leaves the file lists out of Pi's compaction summaries. **This is a trial:** see
[ADR 0002](../../docs/adr/0002-compaction-file-lists.md) for the reasons and
risks, and the [experiment](../../experiments/compaction-file-lists/README.md)
for how it is being tested.

Pi adds the path of every file the agent has read or changed to each summary, and
carries the whole list into the next one. In a session that runs for weeks this
can reach tens of thousands of tokens. With this extension, Pi writes the summary
as usual but without the lists. The summary's own text still names files.

## Use

Loading the extension turns it on. It is not among the extensions this repository
loads by default. To turn it on for one project, add it to that project's
`.pi/settings.json`, then run `/reload`:

```json
{ "extensions": ["/path/to/pi-agent-team/packages/pi-compact-no-file-lists/src/index.ts"] }
```

It applies to every session in that project, including subagents, and takes
effect at the next compaction. To turn it off, remove the line and reload. Pi
then starts its lists again; paths from before that point are not added back, but
they remain in the session file.

## Pi updates

The extension relies on Pi behaviour that Pi does not document. If Pi changes,
the extension may warn that it does not work with that version, or the lists may
simply come back. No conversation is lost. Before updating Pi, test the new
version:

```bash
PI_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent npm test
```
