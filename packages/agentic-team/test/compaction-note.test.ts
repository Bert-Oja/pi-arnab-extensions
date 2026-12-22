import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import { noteCompactions } from "../src/compaction-note.ts";

// Runs Pi's own compaction with a stand-in for the model. PI_DIR=<path to a pi-coding-agent package> tests another Pi version.
const pi: typeof import("@earendil-works/pi-coding-agent") = await import(
	process.env.PI_DIR ? pathToFileURL(join(process.env.PI_DIR, "dist/index.js")).href : "@earendil-works/pi-coding-agent"
);

const dir = mkdtempSync(join(tmpdir(), "pi-compaction-note-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const model = { id: "test", name: "test", provider: "test", api: "anthropic-messages", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], contextWindow: 100_000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };

/** Compacts a session once per step. Returns the notes, and how often the model was called for anything but a summary. */
async function compact(steps: ((session: any, api: any) => Promise<unknown>)[], teamAgent = true) {
	const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 } });
	let api: any;
	const resourceLoader = new pi.DefaultResourceLoader({
		cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [((loaded: never) => { api = loaded; noteCompactions(loaded, async () => teamAgent); }) as never],
	});
	await resourceLoader.reload();
	const sessionManager = pi.SessionManager.inMemory(dir);
	const { session } = await pi.createAgentSession({ cwd: dir, agentDir: dir, model: model as never, settingsManager, resourceLoader, sessionManager });
	let summaries = 0;
	session.agent.streamFunction = (() => ({
		result: async () => { summaries++; return { role: "assistant", content: [{ type: "text", text: `Summary ${summaries}.` }], stopReason: "stop" }; },
	})) as never;
	let turns = 0;
	session.subscribe((event) => { if (event.type === "agent_start") turns++; });
	try {
		for (const step of steps) {
			for (const content of ["a", "b"]) sessionManager.appendMessage({ role: "user", content: content.repeat(200), timestamp: 1 });
			await step(session, api);
		}
		const notes = sessionManager.getEntries().filter((entry) => entry.type === "custom_message");
		const inContext = sessionManager.buildSessionContext().messages.filter((message) => message.role === "custom").length;
		return { notes: notes.map((note) => String((note as { content: unknown }).content)), turns, inContext };
	} finally {
		session.dispose();
	}
}

const manual = (session: any) => session.compact();
const NOTE = (why: string, count: number) => new RegExp(`^Compacted \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC \\(${why}, #${count} this session, \\d+k? tokens before\\)\\.$`);

test("the note says when, why, which compaction it is and how large the context was", async () => {
	const { notes, turns, inContext } = await compact([
		manual,
		(session) => session._runAutoCompaction("threshold", false),
		(session) => session._runAutoCompaction("overflow", false),
	]);
	assert.equal(notes.length, 3);
	assert.match(notes[0]!, NOTE("manual", 1));
	assert.match(notes[1]!, NOTE("automatic", 2));
	assert.match(notes[2]!, NOTE("automatic, context overflowed", 3));
	assert.equal(turns, 0, "it does not start a turn");
	assert.ok(inContext >= 1, "the agent sees the latest note");
});

test("a compaction at the Compact At limit is not called manual, and the next one is", async () => {
	const { notes } = await compact([
		(session, api) => { api.events.emit("pi-compact-at:triggered:v1", { limit: 280_000, tokens: 281_234 }); return session.compact(); },
		manual,
	]);
	assert.match(notes[0]!, NOTE("automatic at the 280k limit", 1));
	assert.match(notes[1]!, NOTE("manual", 2));
});

test("a session that is not a team agent gets no note", async () => {
	assert.deepEqual((await compact([manual], false)).notes, []);
});

test("the whole extension notes compactions only while the session is registered", async (t) => {
	const root = mkdtempSync(join(dir, "team-"));
	const previous = process.env.PI_TEAM_DIR;
	process.env.PI_TEAM_DIR = root;
	t.after(() => { if (previous === undefined) delete process.env.PI_TEAM_DIR; else process.env.PI_TEAM_DIR = previous; });
	const { default: teamExtension } = await import("../src/index.ts");
	const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 } });
	const resourceLoader = new pi.DefaultResourceLoader({
		cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [teamExtension as never],
	});
	await resourceLoader.reload();
	const sessionManager = pi.SessionManager.inMemory(dir);
	const { session } = await pi.createAgentSession({ cwd: dir, agentDir: dir, model: model as never, settingsManager, resourceLoader, sessionManager });
	session.agent.streamFunction = (() => ({ result: async () => ({ role: "assistant", content: [{ type: "text", text: "Summary." }], stopReason: "stop" }) })) as never;
	const compactOnce = async () => {
		for (const content of ["a", "b"]) sessionManager.appendMessage({ role: "user", content: content.repeat(200), timestamp: 1 });
		await session.compact();
		return sessionManager.getEntries().filter((entry) => entry.type === "custom_message").length;
	};
	try {
		await session.bindExtensions({});
		assert.equal(await compactOnce(), 0);
		const register = session.agent.state.tools.find((tool) => tool.name === "team_register")!;
		await register.execute("1", { duties: "Test", name: "Tester" } as never, undefined as never, undefined as never);
		assert.equal(await compactOnce(), 1);
	} finally {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" } as never);
		session.dispose();
	}
});
