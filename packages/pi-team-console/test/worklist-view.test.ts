import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import { parseSearch } from "../src/hub/worklist-view.ts";
import { openDatabase } from "../../pi-worklist/src/database.ts";
import { KEY, KEY2, fixture, login } from "./helpers.ts";
import type { Fixture } from "./helpers.ts";

// KEY is the lead (team ml), KEY2 is ops. RETIRED is registered nowhere. Johnny may not see team ml.
const LEAD = "00000000-0000-4000-8000-000000000001", OPS = "00000000-0000-4000-8000-000000000002", RETIRED = "00000000-0000-4000-8000-000000000003";
const JOHNNY_LIMITED = parseAccess({ users: { johnny: { agents: "view", teams: { ml: "none" } } } }, ["arnab", "johnny"]);
const registry = { agents: [
	{ sessionId: KEY, registryId: LEAD, name: "Fixture Lead", cwd: "/fixture/lead", teams: ["ml"], status: "active" as const },
	{ sessionId: KEY2, registryId: OPS, name: "Fixture Ops", cwd: "/fixture/ops", teams: ["ops"], status: "inactive" as const },
] };

/** A disposable worklist built with the real schema. */
function seed(dir: string): string {
	const path = join(dir, "worklist.db");
	const db = openDatabase(path);
	const at = (n: number) => `2026-12-1${n}T10:00:00.000Z`;
	const add = db.prepare(`INSERT INTO tasks(id, subject, description, status, creator, creator_session, created_at, assignee, assignee_session, started_at, closed_by, closed_session, closed_at, result)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
	// id, subject, description, status, assignee, closed result
	const rows: Array<[number, string, string, string, string, string?]> = [
		[1, "Alpha plan", "Uses token=abcdefghijklmnop12345 for the check", "completed", LEAD, "All done"],
		[2, "Review the plan", "", "pending", OPS],
		[3, "Ship the build", "Needs the review", "in_progress", LEAD],
		[4, "Wait for 50% review", "Mind the under_score", "pending", OPS],
		[5, "Abandoned idea", "", "cancelled", LEAD],
		[6, "Retired agent work", "", "pending", RETIRED],
		[7, "Standalone session work", "", "pending", `@${KEY2}`],
	];
	rows.forEach(([id, subject, description, status, assignee, result], index) => {
		const closed = status === "completed" || status === "cancelled";
		add.run(id, subject, description, status, LEAD, "s-creator", at(index), assignee, "s-assignee", status === "pending" ? null : at(index), closed ? assignee : null, closed ? "s-closer" : null, closed ? at(index) : null, result ?? null);
	});
	const link = db.prepare("INSERT INTO dependencies(task, prerequisite) VALUES (?,?)");
	for (const [task, prerequisite] of [[2, 1], [3, 4], [6, 3]] as const) link.run(task, prerequisite);
	db.prepare("INSERT INTO bindings(session, agent, name, since, through_event) VALUES ('s-old', ?, 'Retired Bot', ?, 0)").run(RETIRED, at(0));
	db.close();
	return path;
}

async function setup(access?: ReturnType<typeof parseAccess>) {
	const dir = await (await import("node:fs/promises")).mkdtemp(join((await import("node:os")).tmpdir(), "wlv-"));
	const worklistPath = seed(dir);
	const fx = await fixture(undefined, registry, { worklistPath, ...(access ? { access } : {}) });
	return { fx, worklistPath, arnab: (await login(fx, "arnab")).cookie!, johnny: (await login(fx, "johnny")).cookie! };
}
const get = (fx: Fixture, cookie: string, path: string) => fetch(`${fx.base}/api/worklist/tasks${path}`, { headers: { Cookie: cookie } });
const ids = (body: { tasks: Array<{ id: number }> }) => body.tasks.map((task) => task.id);
const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("a search is a task number when it looks like one, and text otherwise", () => {
	for (const typed of ["1092", " #1092 ", "T#1092", "t# 1092"]) assert.deepEqual(parseSearch(typed), { id: 1092 }, typed);
	for (const typed of ["fix 1092", "0", "1092a", "T1092x"]) assert.deepEqual(parseSearch(typed), { text: typed }, typed);
	assert.deepEqual(parseSearch("   "), {});
	assert.equal(parseSearch("x".repeat(500)).text?.length, 100);
});

test("signed-out requests are refused and a missing worklist is reported without a stack", async () => {
	const fx = await fixture(undefined, registry, { worklistPath: join((await import("node:os")).tmpdir(), "no-such-worklist", "worklist.db") });
	try {
		assert.equal((await get(fx, "", "")).status, 401);
		assert.equal((await get(fx, "", "/1")).status, 401);
		const cookie = (await login(fx, "arnab")).cookie!;
		const missing = await get(fx, cookie, "");
		assert.equal(missing.status, 503);
		assert.deepEqual(await missing.json(), { error: "The worklist is not available on this host." });
	} finally {
		await fx.cleanup();
	}
});

test("the list shows every status newest first, with counts, a cursor, and filters that combine", async () => {
	const { fx, worklistPath, arnab } = await setup();
	const before = digest(worklistPath);
	try {
		const all = await (await get(fx, arnab, "")).json();
		assert.equal((await get(fx, arnab, "")).headers.get("cache-control"), "no-store");
		assert.deepEqual(ids(all), [7, 6, 5, 4, 3, 2, 1]);
		assert.deepEqual(all.counts, { all: 7, open: 5, blocked: 2, pending: 4, in_progress: 1, completed: 1, cancelled: 1 });
		assert.deepEqual(all.tasks.filter((task: { blocked: boolean }) => task.blocked).map((task: { id: number }) => task.id), [6, 3]);
		assert.deepEqual(all.owners, [{ id: LEAD, name: "Fixture Lead", count: 3 }, { id: OPS, name: "Fixture Ops", count: 2 }, { id: RETIRED, name: "Retired Bot", count: 1 }]);
		assert.equal(all.tasks.find((task: { id: number }) => task.id === 7).assignee, "Unregistered session");
		assert.doesNotMatch(JSON.stringify(all), new RegExp(`${KEY}|${KEY2}|s-assignee|s-creator`), "no session ids");
		const first = await (await get(fx, arnab, "?limit=3")).json();
		assert.deepEqual(ids(first), [7, 6, 5]);
		assert.equal(first.next, 5);
		assert.deepEqual(ids(await (await get(fx, arnab, `?limit=3&before=${first.next}`)).json()), [4, 3, 2]);
		assert.deepEqual(ids(await (await get(fx, arnab, "?status=open")).json()), [7, 6, 4, 3, 2]);
		assert.deepEqual(ids(await (await get(fx, arnab, "?status=blocked")).json()), [6, 3]);
		assert.deepEqual(ids(await (await get(fx, arnab, "?status=completed")).json()), [1]);
		assert.deepEqual(ids(await (await get(fx, arnab, "?status=cancelled")).json()), [5]);
		assert.deepEqual(ids(await (await get(fx, arnab, `?status=open&owner=${OPS}`)).json()), [4, 2]);
		const filtered = await (await get(fx, arnab, `?owner=${LEAD}`)).json();
		assert.deepEqual(ids(filtered), [5, 3, 1]);
		assert.equal(filtered.counts.all, 3, "counts follow the other filters");
		assert.equal(filtered.owners.length, 3, "the agent filter still lists everyone");
		assert.deepEqual((await (await get(fx, arnab, "?owner=not-an-id")).json()).tasks, []);
		for (const bad of ["?status=bogus", "?before=abc", "?before=0"]) assert.equal((await get(fx, arnab, bad)).status, 400, bad);
		assert.equal(digest(worklistPath), before, "browsing never writes");
	} finally {
		await fx.cleanup();
	}
});

test("search finds a task by number in any form, and by text without wildcards or case", async () => {
	const { fx, arnab } = await setup();
	try {
		for (const q of ["1", "%231", "T%231"]) assert.deepEqual(ids(await (await get(fx, arnab, `?q=${q}`)).json()), [1], q);
		assert.deepEqual(ids(await (await get(fx, arnab, "?q=%234&status=completed&owner=" + LEAD)).json()), [4], "a number means that task whatever else is selected");
		assert.deepEqual(ids(await (await get(fx, arnab, "?q=REVIEW")).json()), [4, 3, 2], "subject or description, any case");
		assert.deepEqual(ids(await (await get(fx, arnab, "?q=50%25")).json()), [4], "a percent sign is not a wildcard");
		assert.deepEqual(ids(await (await get(fx, arnab, "?q=under_score")).json()), [4]);
		assert.deepEqual(ids(await (await get(fx, arnab, "?q=u_der")).json()), [], "an underscore is not a wildcard");
		assert.deepEqual(ids(await (await get(fx, arnab, "?q=review&status=completed")).json()), []);
		assert.deepEqual(ids(await (await get(fx, arnab, "?q=9999")).json()), []);
	} finally {
		await fx.cleanup();
	}
});

test("a task shows its prerequisites and dependents as links, scrubs secrets, and never reports a missing task differently from a hidden one", async () => {
	const { fx, arnab } = await setup();
	try {
		const done = await (await get(fx, arnab, "/1")).json();
		assert.equal(done.result, "All done");
		assert.equal(done.createdBy, "Fixture Lead");
		assert.equal(done.closedBy, "Fixture Lead");
		assert.match(done.description, /token=\*\*\*/);
		assert.doesNotMatch(JSON.stringify(done), /abcdefghijklmnop12345/);
		assert.deepEqual(done.blocks.map((link: { id: number }) => link.id), [2]);
		const shipping = await (await get(fx, arnab, "/3")).json();
		assert.equal(shipping.blocked, true);
		assert.deepEqual(shipping.blockedBy, [{ id: 4, subject: "Wait for 50% review", status: "pending", blocked: false, holdsBack: true, assignee: "Fixture Ops" }]);
		assert.deepEqual(shipping.blocks.map((link: { id: number }) => link.id), [6]);
		assert.equal(shipping.blocks[0].holdsBack, undefined, "holding back describes prerequisites only");
		const review = await (await get(fx, arnab, "/2")).json();
		assert.equal(review.blocked, false, "a completed prerequisite no longer blocks");
		assert.deepEqual(review.blockedBy.map((link: { id: number; holdsBack: boolean }) => [link.id, link.holdsBack]), [[1, false]]);
		for (const id of ["999", "0", "-1", "abc", "1.5", "12345678901234567890"]) assert.equal((await get(fx, arnab, `/${id}`)).status, 404, id);
	} finally {
		await fx.cleanup();
	}
});

test("a viewer sees only the tasks of agents they may see, and links to the others carry only a number", async () => {
	const { fx, johnny, arnab } = await setup(JOHNNY_LIMITED);
	try {
		const list = await (await get(fx, johnny, "")).json();
		assert.deepEqual(ids(list), [7, 4, 2], "the lead's tasks and the retired agent's are hidden from him");
		assert.deepEqual(list.counts, { all: 3, open: 3, blocked: 0, pending: 3, in_progress: 0, completed: 0, cancelled: 0 });
		assert.deepEqual(list.owners, [{ id: OPS, name: "Fixture Ops", count: 2 }]);
		assert.doesNotMatch(JSON.stringify(list), /Fixture Lead|Retired Bot|Alpha plan|Ship the build|Abandoned/);
		assert.deepEqual(ids(await (await get(fx, johnny, `?owner=${LEAD}`)).json()), []);
		assert.deepEqual(ids(await (await get(fx, johnny, "?q=alpha")).json()), []);
		assert.deepEqual(ids(await (await get(fx, johnny, "?q=%231")).json()), [], "a hidden task cannot be found by number");
		for (const hidden of [1, 3, 5, 6, 999]) assert.equal((await get(fx, johnny, `/${hidden}`)).status, 404, `T#${hidden}`);
		const review = await (await get(fx, johnny, "/2")).json();
		assert.deepEqual(review.blockedBy, [{ id: 1 }], "the title, status and owner of a hidden prerequisite are not disclosed");
		assert.equal(review.createdBy, undefined, "nor the name of a creator he cannot see");
		const ops = await (await get(fx, johnny, "/4")).json();
		assert.deepEqual(ops.blocks, [{ id: 3 }]);
		assert.deepEqual(ids(await (await get(fx, arnab, "")).json()), [7, 6, 5, 4, 3, 2, 1], "Arnab has no team rule that could hide an agent");
		assert.equal((await get(fx, arnab, "/6")).status, 200);
	} finally {
		await fx.cleanup();
	}
});

test("access is re-checked on every request, so a change in the rules applies at once", async () => {
	const { fx, johnny } = await setup();
	try {
		assert.deepEqual(ids(await (await get(fx, johnny, "")).json()), [7, 6, 5, 4, 3, 2, 1]);
		const current = (fx.hub as unknown as { options: { config: Record<string, unknown> } }).options.config;
		await fx.hub.reloadConfig({ ...current, access: JOHNNY_LIMITED } as never);
		assert.deepEqual(ids(await (await get(fx, johnny, "")).json()), [7, 4, 2]);
		assert.equal((await get(fx, johnny, "/3")).status, 404);
	} finally {
		await fx.cleanup();
	}
});

test("a retired agent's tasks show for a viewer an explicit rule allows", async () => {
	const access = parseAccess({ users: { johnny: { agents: "view", teams: { ml: "none" }, agent: { [RETIRED]: "view" } } } }, ["arnab", "johnny"]);
	const { fx, johnny } = await setup(access);
	try {
		assert.deepEqual(ids(await (await get(fx, johnny, "")).json()), [7, 6, 4, 2]);
		assert.equal((await (await get(fx, johnny, "/6")).json()).assignee, "Retired Bot");
	} finally {
		await fx.cleanup();
	}
});

test("a database from another version is refused instead of misread", async () => {
	const { fx, worklistPath, arnab } = await setup();
	try {
		const { DatabaseSync } = await import("node:sqlite");
		const db = new DatabaseSync(worklistPath);
		db.exec("PRAGMA user_version = 2");
		db.close();
		const response = await get(fx, arnab, "");
		assert.equal(response.status, 503);
		assert.match((await response.json()).error, /may need an update/);
	} finally {
		await fx.cleanup();
	}
});

const stats = (fx: Fixture, cookie: string, query = "") => fetch(`${fx.base}/api/worklist/stats${query}`, { headers: { Cookie: cookie } });
const on = (body: { days: Array<{ d: string; in_progress: number; pending: number; blocked: number; unknown: number }> }, day: string) => {
	const point = body.days.find((entry) => entry.d === day)!;
	return [point.in_progress, point.pending, point.blocked, point.unknown];
};

test("the chart counts open tasks per day by status, for exactly the tasks the viewer may see", async () => {
	const { fx, worklistPath, arnab, johnny } = await setup(JOHNNY_LIMITED);
	const before = digest(worklistPath);
	try {
		const response = await stats(fx, arnab, "?days=all&tz=UTC");
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		const all = await response.json();
		assert.equal(all.days[0].d, "2026-12-10", "everything the viewer's tasks cover");
		assert.equal(all.days.at(-1).d, all.today);
		assert.deepEqual(on(all, "2026-12-10"), [0, 0, 0, 0], "task 1 closed on the day it opened");
		// By the end of the 16th: 2 (released by the completed task 1), 4 and 7 are pending; 3 waits on 4 and 6 on 3.
		assert.deepEqual(on(all, "2026-12-16"), [0, 3, 2, 0]);
		assert.equal(all.recordedFrom, undefined);
		assert.deepEqual(on(await (await stats(fx, arnab, `?days=all&tz=UTC&owner=${OPS}`)).json(), "2026-12-16"), [0, 2, 0, 0], "one agent's tasks");
		const limited = await (await stats(fx, johnny, "?days=all&tz=UTC")).json();
		assert.deepEqual(on(limited, "2026-12-16"), [0, 3, 0, 0], "his totals leave out the lead's and the retired agent's tasks");
		assert.equal(limited.days[0].d, "2026-12-11", "and so does the first day: his earliest visible task");
		const hidden = await (await stats(fx, johnny, `?days=all&tz=UTC&owner=${LEAD}`)).json();
		assert.ok(hidden.days.every((point: { in_progress: number; pending: number; blocked: number; unknown: number }) => !point.in_progress && !point.pending && !point.blocked && !point.unknown), "a hidden agent's chart is empty");
		assert.doesNotMatch(JSON.stringify(limited), /Fixture Lead|Alpha|Ship the build|Retired Bot|"id"/);
		const week = await (await stats(fx, arnab, "?days=14&tz=Asia/Kolkata")).json();
		assert.equal(week.days.length, 14);
		assert.equal(week.range, 14);
		assert.equal(digest(worklistPath), before, "charting never writes");
	} finally {
		await fx.cleanup();
	}
});

test("the chart refuses what it cannot answer, and needs a signed-in viewer", async () => {
	const { fx, arnab } = await setup();
	try {
		assert.equal((await stats(fx, "", "?days=21")).status, 401);
		for (const bad of ["?days=7", "?days=abc", "?days=-1", "?days=21&tz=Nowhere/Land", `?days=21&tz=${"x".repeat(80)}`]) assert.equal((await stats(fx, arnab, bad)).status, 400, bad);
		assert.deepEqual((await (await stats(fx, arnab, "?days=21&owner=not-an-id")).json()).days, [], "an invalid agent matches nothing");
		const defaults = await (await stats(fx, arnab, "")).json();
		assert.equal(defaults.days.length, 21, "three weeks in UTC unless asked otherwise");
	} finally {
		await fx.cleanup();
	}
});

test("a name on a task carries the sidebar entry to select, and a retired agent says so instead", async () => {
	const { fx, arnab, johnny } = await setup(JOHNNY_LIMITED);
	try {
		const shipping = await (await get(fx, arnab, "/3")).json();
		assert.equal(shipping.assignee, "Fixture Lead");
		assert.equal(shipping.assigneeKey, KEY, "the entry is the session key the sidebar uses, not the team agent id");
		assert.equal(shipping.createdByKey, KEY);
		assert.equal(shipping.assigneeRetired, undefined);
		const retired = await (await get(fx, arnab, "/6")).json();
		assert.equal(retired.assignee, "Retired Bot");
		assert.equal(retired.assigneeRetired, true);
		assert.equal(retired.assigneeKey, undefined, "a retired agent has no entry");
		assert.equal(retired.createdByKey, KEY, "its creator is still reachable");
		assert.equal(retired.createdByRetired, undefined);
		const done = await (await get(fx, arnab, "/1")).json();
		assert.equal(done.closedByKey, KEY);
		const standalone = await (await get(fx, arnab, "/7")).json();
		assert.equal(standalone.assignee, "Unregistered session");
		assert.equal(standalone.assigneeRetired, undefined, "a session is not a retired team agent");
		const list = await (await get(fx, arnab, "")).json();
		assert.deepEqual(list.tasks.filter((task: { assigneeRetired?: true }) => task.assigneeRetired).map((task: { id: number }) => task.id), [6]);
		assert.equal(shipping.blocks.find((link: { id: number }) => link.id === 6).assigneeRetired, true, "linked tasks say it too");
		assert.equal(shipping.blockedBy.find((link: { id: number }) => link.id === 4).assigneeRetired, undefined);
		// A viewer sees entries only for people he may see.
		const review = await (await get(fx, johnny, "/2")).json();
		assert.equal(review.assignee, "Fixture Ops");
		assert.equal(review.assigneeKey, KEY2);
		assert.equal(review.createdBy, undefined, "he may not see the lead, so neither the name");
		assert.equal(review.createdByKey, undefined, "nor the entry");
		assert.doesNotMatch(JSON.stringify(review), new RegExp(KEY), "the lead's session key is not disclosed");
		assert.equal(JSON.stringify(await (await get(fx, johnny, "")).json()).includes("assigneeRetired"), false, "the retired agent's task is hidden from him");
	} finally {
		await fx.cleanup();
	}
});
