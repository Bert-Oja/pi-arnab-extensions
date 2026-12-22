import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import extension, { dropFileLists } from "../src/index.ts";
import { carriesOldPaths } from "../src/probe.ts";

// These run Pi's own sessions and compaction, with a stand-in for the model, so a Pi change that breaks the extension
// fails here. PI_DIR=<path to a pi-coding-agent package> tests another Pi version than the one this repository installs.
const pi: typeof import("@earendil-works/pi-coding-agent") = await import(
	process.env.PI_DIR ? pathToFileURL(join(process.env.PI_DIR, "dist/index.js")).href : "@earendil-works/pi-coding-agent"
);

const dir = mkdtempSync(join(tmpdir(), "pi-no-file-lists-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const TEXT = "Finished the parser. The `<read-files>` and `<modified-files>` tags are Pi's.";
const OLD = `${TEXT}\n\n<read-files>\nold-read.ts\n</read-files>\n\n<modified-files>\nold-edit.ts\n</modified-files>`;

/** A session that has compacted before and has used files since; compacts it again and returns what happened. */
async function compactAgain(opts: { extension: boolean; midTurn: boolean; automatic?: boolean; team?: "agent" | "unregistered" | "absent" }) {
	/** Answers like agentic-team. "absent" is a Pi without it. */
	const team = (api: any) => {
		if (opts.team === "absent") return;
		const self = opts.team === "unregistered" ? null : { status: "active" };
		api.events.on("pi-agentic-team:resolve:v1", (request: any) => request.respond(Promise.resolve({ self, agents: [] })));
	};
	const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: opts.midTurn ? 40 : 60 } });
	const resourceLoader = new pi.DefaultResourceLoader({
		cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: opts.extension ? [((api: never) => extension(api, pi)) as never, team as never] : [],
	});
	await resourceLoader.reload();
	const sessionManager = pi.SessionManager.inMemory(dir);
	const user = (content: string) => sessionManager.appendMessage({ role: "user", content, timestamp: 1 });
	const uses = (name: string, path: string) =>
		sessionManager.appendMessage({
			role: "assistant", api: "anthropic-messages", provider: "test", model: "test", stopReason: "toolUse", timestamp: 2,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "text", text: "x".repeat(200) }, { type: "toolCall", id: path, name, arguments: { path } }],
		} as never);
	const first = user("start");
	sessionManager.appendCompaction(OLD, first, 100, { readFiles: ["old-read.ts"], modifiedFiles: ["old-edit.ts"] }, false);
	user("continue");
	uses("read", "new-read.ts");
	uses("edit", "new-edit.ts");
	uses("write", "new-write.ts");
	if (!opts.midTurn) user("y".repeat(200));
	uses("read", "recent.ts");

	const model = { id: "test", name: "test", provider: "test", api: "anthropic-messages", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], contextWindow: 100_000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	const { session } = await pi.createAgentSession({ cwd: dir, agentDir: dir, model: model as never, settingsManager, resourceLoader, sessionManager });
	let sent = "";
	session.agent.streamFunction = ((_model: unknown, context: unknown) => {
		sent += JSON.stringify(context, (key, value) => (key === "timestamp" ? undefined : value));
		return { result: async () => ({ role: "assistant", content: [{ type: "text", text: "New summary." }], stopReason: "stop" }) };
	}) as never;
	try {
		if (opts.automatic) await (session as any)._runAutoCompaction("threshold", false);
		else await session.compact();
		const saved = sessionManager.getEntries().filter((entry) => entry.type === "compaction");
		assert.equal(saved.length, 2, "it compacted");
		return { ...(saved[1] as { summary: string; details: unknown }), sent };
	} finally {
		session.dispose();
	}
}

test("without the extension, Pi carries old paths forward and adds new ones", async () => {
	const { summary, details, sent } = await compactAgain({ extension: false, midTurn: false });
	assert.match(summary, /<read-files>\nnew-read\.ts\nold-read\.ts\n<\/read-files>/);
	assert.deepEqual(details, { readFiles: ["new-read.ts", "old-read.ts"], modifiedFiles: ["new-edit.ts", "new-write.ts", "old-edit.ts"] });
	assert.match(sent, /old-read\.ts/);
});

for (const automatic of [false, true]) {
	for (const midTurn of [false, true]) {
		test(`no lists in ${automatic ? "an automatic" : "a manual"} compaction ${midTurn ? "in the middle of a turn" : "between turns"}`, async () => {
			const { summary, details, sent } = await compactAgain({ extension: true, midTurn, automatic });
			assert.match(summary, /New summary\./);
			assert.doesNotMatch(summary, /^<(read|modified)-files>$/m);
			assert.deepEqual(details, { readFiles: [], modifiedFiles: [] }, "so nothing is carried into the next one");
			assert.doesNotMatch(sent + summary, /old-(read|edit)\.ts/, "the model does not get the old lists either");
			assert.ok((sent + summary).includes(TEXT), "the written summary is kept whole");
			for (const file of ["new-read.ts", "new-edit.ts", "new-write.ts"]) assert.ok(sent.includes(file), `the model still sees the call that used ${file}`);
		});
	}
}

test("a first compaction, and a summary with several sets of lists", () => {
	const prepare = (previousSummary?: string) => ({ fileOps: { read: new Set(["a"]), written: new Set(["b"]), edited: new Set(["c"]) }, ...(previousSummary === undefined ? {} : { previousSummary }) }) as any;
	const first = prepare();
	assert.equal(dropFileLists(first), true);
	assert.equal("previousSummary" in first, false);
	const twice = prepare(`${OLD}\n\n---\n\nLater work.\n\n<read-files>\nb.ts\n</read-files>`);
	assert.equal(dropFileLists(twice), true);
	assert.equal(twice.previousSummary, `${TEXT}\n\n---\n\nLater work.`);
});

for (const team of ["unregistered", "absent"] as const) {
	test(`Pi's behaviour is unchanged when the session is not a team agent (${team})`, async () => {
		const { timestamp: _t1, id: _i1, parentId: _p1, firstKeptEntryId: _f1, ...plain } = (await compactAgain({ extension: false, midTurn: true })) as any;
		const { timestamp: _t2, id: _i2, parentId: _p2, firstKeptEntryId: _f2, ...loaded } = (await compactAgain({ extension: true, midTurn: true, team })) as any;
		assert.deepEqual(loaded, plain);
	});
}

test("this Pi still carries every old path forward", async () => {
	assert.equal(await carriesOldPaths(pi), true, "Pi changed its file lists. Read ADR 0002: the extension may no longer be needed.");
});

/** Pi with its next compaction summary rewritten, as if a new version handled the lists differently. */
const changedPi = (rewrite: (summary: string) => string) => ({
	...pi,
	createAgentSession: async (options: any) => {
		const created = await pi.createAgentSession(options);
		const compact = created.session.compact.bind(created.session);
		created.session.compact = async () => {
			const result = await compact();
			return { ...result, summary: rewrite(result.summary) };
		};
		return created;
	},
}) as typeof pi;

test("the check notices a cap on the lists, and lists that are gone", async () => {
	assert.equal(await carriesOldPaths(changedPi((summary) => summary.split("\n").slice(0, 500).join("\n"))), false);
	assert.equal(await carriesOldPaths(changedPi(() => "Summary.")), false);
});

/** Runs the handler for a team agent, twice, and returns the warnings. */
async function handle(sdk: typeof pi, preparation: unknown, answer: () => Promise<unknown> = async () => ({ self: { status: "active" } })) {
	let handler: ((event: unknown, ctx: unknown) => Promise<void>) | undefined;
	extension({ on: (_name: string, fn: never) => void (handler = fn), events: { emit: (_name: string, request: any) => request.respond(answer()) } } as never, sdk);
	const notices: string[] = [];
	const ctx = { ui: { notify: (message: string) => notices.push(message) }, sessionManager: { getSessionId: () => "s" } };
	await handler!({ preparation }, ctx);
	await handler!({ preparation }, ctx);
	return notices;
}

test("Pi is left alone, with one warning, when it has changed or something fails", async () => {
	const usual = () => ({ fileOps: { read: new Set(["a"]), written: new Set(), edited: new Set() }, previousSummary: OLD });
	const cases: [RegExp, typeof pi, any, (() => Promise<unknown>)?][] = [
		[/may not be needed/, changedPi(() => "Summary."), usual()],
		[/does not work with this Pi version/, pi, { fileOps: { read: ["a"] }, previousSummary: OLD }],
		[/no such API/, { ...pi, createAgentSession: async () => { throw new Error("no such API"); } } as never, usual()],
		[/registry unreadable/, pi, usual(), async () => { throw new Error("registry unreadable"); }],
	];
	for (const [message, sdk, preparation, answer] of cases) {
		const before = structuredClone(preparation);
		const notices = await handle(sdk, preparation, answer);
		assert.deepEqual(preparation, before);
		assert.equal(notices.length, 1);
		assert.match(notices[0]!, message);
	}
});
