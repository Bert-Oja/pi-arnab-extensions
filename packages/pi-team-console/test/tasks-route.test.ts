import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { chipText, emptyFilters, listParams, parseRoute, routeHash, stateOf, summaryText } from "../web/tasks-route.js";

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
