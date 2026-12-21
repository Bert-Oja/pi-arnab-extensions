import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { dayIndexAt, niceMax, totalOf } from "../web/tasks-chart.js";

test("the axis tops out at a round number, so the gridlines read as whole numbers", () => {
	assert.equal(niceMax(0), 5);
	assert.equal(niceMax(4), 5);
	assert.equal(niceMax(7), 10);
	assert.equal(niceMax(11), 20);
	assert.equal(niceMax(21), 25);
	assert.equal(niceMax(39), 50);
	assert.equal(niceMax(51), 100);
	assert.equal(niceMax(772), 1000);
	for (const value of [1, 9, 13, 27, 64, 130, 999, 12345]) assert.ok(niceMax(value) >= value, String(value));
});

test("a position on the plot belongs to the nearest day and never leaves the plot", () => {
	assert.equal(dayIndexAt(30, 30, 300, 21), 0);
	assert.equal(dayIndexAt(330, 30, 300, 21), 20);
	assert.equal(dayIndexAt(180, 30, 300, 21), 10);
	assert.equal(dayIndexAt(-50, 30, 300, 21), 0);
	assert.equal(dayIndexAt(900, 30, 300, 21), 20);
	assert.equal(dayIndexAt(100, 30, 300, 1), 0);
});

test("a day's open total is the sum of its statuses, including those not recorded", () => {
	assert.equal(totalOf({ in_progress: 3, pending: 2, blocked: 1, unknown: 4 }), 10);
});
