import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { taskHeading } from "../web/task-heading.js";

const pending = { state: "pending" };
const working = { state: "in_progress" };
const blocked = { ...working, blockedBy: ["5", "6"] };

test("the Worklist panel uses full totals, hides zero categories and pluralizes the heading", () => {
	assert.deepEqual(taskHeading({ tasks: 27, taskItems: Array(20).fill(working), taskBreakdown: { inProgress: 20, pending: 4, blocked: 3 } }), {
		title: "27 open tasks", detail: "🟢 20 in progress · 4 pending · 🔒 3 blocked",
	});
	assert.deepEqual(taskHeading({ tasks: 1, taskBreakdown: { inProgress: 0, pending: 0, blocked: 1 } }), {
		title: "1 open task", detail: "🔒 1 blocked",
	});
});

test("old bridges: only count complete open previews; one blocked task counts once even if started", () => {
	const taskItems = [working, working, pending, pending, pending, blocked, { ...pending, blockedBy: ["2"] }];
	assert.deepEqual(taskHeading({ tasks: 7, tasksDone: 0, taskItems }), {
		title: "7 open tasks", detail: "🟢 2 in progress · 3 pending · 🔒 2 blocked",
	});
	assert.deepEqual(taskHeading({ tasks: 21, taskItems: Array(20).fill(pending) }), { title: "Tasks (21 open)" });
});

test("legacy task lists keep their existing header and recent completions", () => {
	assert.deepEqual(taskHeading({ tasks: 1, tasksDone: 0, taskBreakdown: null, taskItems: [pending] }), { title: "Tasks (1 open)" });
	assert.deepEqual(taskHeading({ tasks: 1, tasksDone: 4, taskItems: [working] }), { title: "Tasks (1 open · 4 done)" });
});
