import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import worklistExtension from "../src/index.ts";
import type { Registration, Resolution } from "../src/identity.ts";

function instance(id: string, hasUI = true) {
	const events = createEventBus();
	const tools = new Map<string, ToolDefinition>();
	const lifecycle = new Map<string, (event: object, context: unknown) => Promise<void>>();
	const notices: string[] = [];
	const warnings: string[] = [];
	const commands: string[] = [];
	const ctx = {
		sessionManager: { getSessionId: () => id }, hasUI,
		ui: { notify(message: string, level: string) { assert.equal(level, "warning"); warnings.push(message); } },
	} as unknown as Parameters<ToolDefinition["execute"]>[4];
	worklistExtension({
		events,
		getAllTools: () => [...tools.values()],
		getCommands: () => commands.map((name) => ({ name })),
		registerCommand(name: string) { commands.push(name); },
		registerTool(tool: ToolDefinition) { assert.ok(!tools.has(tool.name)); tools.set(tool.name, tool); },
		on(event: string, handler: (event: object, context: unknown) => Promise<void>) { lifecycle.set(event, handler); },
		sendMessage(message: { content: string; customType: string }, options: object) {
			assert.equal(message.customType, "worklist-notification");
			assert.deepEqual(options, { triggerTurn: true, deliverAs: "steer" });
			notices.push(message.content);
		},
	} as unknown as ExtensionAPI);
	return {
		events, notices, tools, commands, warnings,
		start: () => lifecycle.get("session_start")!({}, ctx),
		stop: () => lifecycle.get("session_shutdown")!({}, ctx),
		async call(name: string, params: object) {
			const tool = tools.get(name)!;
			const response = await tool.execute("fixture", params, undefined, undefined, ctx);
			assert.ok(!JSON.stringify(response).includes(id), "internal session IDs are not exposed");
			return response.details;
		},
		summary(sessionId = id) {
			let result: unknown;
			events.emit("pi-worklist:request:v1", { sessionId, respond: (data: unknown) => { result = data; } });
			return result;
		},
	};
}

test("a loaded provider keeps every task name and the Console; Worklist never opens storage or starts delivery", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "worklist-conflicts-"));
	const prior = process.env.PI_WORKLIST_DIR;
	process.env.PI_WORKLIST_DIR = dir;
	t.after(async () => {
		if (prior === undefined) delete process.env.PI_WORKLIST_DIR;
		else process.env.PI_WORKLIST_DIR = prior;
		await rm(dir, { recursive: true, force: true });
	});
	const timer = t.mock.method(globalThis, "setInterval");
	for (const name of ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "tasks", "tasks:1"]) {
		const app = instance("private-session");
		const legacy = name === "TaskCreate";
		const existing = { name, sourceInfo: { source: legacy ? "npm:@tintinweb/pi-tasks" : "other" } } as unknown as ToolDefinition;
		if (name.startsWith("Task")) app.tools.set(name, existing);
		else app.commands.push(name);
		let lookups = 0;
		app.events.on("pi-agentic-team:resolve:v1", () => { lookups++; });
		await app.start();
		app.events.emit("pi-agentic-team:identity-changed:v1", { sessionId: "private-session" });
		assert.equal(app.summary(), undefined);
		assert.equal(lookups, 0);
		assert.equal(app.tools.size + app.commands.length, 1);
		if (app.tools.size) assert.equal(app.tools.get(name), existing);
		assert.equal(app.warnings.length, 1);
		assert.match(app.warnings[0]!, /pi config.*\/reload/);
		assert.ok(app.warnings[0]!.includes(name.startsWith("Task") ? name : "/tasks"));
		if (legacy) assert.match(app.warnings[0]!, /@tintinweb\/pi-tasks/);
		await app.stop();
	}
	const log = t.mock.method(console, "error", () => undefined);
	const headless = instance("headless", false);
	headless.commands.push("tasks");
	await headless.start();
	assert.equal(log.mock.callCount(), 1);
	assert.equal(timer.mock.callCount(), 0);
	assert.deepEqual(await readdir(dir), []);
	await headless.stop();
});

test("registered-after-start sessions receive delegated work, show open-only summaries and resume without replay", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "worklist-extension-"));
	const prior = process.env.PI_WORKLIST_DIR;
	process.env.PI_WORKLIST_DIR = dir;
	t.mock.timers.enable({ apis: ["setInterval"] });
	const a = instance("session-a-private"), b = instance("session-b-private");
	t.after(async () => {
		await a.stop(); await b.stop();
		if (prior === undefined) delete process.env.PI_WORKLIST_DIR;
		else process.env.PI_WORKLIST_DIR = prior;
		await rm(dir, { recursive: true, force: true });
	});
	assert.equal(a.tools.size, 0, "registration waits for other factories");
	a.commands.push("other");
	await a.start(); await b.start();
	assert.equal(a.tools.size, 4);
	assert.deepEqual(a.commands, ["other", "tasks"]);
	assert.deepEqual(a.summary(), { open: 0, breakdown: { inProgress: 0, pending: 0, blocked: 0 }, items: [] });
	assert.equal(a.summary("other"), undefined);
	await b.call("TaskCreate", { subject: "Started solo" });
	const agent: Registration = { agentId: randomUUID(), sessionId: "session-b-private", status: "active", name: "Reviewer", alias: "Desk" };
	let unavailable = false;
	for (const runtime of [a, b]) {
		runtime.events.on("pi-agentic-team:resolve:v1", (data) => {
			const { respond } = data as { respond: (value: Promise<Resolution>) => void };
			respond(unavailable && runtime === b ? Promise.reject(new Error("busy")) :
				Promise.resolve({ self: runtime === b ? agent : null, agents: [agent] }));
		});
	}
	b.events.emit("pi-agentic-team:identity-changed:v1", { sessionId: agent.sessionId });
	await b.call("TaskUpdate", { taskId: 1, status: "completed" });
	await a.call("TaskCreate", { subject: "Read report", assignee: agent.agentId });
	let changes = 0;
	b.events.on("pi-worklist:changed:v1", () => { changes++; });
	const tick = async () => {
		t.mock.timers.tick(1600);
		await new Promise<void>((resolve) => setImmediate(resolve));
	};
	await tick();
	assert.ok(changes > 0);
	const summary = b.summary() as { open: number; breakdown: unknown; items: unknown; details: Array<{ id: string; createdAt: string }> };
	assert.deepEqual({ ...summary, details: undefined }, { open: 1, breakdown: { inProgress: 0, pending: 1, blocked: 0 }, items: [{ id: "2", subject: "Read report", state: "pending" }], details: undefined });
	assert.equal(summary.details[0]?.id, "2");
	assert.ok(Number.isFinite(Date.parse(summary.details[0]?.createdAt ?? "")));
	assert.equal(b.notices.length, 1);
	await b.stop();
	assert.equal(b.summary(), undefined);
	await b.start();
	assert.deepEqual(b.commands, ["tasks"], "a reused runtime does not register twice");
	assert.deepEqual(b.warnings, []);
	await tick();
	assert.equal(b.notices.length, 1);
	await b.call("TaskUpdate", { taskId: 2, status: "completed", result: "Checks passed" });
	assert.deepEqual(b.summary(), { open: 0, breakdown: { inProgress: 0, pending: 0, blocked: 0 }, items: [] });
	await tick();
	assert.match(a.notices[0]!, /Checks passed/);

	await b.stop();
	agent.agentId = randomUUID();
	agent.name = "Replacement";
	await a.call("TaskCreate", { subject: "After restart", assignee: agent.agentId });
	unavailable = true;
	const errors = t.mock.method(console, "error", () => undefined);
	await b.start();
	assert.equal(errors.mock.callCount(), 1);
	assert.equal(b.notices.length, 1);
	unavailable = false;
	await tick();
	assert.match(b.notices[1]!, /After restart/, "startup retries even with no incoming tool call");
});
