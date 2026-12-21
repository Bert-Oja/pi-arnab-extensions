import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { attentionOf } from "../web/view-switcher.js";

test("nothing to say when no agent needs you and nothing unread is audible", () => {
	assert.deepEqual(attentionOf([]), { level: "none", count: 0, text: "" });
	assert.equal(attentionOf([{ flags: 0, unread: 0 }, { flags: 0, unread: 4, muted: true }]).level, "none", "muted agents keep their unread messages quiet");
});

test("agents that need you come first and are counted once each", () => {
	assert.deepEqual(attentionOf([{ flags: 3, unread: 9 }]), { level: "needs", count: 1, text: "1 needs you" });
	assert.deepEqual(attentionOf([{ flags: 1 }, { flags: 2, muted: true }, { unread: 5 }]), { level: "needs", count: 2, text: "2 need you" }, "a muted agent that needs you still counts");
});

test("unread messages count only when nobody needs you", () => {
	assert.deepEqual(attentionOf([{ unread: 1 }, { unread: 3 }, { flags: 0, unread: 0 }]), { level: "unread", count: 2, text: "2 unread" });
});
