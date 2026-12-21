import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { chartHash, chipCount, chipLabel, chipText, DEFAULT_MEMORY, emptyFilters, listParams, memoryHash, parseRoute, readMemory, routeHash, statsParams, stateOf, summaryText } from "../web/tasks-route.js";

const OWNER = "00000000-0000-4000-8000-000000000001";

test("only #/tasks addresses are the Tasks page, with an optional task number and filters", () => {
	assert.equal(parseRoute(""), null);
	assert.equal(parseRoute("#/chat"), null);
	assert.equal(parseRoute("#/tasksmith"), null);
	assert.equal(parseRoute(undefined), null);
	assert.deepEqual(parseRoute("#/tasks"), { filters: emptyFilters() });
	assert.deepEqual(parseRoute("#/tasks/"), { filters: emptyFilters() });
	assert.deepEqual(parseRoute("#/tasks/1092"), { id: 1092, filters: emptyFilters() });
	assert.deepEqual(parseRoute(`#/tasks/7?status=blocked&q=review%20plan&owner=${OWNER.toUpperCase()}`), { id: 7, filters: { status: "blocked", q: "review plan", owner: OWNER } });
	assert.deepEqual(parseRoute("#/tasks?q=T%234"), { filters: { status: "all", q: "T#4", owner: "" } });
});

test("a malformed address never reaches the hub: unknown statuses and owners fall back, a bad number is flagged", () => {
	assert.deepEqual(parseRoute("#/tasks?status=bogus&owner=not-an-id").filters, emptyFilters());
	for (const bad of ["abc", "0", "-3", "1.5", "007", "12345678901234567890"]) assert.equal(parseRoute(`#/tasks/${bad}`)?.id, null, bad);
	assert.equal(parseRoute(`#/tasks?q=${"x".repeat(500)}`)?.filters.q.length, 100);
});

test("an address round-trips and writes only filters that differ from the defaults", () => {
	assert.equal(routeHash(), "#/tasks");
	assert.equal(routeHash(12), "#/tasks/12");
	const filters = { status: "open", q: "50% done & more", owner: OWNER };
	assert.equal(parseRoute(routeHash(12, filters))?.id, 12);
	assert.deepEqual(parseRoute(routeHash(12, filters))?.filters, filters);
	assert.equal(routeHash(null, { ...emptyFilters(), status: "all" }), "#/tasks");
});

test("the request asks only for what is selected, and pages by the last number", () => {
	assert.equal(listParams(emptyFilters(), 0).toString(), "limit=50");
	assert.equal(listParams({ status: "blocked", q: "  a b ", owner: OWNER }, 41).toString(), `limit=50&status=blocked&q=a+b&owner=${OWNER}&before=41`);
});

test("an open task that waits on another reads as blocked; closed tasks never do", () => {
	assert.equal(stateOf({ status: "pending", blocked: true }), "blocked");
	assert.equal(stateOf({ status: "in_progress", blocked: true }), "blocked");
	assert.equal(stateOf({ status: "pending", blocked: false }), "pending");
	assert.equal(stateOf({ status: "completed", blocked: true }), "completed");
	assert.equal(stateOf({ status: "cancelled", blocked: false }), "cancelled");
});

test("the counts and the summary line say what is shown", () => {
	const counts = { all: 41, open: 6, blocked: 2, completed: 30, cancelled: 5 };
	assert.equal(chipText("open", counts), "Open · 6");
	assert.equal(chipText("all", null), "All");
	assert.equal(summaryText(41, counts, emptyFilters()), "41 tasks");
	assert.equal(summaryText(50, { ...counts, all: 120 }, emptyFilters()), "50 of 120 tasks");
	assert.equal(summaryText(1, { ...counts, all: 1 }, emptyFilters()), "1 task");
	assert.equal(summaryText(0, counts, { ...emptyFilters(), q: "x" }), "No tasks match.");
	assert.equal(summaryText(0, { all: 0 }, emptyFilters()), "No tasks yet.");
});

test("the chart has an address of its own, with a period and the list's filters", () => {
	assert.deepEqual(parseRoute("#/tasks/chart"), { filters: emptyFilters(), view: "chart", range: "21" });
	assert.deepEqual(parseRoute("#/tasks/chart?days=90"), { filters: emptyFilters(), view: "chart", range: "90" });
	assert.equal(parseRoute("#/tasks/chart?days=all")?.range, "all");
	for (const bad of ["7", "0", "abc", "-1", "21;drop"]) assert.equal(parseRoute(`#/tasks/chart?days=${bad}`)?.range, "21", bad);
	assert.deepEqual(parseRoute(`#/tasks/chart?days=14&status=open&q=plan&owner=${OWNER}`), { filters: { status: "open", q: "plan", owner: OWNER }, view: "chart", range: "14" });
	assert.equal(parseRoute("#/tasks/chart")?.id, undefined, "the chart is not a task number");
	assert.equal(parseRoute("#/tasks/chartx")?.id, null, "anything else that is not a number is flagged");
});

test("the chart's address round-trips and keeps what the list had selected", () => {
	assert.equal(chartHash(), "#/tasks/chart");
	assert.equal(chartHash(emptyFilters(), "21"), "#/tasks/chart", "the default period is not written");
	assert.equal(chartHash(emptyFilters(), "90"), "#/tasks/chart?days=90");
	assert.equal(chartHash(emptyFilters(), "bogus"), "#/tasks/chart");
	const filters = { status: "open", q: "50% done", owner: OWNER };
	const route = parseRoute(chartHash(filters, "14"));
	assert.deepEqual(route?.filters, filters);
	assert.equal(route?.range, "14");
	assert.equal(routeHash(null, route?.filters), routeHash(null, filters), "switching back to the list finds the same selection");
});

test("the chart asks only for a period, a time zone and, optionally, one agent", () => {
	assert.equal(statsParams(emptyFilters(), "21", "Asia/Kolkata").toString(), "days=21&tz=Asia%2FKolkata");
	assert.equal(statsParams({ ...emptyFilters(), owner: OWNER, status: "open", q: "x" }, "all", "").toString(), `days=all&owner=${OWNER}`, "status and search never reach it");
	assert.equal(statsParams(emptyFilters(), "7", "UTC").get("days"), "21");
});

test("a status shows as a label and a count, with no count until one is known", () => {
	assert.equal(chipLabel("in_progress"), undefined);
	assert.equal(chipLabel("blocked"), "Blocked");
	assert.equal(chipCount("open", { open: 6 }), 6);
	assert.equal(chipCount("open", null), null);
	assert.equal(chipCount("open", {}), null);
});

test("with nothing remembered the page opens on the open tasks list", () => {
	assert.deepEqual(readMemory(null), DEFAULT_MEMORY);
	assert.deepEqual(DEFAULT_MEMORY, { view: "list", status: "open", range: "21" });
	assert.equal(memoryHash(readMemory(null)), "#/tasks?status=open");
});

test("what was last looked at is what the page opens on", () => {
	assert.equal(memoryHash(readMemory(JSON.stringify({ view: "chart", status: "open", range: "90" }))), "#/tasks/chart?status=open&days=90");
	assert.equal(memoryHash(readMemory(JSON.stringify({ view: "chart", status: "all", range: "21" }))), "#/tasks/chart");
	assert.equal(memoryHash(readMemory(JSON.stringify({ view: "list", status: "all", range: "90" }))), "#/tasks", "All is remembered too");
	assert.equal(memoryHash(readMemory(JSON.stringify({ view: "list", status: "blocked", range: "14" }))), "#/tasks?status=blocked");
});

test("a damaged or foreign saved value falls back one part at a time and carries no search or agent", () => {
	assert.deepEqual(readMemory("{not json"), DEFAULT_MEMORY);
	assert.deepEqual(readMemory("42"), DEFAULT_MEMORY);
	assert.deepEqual(readMemory(JSON.stringify({ view: "grid", status: "bogus", range: "7" })), DEFAULT_MEMORY);
	assert.deepEqual(readMemory(JSON.stringify({ view: "chart", status: "bogus", range: "90" })), { view: "chart", status: "open", range: "90" });
	const hash = memoryHash(readMemory(JSON.stringify({ view: "list", status: "open", range: "21", q: "secret", owner: OWNER })));
	assert.doesNotMatch(hash, /secret|owner/);
});
