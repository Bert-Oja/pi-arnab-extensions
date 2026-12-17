import assert from "node:assert/strict";
import test from "node:test";

import { beginSessionTransition, sessionTransitionInProgress } from "../src/session-transition.ts";

test("identity transitions exclude each other for the same session, including across stale releases", () => {
	assert.equal(sessionTransitionInProgress("session-a"), false);
	const first = beginSessionTransition("session-a");
	const unrelated = beginSessionTransition("session-b");
	assert.ok(first && unrelated);
	assert.equal(sessionTransitionInProgress("session-a"), true);
	assert.equal(sessionTransitionInProgress("unrelated"), false);
	assert.equal(beginSessionTransition("session-a"), undefined);
	unrelated();
	first();
	assert.equal(sessionTransitionInProgress("session-a"), false);
	const second = beginSessionTransition("session-a");
	assert.ok(second);
	first();
	assert.equal(beginSessionTransition("session-a"), undefined);
	assert.equal(sessionTransitionInProgress("session-a"), true);
	second();
	assert.equal(sessionTransitionInProgress("session-a"), false);
});
