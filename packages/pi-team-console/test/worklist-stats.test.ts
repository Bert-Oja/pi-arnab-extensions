import assert from "node:assert/strict";
import test from "node:test";

import { buildSeries, dayOf, lastDays, startOfDay, timeZoneOk } from "../src/hub/worklist-stats.ts";
import type { StatsEvent, StatsTask } from "../src/hub/worklist-stats.ts";

const at = (day: number, hour = 10) => `2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const task = (id: number, extra: Partial<StatsTask> = {}): StatsTask => ({ id, visible: true, status: "pending", createdAt: at(1), prerequisites: [], ...extra });
const run = (tasks: StatsTask[], events: StatsEvent[], first = 1, last = 6, timeZone = "UTC") =>
	buildSeries({ tasks, events, days: lastDays(`2026-12-${String(last).padStart(2, "0")}`, last - first + 1), timeZone, now: Date.parse("2026-12-06T23:00:00Z") });
const row = (series: ReturnType<typeof run>, day: number) => {
	const point = series.days.find((entry) => entry.d === `2026-12-${String(day).padStart(2, "0")}`)!;
	return [point.in_progress, point.pending, point.blocked, point.unknown];
};

test("days, zones and day starts follow the viewer's calendar", () => {
	assert.deepEqual(lastDays("2026-12-03", 4), ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
	assert.equal(dayOf(Date.parse("2026-12-10T23:30:00Z"), "UTC"), "2026-12-10");
	assert.equal(dayOf(Date.parse("2026-12-10T23:30:00Z"), "Asia/Kolkata"), "2026-12-11");
	assert.equal(dayOf(Date.parse("2026-12-10T02:00:00Z"), "America/Los_Angeles"), "2026-12-09");
	assert.equal(startOfDay("2026-12-11", "Asia/Kolkata"), Date.parse("2026-12-10T18:30:00Z"));
	assert.equal(startOfDay("2026-06-01", "America/New_York"), Date.parse("2026-06-01T04:00:00Z"), "summer time");
	assert.equal(timeZoneOk("Asia/Kolkata"), true);
	for (const bad of ["Nowhere/Land", "", "x".repeat(80)]) assert.equal(timeZoneOk(bad), false, bad);
});

test("a task is pending, then in progress, then gone once closed, and counted at the end of each day", () => {
	const series = run([task(1, { createdAt: at(2), status: "completed", startedAt: at(3), closedAt: at(5) })], [
		{ task: 1, at: at(3), kind: "in_progress" }, { task: 1, at: at(5), kind: "completed" },
	]);
	assert.deepEqual(row(series, 1), [0, 0, 0, 0], "before it existed");
	assert.deepEqual(row(series, 2), [0, 1, 0, 0]);
	assert.deepEqual(row(series, 3), [1, 0, 0, 0]);
	assert.deepEqual(row(series, 4), [1, 0, 0, 0]);
	assert.deepEqual(row(series, 5), [0, 0, 0, 0], "closed during the day, so not open at its end");
	assert.equal(series.recordedFrom, undefined, "no imported tasks, nothing to flag");
});

test("a task waiting on an unfinished prerequisite counts only as blocked, until the prerequisite completes", () => {
	const series = run([
		task(1, { createdAt: at(1), status: "completed", closedAt: at(4) }),
		task(2, { createdAt: at(1), status: "in_progress", startedAt: at(1), prerequisites: [1] }),
		task(3, { createdAt: at(1), status: "pending", prerequisites: [4] }),
		task(4, { createdAt: at(1), status: "cancelled", closedAt: at(2) }),
	], [{ task: 1, at: at(4), kind: "completed" }, { task: 4, at: at(2), kind: "cancelled" }, { task: 2, at: at(1), kind: "in_progress" }]);
	// day 1: tasks 1 (pending), 2 (blocked by 1), 3 (blocked by 4), 4 (pending). 2 and 3 are blocked.
	assert.deepEqual(row(series, 1), [0, 2, 2, 0]);
	// day 2: task 4 cancelled. A cancelled prerequisite never releases task 3.
	assert.deepEqual(row(series, 2), [0, 1, 2, 0]);
	// day 4: task 1 completes, which releases task 2, now in progress.
	assert.deepEqual(row(series, 4), [1, 0, 1, 0]);
});

test("a reopened task is open again from the reopening, and a prerequisite that was reopened blocked in between", () => {
	const series = run([
		task(1, { createdAt: at(1), status: "pending" }),
		task(2, { createdAt: at(1), status: "pending", prerequisites: [1] }),
	], [
		{ task: 1, at: at(2), kind: "completed" }, { task: 1, at: at(4), kind: "reopened" },
	]);
	assert.deepEqual(row(series, 1), [0, 1, 1, 0]);
	assert.deepEqual(row(series, 2), [0, 1, 0, 0], "task 1 is done and released task 2");
	assert.deepEqual(row(series, 3), [0, 1, 0, 0]);
	assert.deepEqual(row(series, 4), [0, 1, 1, 0], "reopened, so it holds task 2 back again");
});

test("imported tasks have no status split before the import, and are closed when the old tracker last touched them", () => {
	const series = run([
		task(1, { createdAt: at(1), status: "completed", imported: { at: at(4), status: "completed", updatedAt: at(3) } }),
		task(2, { createdAt: at(1), status: "in_progress", imported: { at: at(4), status: "in_progress", updatedAt: at(3) } }),
		task(3, { createdAt: at(5), status: "pending" }),
	], []);
	assert.deepEqual(row(series, 2), [0, 0, 0, 2], "both unknown while the old tracker owned them");
	assert.deepEqual(row(series, 3), [0, 0, 0, 1], "task 1 closed at its last update");
	assert.deepEqual(row(series, 4), [1, 0, 0, 0], "from the import on, the status it carried then");
	assert.deepEqual(row(series, 5), [1, 1, 0, 0]);
	assert.equal(series.recordedFrom, "2026-12-04");
	assert.equal(series.firstTask, "2026-12-01");
});

test("tasks the viewer may not see are never counted, though they still hold a visible task back", () => {
	const series = run([
		task(1, { visible: false, createdAt: at(1) }),
		task(2, { createdAt: at(1), status: "pending", prerequisites: [1] }),
		task(3, { visible: false, createdAt: at(1), status: "in_progress", startedAt: at(1) }),
	], []);
	assert.deepEqual(row(series, 1), [0, 0, 1, 0], "only task 2 is counted, and it is blocked");
	assert.equal(JSON.stringify(series).includes('"id"'), false, "no task ids in the answer");
	const nobody = run([task(1, { visible: false })], []);
	assert.deepEqual(row(nobody, 3), [0, 0, 0, 0]);
	assert.equal(nobody.firstTask, undefined);
});

test("a day is the viewer's day: a late evening change lands on the next day east of UTC", () => {
	const events: StatsEvent[] = [{ task: 1, at: "2026-12-03T20:00:00.000Z", kind: "completed" }];
	const tasks = [task(1, { createdAt: at(1), status: "completed", closedAt: "2026-12-03T20:00:00.000Z" })];
	assert.deepEqual(row(run(tasks, events), 3), [0, 0, 0, 0], "in UTC it closed on the 3rd");
	assert.deepEqual(row(run(tasks, events, 1, 6, "Asia/Kolkata"), 3), [0, 1, 0, 0], "in India it closed in the early hours of the 4th");
	assert.deepEqual(row(run(tasks, events, 1, 6, "Asia/Kolkata"), 4), [0, 0, 0, 0]);
});

test("today counts only up to now", () => {
	const series = buildSeries({ tasks: [task(1, { createdAt: "2026-12-06T22:00:00.000Z" }), task(2, { createdAt: "2026-12-06T23:30:00.000Z" })], events: [], days: ["2026-12-06"], timeZone: "UTC", now: Date.parse("2026-12-06T23:00:00Z") });
	assert.deepEqual(row(series, 6), [0, 1, 0, 0]);
});
