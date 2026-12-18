import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { taskHeading } from "../web/task-heading.js";

const pending = { state: "pending" };
const working = { state: "in_progress" };
const blocked = { ...working, blockedBy: ["5", "6"] };

test("the Worklist panel keeps totals in one heading, omits zero categories and pluralizes", () => {
	assert.equal(taskHeading({ tasks: 27, taskItems: Array(20).fill(working), taskBreakdown: { inProgress: 20, pending: 4, blocked: 3 } }),
		"27 open tasks (20 in progress, 4 pending, 3 blocked)");
	assert.equal(taskHeading({ tasks: 1, taskBreakdown: { inProgress: 1, pending: 0, blocked: 0 } }), "1 open task (1 in progress)");
	assert.equal(taskHeading({ tasks: 1, taskBreakdown: { inProgress: 0, pending: 0, blocked: 1 } }), "1 open task (1 blocked)");
	assert.equal(taskHeading({ tasks: 0, taskBreakdown: { inProgress: 0, pending: 0, blocked: 0 } }), "0 open tasks");
});

test("old bridges: only count complete open previews; one blocked task counts once even if started", () => {
	const taskItems = [working, working, pending, pending, pending, blocked, { ...pending, blockedBy: ["2"] }];
	assert.equal(taskHeading({ tasks: 7, tasksDone: 0, taskItems }), "7 open tasks (2 in progress, 3 pending, 2 blocked)");
	assert.equal(taskHeading({ tasks: 21, taskItems: Array(20).fill(pending) }), "Tasks (21 open)");
});

test("legacy task lists keep their existing header and recent completions", () => {
	assert.equal(taskHeading({ tasks: 1, tasksDone: 0, taskBreakdown: null, taskItems: [pending] }), "Tasks (1 open)");
	assert.equal(taskHeading({ tasks: 1, tasksDone: 4, taskItems: [working] }), "Tasks (1 open · 4 done)");
});
