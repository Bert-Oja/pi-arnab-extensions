import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import type { Registration, Resolver } from "../src/identity.ts";
import { LocalWorklist } from "../src/worklist.ts";
import { BRIEF_INLINE_MAX } from "../src/notifications.ts";

function fixture(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "worklist-"));
	const path = join(root, "worklist.db");
	const handles: LocalWorklist[] = [];
	const peers = new Map<string, Registration>();
	const register = (sessionId: string, name: string, agentId = randomUUID() as string) => {
		const entry: Registration = { agentId, sessionId, name, status: "active" };
		peers.set(agentId, entry);
		return entry;
	};
	const session = (id: string, team = false) => {
		const resolve: Resolver = async (ids) => ({
			self: [...peers.values()].find((p) => p.sessionId === id) ?? null,
			agents: [...peers.values()].filter((p) => ids.includes(p.agentId)),
		});
		const handle = new LocalWorklist(path, id, team ? resolve : undefined);
		handles.push(handle);
		return handle;
	};
	t.after(() => {
		for (const handle of handles) handle.close();
		rmSync(root, { recursive: true, force: true });
	});
	return { path, session, register };
}
async function notices(owner: LocalWorklist) {
	const bodies: string[] = [];
	await owner.drain((_id, body) => bodies.push(body));
	return bodies;
}

test("Console totals partition all open tasks, including blocked work beyond the first 20", async (t) => {
	const { session } = fixture(t);
	const owner = session("owner"), peer = session("peer");
	await peer.create({ subject: "First check" });
	await peer.create({ subject: "Second check" });
	for (let i = 0; i < 22; i++) await owner.create({ subject: `Item ${i}` });
	await owner.update({ taskId: 3, status: "in_progress" });
	await owner.update({ taskId: 4, status: "in_progress", addBlockedBy: [1, 2] });
	const before = owner.summary();
	assert.equal(before.open, 22);
	assert.equal(before.items.length, 20);
	assert.deepEqual(before.breakdown, { inProgress: 1, pending: 20, blocked: 1 });
	await owner.update({ taskId: 24, addBlockedBy: [1] });
	assert.deepEqual(owner.summary().items, before.items);
	assert.deepEqual(owner.summary().breakdown, { inProgress: 1, pending: 19, blocked: 2 });
	await peer.update({ taskId: 1, status: "completed" });
	assert.deepEqual(owner.summary().breakdown, before.breakdown);
	await peer.update({ taskId: 2, status: "completed" });
	assert.deepEqual(owner.summary().breakdown, { inProgress: 2, pending: 20, blocked: 0 });
});

test("Console details show current open prerequisites and bound private metadata", async (t) => {
	const { register, session } = fixture(t);
	const a = register("private-viewed", "Viewed"), b = register("private-peer", "Peer");
	const viewed = session(a.sessionId, true), peer = session(b.sessionId, true);
	const other = await peer.create({ subject: "Review deployment" });
	const mine = await viewed.create({ subject: "Automation test" });
	await viewed.update({ taskId: mine.id, status: "cancelled" });
	const complete = await peer.create({ subject: "Done check" });
	await peer.update({ taskId: complete.id, status: "completed" });
	const task = await peer.create({ subject: "Prepare notes", description: "First line\nSecond line", assignee: a.agentId, blockedBy: [other.id, mine.id, complete.id] });
	const detail = viewed.summary().details?.[0];
	assert.deepEqual(detail, {
		id: String(task.id), createdAt: (await viewed.get(task.id)).createdAt, description: "First line\nSecond line", creator: b.agentId,
		waiting: [{ id: String(other.id), subject: "Review deployment", state: "pending", assignee: b.agentId },
			{ id: String(mine.id), subject: "Automation test", state: "cancelled", assignee: "self" }],
	});
	assert.doesNotMatch(JSON.stringify(viewed.summary()), /private-viewed|private-peer/);
});

test("Console uses the recorded legacy update, not the migration time", async (t) => {
	const { path, session } = fixture(t);
	const owner = session("import-fixture");
	const { id } = await owner.create({ subject: "Imported fixture" });
	const createdAt = "2026-01-01T10:00:00.000Z", updatedAt = "2026-01-02T10:00:00.000Z";
	const creator = randomUUID();
	const db = new DatabaseSync(path);
	try {
		db.prepare("UPDATE tasks SET created_at = ?, creator = ? WHERE id = ?").run(createdAt, creator, id);
		db.prepare("UPDATE events SET kind = 'imported', at = ?, data = ? WHERE task = ?")
			.run("2026-01-03T10:00:00.000Z", JSON.stringify({ legacyUpdatedAt: updatedAt }), id);
	} finally { db.close(); }
	assert.deepEqual(owner.summary().details, [{ id: String(id), createdAt, updatedAt, creator, creatorInferred: true }]);
});

test("anyone may change prerequisites of open work; the waiting and blocking assignees hear once and the actor never does", async (t) => {
	const { session } = fixture(t);
	const a = session("alpha"), b = session("bravo"), c = session("charlie");
	await a.create({ subject: "A one" });
	await a.create({ subject: "A two" });
	await b.create({ subject: "Waiting" });
	await c.create({ subject: "C one" });
	await notices(a); await notices(b); await notices(c);

	// A third agent adds two prerequisites: the waiting assignee hears once, the blocker (the actor) not at all.
	await a.update({ taskId: 3, addBlockedBy: [1, 2] });
	const added = await notices(b);
	assert.equal(added.length, 1);
	assert.match(added[0]!, /Another session changed the prerequisites of T#3.*Added: T#1 — A one; T#2 — A two\..*Blocked by T#1, T#2/s);
	assert.deepEqual([await notices(a), await notices(c)], [[], []]);
	assert.deepEqual((await b.get(3)).blockedBy, [1, 2]);

	// A bystander adds a third: the waiting assignee hears; the owners of T#1 and T#2 are not part of this change.
	await c.update({ taskId: 3, addBlockedBy: [4] });
	assert.equal((await notices(b)).length, 1);
	assert.deepEqual([await notices(a), await notices(c)], [[], []]);
	// The prerequisite's own assignee hears when work waits on it and when it stops.
	await b.update({ taskId: 3, removeBlockedBy: [1] });
	const removed = await notices(a);
	assert.equal(removed.length, 1);
	assert.match(removed[0]!, /Another session removed T#1 — A one from the prerequisites of T#3/);
	assert.doesNotMatch(removed[0]!, /T#2/);
	assert.deepEqual(await notices(b), [], "the actor is silent");
	const made = await b.create({ subject: "Needs C", blockedBy: [4] });
	const created = await notices(c);
	assert.equal(created.length, 1);
	assert.match(created[0]!, new RegExp(`Another session made T#${made.id} — Needs C wait on your T#4`));
	assert.deepEqual(await notices(b), []);

	// One person who is both waiting and blocking hears once, without a second paragraph.
	await b.create({ subject: "B base" });
	await b.create({ subject: "B top" });
	await notices(b);
	await c.update({ taskId: 7, addBlockedBy: [6] });
	const both = await notices(b);
	assert.equal(both.length, 1);
	assert.doesNotMatch(both[0]!, /wait on your/);
	// Nobody hears about work the actor owns on both sides.
	await a.create({ subject: "A base" });
	await a.update({ taskId: 8, addBlockedBy: [1] });
	await a.create({ subject: "A top", blockedBy: [8] });
	assert.deepEqual([await notices(a), await notices(b), await notices(c)], [[], [], []]);

	// Clearing the last prerequisite for someone else says so, in the same notice; closed work and mixed edits are refused.
	await c.create({ subject: "C waits", blockedBy: [2] });
	await notices(a);
	await notices(c);
	await a.update({ taskId: 10, removeBlockedBy: [2] });
	const ready = await notices(c);
	assert.equal(ready.length, 1);
	assert.match(ready[0]!, /Removed: T#2.*\n\nT#10 — C waits is ready/s);
	assert.deepEqual(await notices(a), []);
	await c.update({ taskId: 10, status: "completed" });
	await assert.rejects(a.update({ taskId: 10, addBlockedBy: [1] }), /Only the assignee/);
	await assert.rejects(a.update({ taskId: 3, addBlockedBy: [1], assignee: "self" }), /separately/);
	await assert.rejects(a.update({ taskId: 3, addBlockedBy: [1], description: "x" }), /separately/);
	await assert.rejects(a.update({ taskId: 3, status: "completed" }), /separately/);
	assert.deepEqual((await b.get(3)).blockedBy, [2, 4]);
});

test("prerequisite notices name registered agents and skip the one who made the change", async (t) => {
	const { session, register } = fixture(t);
	const lead = register("secret-lead", "Lead"), worker = register("secret-worker", "Reviewer"), peer = register("secret-peer", "Planner");
	const a = session(lead.sessionId, true), b = session(worker.sessionId, true), c = session(peer.sessionId, true);
	await Promise.all([a.refreshIdentity(), b.refreshIdentity(), c.refreshIdentity()]);
	await a.create({ subject: "Plan", assignee: peer.agentId });
	await a.create({ subject: "Review", assignee: worker.agentId });
	await notices(a); await notices(b); await notices(c);
	await a.update({ taskId: 2, addBlockedBy: [1] });
	assert.match((await notices(b))[0]!, /Lead changed the prerequisites of T#2.*Added: T#1 — Plan/);
	assert.match((await notices(c))[0]!, /Lead made T#2 — Review wait on your T#1 — Plan/);
	assert.deepEqual(await notices(a), []);
	assert.doesNotMatch(JSON.stringify(await b.get(2, true)), /secret-/);
});

test("standalone default lists and Console snapshots are personal/open; closed history survives reopen and resume", async (t) => {
	const { session } = fixture(t);
	const alice = session("private-a"), bob = session("private-b");
	assert.deepEqual(await alice.create({ subject: "First" }), { id: 1 });
	await bob.create({ subject: "Second" });
	await alice.create({ subject: "Third" });
	await alice.update({ taskId: 1, status: "in_progress" });
	await alice.update({ taskId: 1, status: "completed", result: "Done" });
	assert.deepEqual(await alice.list(), { tasks: [{ id: 3, subject: "Third", status: "pending" }] });
	assert.deepEqual(alice.summary(), { open: 1, breakdown: { inProgress: 0, pending: 1, blocked: 0 }, items: [{ id: "3", subject: "Third", state: "pending" }], details: [{ id: "3", createdAt: (await alice.get(3)).createdAt }] });
	assert.equal((await bob.get(1)).result, "Done");
	assert.equal((await alice.list({ status: "completed" })).tasks.length, 1);
	assert.equal((await bob.list({ assignee: "all", status: "all" })).tasks.length, 3);
	alice.close();
	const resumed = session("private-a");
	await resumed.update({ taskId: 1, status: "pending" });
	await resumed.update({ taskId: 1, status: "cancelled" });
	const detail = await resumed.get(1, true);
	assert.ok(detail.startedAt && detail.cancelledAt && !detail.completedAt && !detail.result);
	assert.deepEqual(detail.history?.map((e) => e.kind), ["created", "in_progress", "completed", "reopened", "cancelled"]);
	assert.equal(detail.history?.[2]?.result, "Done");
	assert.doesNotMatch(JSON.stringify(detail), /private-a/);
	assert.deepEqual(await notices(resumed), []);
});

test("a team registration follows its agent; old sessions, unrelated registrations and forks do not take over", async (t) => {
	const { register, session } = fixture(t);
	const firstId = randomUUID(), nextId = randomUUID();
	const original = session(firstId, true);
	await original.create({ subject: "Before joining" });
	const first = register(firstId, "Lead");
	assert.equal((await original.get(1)).createdBy.agentId, first.agentId);
	assert.equal((await session(firstId).list()).tasks.length, 1, "optional plugin can be disabled");
	const fork = session(nextId, true);
	assert.deepEqual(await fork.list(), { tasks: [] });
	register(nextId, "Lead renamed", first.agentId);
	assert.equal((await fork.list()).tasks.length, 1);
	assert.equal((await session(firstId).list()).tasks.length, 0);
	register(firstId, "Different registration");
	await assert.rejects(original.update({ taskId: 1, subject: "Wrong" }), /Only the assignee/);
	await fork.update({ taskId: 1, status: "completed" });
	const current = await fork.get(1, true);
	assert.equal(current.assignee.name, "Lead renamed");
	assert.equal(current.completedBy?.agentId, first.agentId);
	assert.deepEqual(current.history?.[0]?.actor, { agentId: first.agentId, name: "Lead", isSelf: true });
	assert.deepEqual(current.history?.[0]?.assignee, current.history?.[0]?.actor);
	assert.doesNotMatch(JSON.stringify(current), new RegExp(`${firstId}|${nextId}`));
});

test("a delayed registry lookup cannot reclaim a team binding from a newer session", async (t) => {
	const { path, register, session } = fixture(t);
	const first = register("old", "Lead");
	await session("old", true).create({ subject: "Owned by Lead" });
	let release!: () => void;
	const waiting = new Promise<void>((resolve) => { release = resolve; });
	const stale = new LocalWorklist(path, "old", async () => {
		await waiting;
		return { self: first, agents: [] };
	});
	try {
		const delayed = stale.update({ taskId: 1, status: "completed" });
		register("new", "Lead", first.agentId);
		const current = session("new", true);
		await current.refreshIdentity();
		release();
		await assert.rejects(delayed, /identity changed/);
		assert.equal(current.summary().open, 1);
		assert.equal(stale.summary().open, 0);
	} finally { stale.close(); }
});

test("assignment notices carry the description whole, or point to TaskGet when it is too long", async (t) => {
	const { session, register } = fixture(t);
	const lead = register("brief-lead", "Lead");
	const worker = register("brief-worker", "Worker");
	const other = register("brief-other", "Other");
	const a = session(lead.sessionId, true), b = session(worker.sessionId, true), c = session(other.sessionId, true);
	await b.refreshIdentity(); await c.refreshIdentity();
	const brief = "Check the March export.\n\nDone when every row has a region. Results go to out/regions.json.";
	await a.create({ subject: "Fill regions", description: `  ${brief}\n`, assignee: worker.agentId });
	assert.deepEqual(await notices(b), [`Lead assigned you T#1 — Fill regions.\nDescription:\n${brief}`]);

	await a.create({ subject: "No brief", assignee: worker.agentId });
	assert.deepEqual(await notices(b), ["Lead assigned you T#2 — No brief."]);

	const exact = "x".repeat(BRIEF_INLINE_MAX);
	await a.create({ subject: "At the limit", description: exact, assignee: worker.agentId });
	assert.equal((await notices(b))[0], `Lead assigned you T#3 — At the limit.\nDescription:\n${exact}`);

	await a.create({ subject: "Long brief", description: "y".repeat(BRIEF_INLINE_MAX + 1), blockedBy: [1], assignee: worker.agentId });
	assert.deepEqual(await notices(b), ["Lead assigned you T#4 — Long brief. Blocked by T#1.\nThe description is 4,001 characters, too long to include here. Read it with TaskGet T#4 before starting."]);

	// A handoff by the assignee carries the updated description in the same call.
	await b.update({ taskId: 1, description: "Now only rows from April.", assignee: other.agentId });
	assert.deepEqual(await notices(c), ["Worker assigned you T#1 — Fill regions.\nDescription:\nNow only rows from April."]);
	assert.deepEqual(await notices(b), []);
});

test("apply permissions against the pre-update owner, preserve results, and notify on reassignment", async (t) => {
	const { session, register } = fixture(t);
	const lead = register("secret-lead", "Lead");
	const worker = register("secret-worker", "Reviewer");
	worker.alias = "Desk";
	const a = session(lead.sessionId, true), b = session(worker.sessionId, true), c = session("secret-third");
	await b.refreshIdentity();
	await a.create({ subject: "Validate", assignee: worker.agentId });
	assert.match((await notices(b))[0]!, /Lead assigned you T#1/);
	assert.deepEqual(await notices(b), []);
	await assert.rejects(a.update({ taskId: 1, subject: "Illicit edit" }), /Only the assignee/);
	await assert.rejects(c.update({ taskId: 1, assignee: "self", status: "completed" }), /separately/);
	for (const status of ["cancelled", "completed"] as const) {
		await assert.rejects(b.update({ taskId: 1, status, result: "  " }), /Include a result/);
	}
	await b.update({ taskId: 1, description: "desk review" });
	await b.update({ taskId: 1, status: "completed", result: "Verified" });
	const detail = await b.get(1, true);
	assert.equal(detail.completedBy?.alias, "Desk");
	assert.equal(detail.description, "desk review");
	assert.doesNotMatch(JSON.stringify(detail), /secret-/);
	assert.match((await notices(a))[0]!, /Reviewer completed T#1.*\nVerified/);
	await b.update({ taskId: 1, status: "pending" });
	await c.update({ taskId: 1, assignee: "self" });
	assert.match((await notices(b))[0]!, /no longer yours/);
	assert.deepEqual(await notices(c), []);
	await c.update({ taskId: 1, status: "cancelled", result: "No longer needed" });
	assert.match((await notices(a))[0]!, /cancelled.*\nNo longer needed/);
	assert.equal((await a.list({ createdBy: "self", status: "cancelled", assignee: "all" })).tasks.length, 1);
});

test("dependencies are atomic, derived and cross-agent; only the last completed prerequisite releases work", async (t) => {
	const { session } = fixture(t);
	const a = session("alpha"), b = session("bravo");
	await a.create({ subject: "One" });
	await a.create({ subject: "Two" });
	await b.create({ subject: "Both", blockedBy: [1, 2] });
	await b.update({ taskId: 3, status: "in_progress" });
	assert.deepEqual((await b.list({ status: "blocked" })).tasks[0]?.unresolvedBlockers, [1, 2]);
	assert.equal((await b.list({ status: "in_progress" })).tasks.length, 1);
	assert.deepEqual((await a.get(2)).blocks, [3]);
	await assert.rejects(a.update({ taskId: 1, addBlockedBy: [2, 3] }), /cycle/);
	assert.equal((await a.get(1)).blockedBy, undefined, "partial changes rolled back");
	await assert.rejects(a.create({ subject: "Missing", blockedBy: [888] }), /does not exist/);
	await a.update({ taskId: 1, status: "completed" });
	assert.deepEqual(await notices(b), []);
	await a.update({ taskId: 2, status: "cancelled" });
	assert.match((await notices(b))[0]!, /cancelled/);
	assert.deepEqual((await b.get(3)).unresolvedBlockers, [2]);
	await a.update({ taskId: 2, status: "pending" });
	assert.deepEqual(await notices(b), [], "a cancelled prerequisite never stopped blocking work");
	await a.update({ taskId: 2, status: "completed" });
	await a.update({ taskId: 2, status: "completed" });
	assert.equal((await notices(b)).length, 1);
	assert.equal((await b.get(3)).status, "in_progress");
	await a.update({ taskId: 1, status: "pending" });
	assert.match((await notices(b))[0]!, /reopened/);
	await a.update({ taskId: 1, status: "completed" });
	assert.match((await notices(b))[0]!, /ready/);
	await b.create({ subject: "Already ready", blockedBy: [1] });
	assert.deepEqual(await notices(b), [], "the agent who attached a finished prerequisite to its own task needs no notice");
	await b.update({ taskId: 4, addBlockedBy: [1] });
	assert.deepEqual(await notices(b), []);
	await b.update({ taskId: 4, addBlockedBy: [3] });
	await b.update({ taskId: 4, status: "completed" });
	assert.equal((await b.get(4)).status, "completed", "can close blocked work");
});

test("another handle recovers mail after a crashed dispatcher's lease expires, but not before", async (t) => {
	const { path, register, session } = fixture(t);
	const peer = register("recipient", "Owner");
	const receiver = session("recipient", true);
	await receiver.refreshIdentity();
	await session("creator", true).create({ subject: "Recovery", assignee: peer.agentId });
	const db = new DatabaseSync(path);
	try {
		db.prepare("UPDATE notices SET lease = 'crashed', lease_until = ?").run(Date.now() + 30_000);
		assert.deepEqual(await notices(receiver), []);
		db.exec("UPDATE notices SET lease_until = 0");
		const simultaneous = await Promise.all([notices(receiver), notices(session("recipient", true))]);
		assert.equal(simultaneous.flat().length, 1);
		assert.match(simultaneous.flat()[0]!, /Recovery/);
	} finally { db.close(); }
});

test("coalesced notices survive dispatch failure and recipient movement", async (t) => {
	const { register, session } = fixture(t);
	const lead = register("first", "Lead"), peer = register("second", "Peer");
	const a = session(lead.sessionId, true), b = session(peer.sessionId, true);
	await a.create({ subject: "Build", assignee: peer.agentId });
	await a.create({ subject: "Review", blockedBy: [1] });
	await b.update({ taskId: 1, status: "completed", result: "OK" });
	await assert.rejects(a.drain(() => { throw new Error("not ready"); }), /not ready/);
	register("next", "Lead", lead.agentId);
	assert.deepEqual(await notices(a), [], "old session rechecks identity before dispatch");
	const next = session("next", true);
	await next.refreshIdentity();
	const delivered = await notices(next);
	assert.equal(delivered.length, 1);
	assert.match(delivered[0]!, /completed T#1.*\nOK[\s\S]+T#2.*ready/);
	assert.deepEqual(await notices(next), []);
});

test("pagination uses task IDs; text and filter queries intersect without exposing standalone keys", async (t) => {
	const { register, session } = fixture(t);
	const a = register("private-id", "Lead"), b = register("other-id", "Other");
	const owner = session(a.sessionId, true);
	for (const subject of ["First", "Second", "Third"]) await owner.create({ subject, description: "A benchmark" });
	const options = { limit: 2, query: "^first|benchMARK$", assignee: [b.agentId, a.agentId], createdBy: [a.agentId] };
	const first = await owner.list(options);
	assert.equal(first.tasks.length, 2);
	assert.doesNotMatch(JSON.stringify(first), /private-id/);
	await owner.update({ taskId: 1, status: "completed" });
	const second = await owner.list({ ...options, cursor: first.cursor! });
	assert.deepEqual(second.tasks.map((item) => item.id), [3]);
	assert.equal(second.cursor, undefined);
	await assert.rejects(owner.list({ query: "[" }), /Invalid regular expression/);
});

test("concurrent independent writers allocate one sequence and cannot race a cycle into the graph", async (t) => {
	const { path, session } = fixture(t);
	const local = session("one");
	await local.create({ subject: "One" });
	await local.create({ subject: "Two" });
	const run = (id: number) => new Promise<string>((resolve, reject) => {
		const worker = new Worker(`
			const { parentPort, workerData } = require('node:worker_threads');
			import(workerData.module).then(async ({ LocalWorklist }) => {
				const list = new LocalWorklist(workerData.path, 'one');
				try {
					for (let i = 0; i < 10; i++) await list.create({ subject: 'Worker ' + i });
					await list.update({ taskId: workerData.id, addBlockedBy: [3 - workerData.id] });
					parentPort.postMessage('ok');
				} catch (e) { parentPort.postMessage(e.message); }
				finally { list.close(); }
			});`, { eval: true, workerData: { path, id, module: new URL("../src/worklist.ts", import.meta.url).href } });
		worker.once("message", resolve);
		worker.once("error", reject);
	});
	const results = await Promise.all([run(1), run(2)]);
	assert.equal(results.filter((result) => result === "ok").length, 1);
	assert.ok(results.some((result) => result.includes("cycle")));
	assert.deepEqual((await local.list()).tasks.map((item) => item.id), Array.from({ length: 22 }, (_, i) => i + 1));
	assert.equal(local.summary().open, 22);
	assert.equal(local.summary().items.length, 20);
});
