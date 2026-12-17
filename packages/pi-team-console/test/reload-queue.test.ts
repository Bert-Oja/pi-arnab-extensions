import assert from "node:assert/strict";
import test from "node:test";

import { parseConfig } from "../src/config.ts";
import { ReloadQueue } from "../src/hub/reload-queue.ts";
import type { ReloadAgent } from "../src/protocol.ts";

const target = { key: "first-session", pid: 101, registryId: "first-registration" };

function fixture(t: { after(fn: () => void): void }) {
	let now = 5000;
	const original = {};
	const issued: Array<{ key: string; message: ReloadAgent }> = [];
	const queue = new ReloadQueue({
		now: () => now,
		inspect: (_owner, entry) => ({ bridge: original, dispatch: (message) => issued.push({ key: entry.key, message }) }),
		onChange: () => {},
	});
	t.after(() => queue.close());
	return { queue, original, issued, advance: (milliseconds: number) => { now += milliseconds; queue.step(); } };
}

test("bulk reload grant is opt-in and may list only configured users", () => {
	const users = { operator: { passwordHash: "scrypt$fixture" } };
	assert.equal(parseConfig({ users }).reloadOperators, undefined);
	assert.deepEqual(parseConfig({ users, reloadOperators: ["operator", "operator"] }).reloadOperators, ["operator"]);
	for (const bad of ["operator", ["missing"], [7], null]) {
		assert.throws(() => parseConfig({ users, reloadOperators: bad }), /reloadOperators/);
	}
});

test("queue ignores wrong acknowledgements, serializes attempts, and never retries an unconfirmed reload", (t) => {
	const { queue, original, issued, advance } = fixture(t);
	const second = { ...target, key: "second-session", pid: 102 };
	assert.equal(queue.start("batch", "operator", [target, second]), true);
	assert.equal(queue.status("another-user"), undefined);
	assert.equal(issued.length, 1);
	const { requestId } = issued[0]!.message;
	const ack = { type: "reloadAgentResult", status: "reloaded", requestId } as const;
	queue.reply(target, original, ack); // Same socket is not a reload.
	queue.reply({ ...target, pid: 321 }, {}, ack);
	queue.reply({ ...target, registryId: "replacement" }, {}, ack);
	assert.equal(issued.length, 1, "invalid receipts must not advance to the next target");
	assert.equal(queue.status("operator")?.reloaded, 0);
	assert.equal(queue.status("operator")?.reloading, 1);
	advance(30_000);
	assert.equal(queue.status("operator")?.unconfirmed, 1);
	assert.equal(issued.length, 2);
	assert.equal(issued[1]?.key, second.key);
	queue.reply(target, {}, ack);
	queue.reply(second, {}, { ...ack, requestId: issued[1]!.message.requestId });
	assert.deepEqual(queue.status("operator"), {
		id: "batch", expiresAt: 905000, waiting: 0, reloading: 0, reloaded: 1, skipped: 0, unconfirmed: 1, finished: true,
	});
});

test("local busy replies are retried after a delay; revoked or expired work is not offered", (t) => {
	let now = 0;
	let revoked = false;
	const bridge = {};
	const issued: ReloadAgent[] = [];
	const queue = new ReloadQueue({
		now: () => now,
		inspect: (_owner, entry) => revoked ? "skip" : entry.pid === 101 ? { bridge, dispatch: (message) => issued.push(message) } : { wait: "prompt" },
		onChange: () => {},
	});
	t.after(() => queue.close());
	const second = { ...target, key: "second", pid: 102 };
	assert.ok(queue.start("b1", "operator", [target, second]));
	queue.reply(target, bridge, { type: "reloadAgentResult", requestId: issued[0]!.requestId, status: "busy", blocker: "session-change" });
	assert.equal(queue.status("operator")?.waiting, 2);
	assert.deepEqual(queue.waiting("operator").map(({ reason }) => reason), ["session-change", "prompt"]);
	assert.deepEqual(queue.waiting("other-user"), []);
	assert.equal(issued.length, 1);
	now = 2000;
	queue.step();
	assert.equal(issued.length, 2);
	queue.reply(target, {}, { type: "reloadAgentResult", requestId: issued[1]!.requestId, status: "reloaded" });
	revoked = true;
	queue.step();
	assert.equal(queue.status("operator")?.skipped, 1);
	revoked = false;
	assert.ok(queue.start("b2", "operator", [second]));
	now += 900_000;
	queue.step();
	assert.equal(queue.status("operator")?.skipped, 1);
	assert.equal(issued.length, 2);
});

for (const uncertain of [false, true]) test(`local readiness failures are rate-limited (cached readiness ${uncertain ? "uncertain" : "ready"})`, (t) => {
	let now = 0;
	const bridge = {};
	const issued: ReloadAgent[] = [];
	const queue = new ReloadQueue({
		now: () => now,
		inspect: () => ({ bridge, uncertain, dispatch: (message) => issued.push(message) }),
		onChange: () => {},
	});
	t.after(() => queue.close());
	assert.ok(queue.start("batch", "operator", [target]));
	for (const [index, blocker] of (["draft", "idle-check"] as const).entries()) {
		queue.reply(target, bridge, { type: "reloadAgentResult", status: "busy", blocker, requestId: issued[index]!.requestId });
		now += 9_999;
		queue.step();
		assert.equal(queue.waiting("operator")[0]?.reason, blocker);
		assert.equal(queue.status("operator")?.unconfirmed, 0);
		assert.equal(issued.length, index + 1);
		now++;
		queue.step();
		assert.equal(issued.length, index + 2);
	}
});

test("a busy reply after cancel cannot revive an in-flight offer", (t) => {
	const { queue, original, issued, advance } = fixture(t);
	assert.ok(queue.start("batch", "operator", [target]));
	assert.equal(queue.cancel("batch", "operator"), true);
	queue.reply(target, original, { type: "reloadAgentResult", status: "busy", requestId: issued[0]!.message.requestId });
	assert.equal(queue.status("operator")?.skipped, 1);
	advance(5_000);
	assert.equal(issued.length, 1);
});

test("cancelling drops waiting agents, not a reload already offered", (t) => {
	const { queue, issued } = fixture(t);
	const second = { ...target, key: "second", pid: 102 };
	assert.ok(queue.start("batch", "operator", [target, second]));
	assert.equal(queue.start("other", "other-user", [target]), false);
	assert.equal(queue.cancel("batch", "other-user"), false);
	assert.equal(queue.cancel("batch", "operator"), true);
	assert.equal(queue.status("operator")?.reloading, 1);
	assert.equal(queue.status("operator")?.skipped, 1);
	queue.reply(target, {}, { type: "reloadAgentResult", status: "reloaded", requestId: issued[0]!.message.requestId });
	assert.equal(queue.status("operator")?.finished, true);
	assert.equal(issued.length, 1);
});
