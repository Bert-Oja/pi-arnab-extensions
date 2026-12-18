import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import worklistExtension from "../src/index.ts";
import type { Registration, Resolution } from "../src/identity.ts";

function instance(id: string) {
	const events = createEventBus();
	const tools = new Map<string, ToolDefinition>();
	const lifecycle = new Map<string, (event: object, context: unknown) => Promise<void>>();
	const notices: string[] = [];
	const ctx = { sessionManager: { getSessionId: () => id } } as Parameters<ToolDefinition["execute"]>[4];
	worklistExtension({
		events,
		registerCommand() {},
		registerTool(tool: ToolDefinition) { tools.set(tool.name, tool); },
		on(event: string, handler: (event: object, context: unknown) => Promise<void>) { lifecycle.set(event, handler); },
		sendMessage(message: { content: string; customType: string }, options: object) {
			assert.equal(message.customType, "worklist-notification");
			assert.deepEqual(options, { triggerTurn: true, deliverAs: "steer" });
			notices.push(message.content);
		},
	} as unknown as ExtensionAPI);
	return {
		events, notices,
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
	await a.start(); await b.start();
	assert.deepEqual(a.summary(), { open: 0, items: [] });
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
	assert.deepEqual(b.summary(), { open: 1, items: [{ id: "2", subject: "Read report", state: "pending" }] });
	assert.equal(b.notices.length, 1);
	await b.stop();
	assert.equal(b.summary(), undefined);
	await b.start();
	await tick();
	assert.equal(b.notices.length, 1);
	await b.call("TaskUpdate", { taskId: 2, status: "completed", result: "Checks passed" });
	assert.deepEqual(b.summary(), { open: 0, items: [] });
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
