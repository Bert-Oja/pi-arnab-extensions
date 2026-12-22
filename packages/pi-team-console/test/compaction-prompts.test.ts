import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import piTeamConsole from "../src/bridge/index.ts";
import { KEY, agentOf, agentsMsg, fixture, login, openBrowser } from "./helpers.ts";

// Set PI_DIR to a pi-coding-agent package to test another Pi version.
const pi: typeof import("@earendil-works/pi-coding-agent") = await import(process.env.PI_DIR ? `${process.env.PI_DIR}/dist/index.js` : "@earendil-works/pi-coding-agent");

test("Pi's own /compact: messages typed meanwhile reach the model afterwards, in order", async () => {
	const fx = await fixture();
	const dir = await mkdtemp(join(tmpdir(), "pwu-compact-"));
	await writeFile(join(fx.dir, "config.json"), "{}");
	const previous = process.env.PI_TEAM_CONSOLE_DIR;
	process.env.PI_TEAM_CONSOLE_DIR = fx.dir;
	const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 } });
	const resourceLoader = new pi.DefaultResourceLoader({
		cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [piTeamConsole as never],
	});
	await resourceLoader.reload();
	const sessionManager = pi.SessionManager.inMemory(dir);
	sessionManager.newSession({ id: KEY });
	for (const content of ["a", "b"]) sessionManager.appendMessage({ role: "user", content: content.repeat(200), timestamp: 1 });
	const modelRuntime = await pi.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null } as never);
	await modelRuntime.setRuntimeApiKey("anthropic", "test");
	const model = { id: "test", name: "test", provider: "anthropic", api: "anthropic-messages", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], contextWindow: 100_000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	const { session } = await pi.createAgentSession({ cwd: dir, agentDir: dir, model: model as never, settingsManager, resourceLoader, sessionManager, modelRuntime });
	const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const reply = { role: "assistant", content: [{ type: "text", text: "Done." }], api: "anthropic-messages", provider: "anthropic", model: "test", usage, stopReason: "stop", timestamp: 1 };
	let finishSummary = (): void => undefined;
	let compacting = true;
	session.agent.streamFunction = (() => {
		const wait = compacting ? new Promise<void>((resolve) => (finishSummary = resolve)) : Promise.resolve();
		return { result: async () => (await wait, reply), async *[Symbol.asyncIterator]() { await wait; yield { type: "done", reason: "stop", message: reply }; } };
	}) as never;
	try {
		await session.bindExtensions({ mode: "rpc" } as never);
		const browser = await openBrowser(fx, (await login(fx)).cookie ?? "");
		await browser.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.connected === true);
		browser.send({ type: "open", agentKey: KEY });
		const done = session.compact();
		await browser.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.activity === "compacting context…");
		for (const text of ["first", "second"]) browser.send({ type: "send", agentKey: KEY, text });
		await browser.waitFor((m): m is never => m.type === "message" && m.message.text === "second");
		await new Promise((resolve) => setTimeout(resolve, 100));
		compacting = false;
		finishSummary();
		await done;
		const texts = (): string[] => sessionManager.getBranch().flatMap((entry: any) => (entry.message?.role === "user" ? [entry.message.content?.[0]?.text ?? ""] : [])).filter((text: string) => text.startsWith("[Arnab"));
		for (let i = 0; i < 60 && (texts().length < 2 || !session.isIdle); i++) await new Promise((resolve) => setTimeout(resolve, 50));
		assert.deepEqual(texts(), ["[Arnab (id: arnab)]: first", "[Arnab (id: arnab)]: second"]);
		browser.close();
	} finally {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" } as never);
		session.dispose();
		if (previous === undefined) delete process.env.PI_TEAM_CONSOLE_DIR;
		else process.env.PI_TEAM_CONSOLE_DIR = previous;
		await fx.cleanup();
		await rm(dir, { recursive: true, force: true });
	}
});
