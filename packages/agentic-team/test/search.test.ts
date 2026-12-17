import assert from "node:assert/strict";
import test from "node:test";

import { searchAgents } from "../src/search.ts";

const first = { agent_id: "aaaaaaaa-0000-4000-8000-000000000001", name: "Build Steward", alias: "Research Lead", teams: ["science"] };
const second = { agent_id: "bbbbbbbb-0000-4000-8000-000000000002", name: "Release Steward", alias: "Release Desk", teams: [] };
const third = { agent_id: "cccccccc-0000-4000-8000-000000000003", name: "Validation" };
const agents = [first, second, third];

test("team search matches case-insensitive regex alternatives against each lookup field", async () => {
	assert.deepEqual(await searchAgents(agents, "^RESEARCH|\\bRelease\\b|^CCCCCCCC-"), {
		agents: [
			{ ...first, matched_fields: ["alias"] },
			{ agent_id: second.agent_id, name: second.name, alias: second.alias, matched_fields: ["name", "alias"] },
			{ ...third, matched_fields: ["agent_id"] },
		],
		truncated: false,
	});
	assert.deepEqual(await searchAgents(agents, "steward.*lead|science"), { agents: [], truncated: false }, "fields are separate and team tags are not searched");
});

test("team search respects the limit and marks truncation only when there is another match", async () => {
	const result = await searchAgents(agents, "Steward", 1);
	assert.equal(result.truncated, true);
	assert.deepEqual(result.agents.map((agent) => agent.agent_id), [first.agent_id]);
	assert.equal((await searchAgents(agents, "Steward", 2)).truncated, false);
	assert.equal((await searchAgents(Array.from({ length: 12 }, (_, i) => ({ name: "same", agent_id: String(i) })), "same")).agents.length, 10);
});

test("invalid patterns and result limits are reported clearly", async () => {
	await assert.rejects(searchAgents([], "["), /Invalid regular expression/);
	await assert.rejects(searchAgents(agents, ""), /nonempty/);
	await assert.rejects(searchAgents(agents, "a".repeat(257)), /256/);
	await assert.rejects(searchAgents(agents, "test", 31), /between 1 and 30/);
	await assert.rejects(searchAgents(agents, "test", 1.5), /integer/);
});

test("pathological regex work hits the timeout without blocking Pi's event loop", { timeout: 3_000 }, async () => {
	let responsive = false;
	const timer = setTimeout(() => { responsive = true; }, 25);
	try {
		await assert.rejects(searchAgents([{ ...first, name: `${"a".repeat(75)}!` }], "^(a+)+$"), /search timed out/i);
		assert.ok(responsive);
	} finally {
		clearTimeout(timer);
	}
	assert.equal((await searchAgents([first], "Build")).agents.length, 1);
});

test("team search respects cancellation", async () => {
	const controller = new AbortController();
	const pending = searchAgents([{ ...first, name: `${"a".repeat(75)}!` }], "^(a+)+$", 10, controller.signal);
	controller.abort(new Error("cancelled"));
	await assert.rejects(pending, /cancelled/);
	await assert.rejects(searchAgents(agents, ".", 10, controller.signal), /cancelled/);
});
