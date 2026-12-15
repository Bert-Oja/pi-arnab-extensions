import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_ACCESS, hasAgentAccessRules, levelFor, parseAccess, type AccessConfig } from "../src/access.ts";
import { allowsModelSwitch, webModelArgs } from "../src/model-switch.ts";
import { ConfigError, DEFAULT_CONFIG, parseConfig, saveConfig, userIdProblem } from "../src/config.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const hash = "scrypt$16384$8$1$AAAA$BBBB";
const users = { alex: { passwordHash: hash }, sam: { passwordHash: hash }, priya: { passwordHash: hash } };

const mock: AccessConfig = parseAccess(
	{
		default: { agents: "chat", ephemeral: "none" },
		users: {
			sam: { agents: "view", teams: { ml: "chat" }, agent: { [ID.toUpperCase()]: "none" } },
			priya: { agents: "none", teams: { dev: "chat", ops: "view" } },
			alex: { ephemeral: "chat" },
		},
	},
	["alex", "sam", "priya"],
);

const agent = (teams: string[], registryId = OTHER) => ({ registryId, teams });

test("without an access section everyone chats with every team agent, and ephemeral sessions are hidden", () => {
	for (const user of ["alex", "sam"]) {
		assert.equal(levelFor(DEFAULT_ACCESS, user, agent(["ml"]), 2), "chat");
		assert.equal(levelFor(DEFAULT_ACCESS, user, undefined, 2), "none");
	}
	assert.equal(levelFor(DEFAULT_ACCESS, "alex", undefined, 1), "chat", "a console with one user shows them ephemeral sessions");
});

test("the mock config: class, team and agent grants, most specific first", () => {
	// alex has no agents grant: the default (chat); his ephemeral grant opens ephemeral sessions.
	assert.equal(levelFor(mock, "alex", agent(["dev"]), 3), "chat");
	assert.equal(levelFor(mock, "alex", undefined, 3), "chat");
	// sam: read-only everywhere, chat in team ml, and one agent is gone for him by id (the id is case-insensitive).
	assert.equal(levelFor(mock, "sam", agent(["dev"]), 3), "view");
	assert.equal(levelFor(mock, "sam", agent(["ml"]), 3), "chat");
	assert.equal(levelFor(mock, "sam", agent(["ml"], ID), 3), "none", "an agent grant beats a team grant");
	assert.equal(levelFor(mock, "sam", undefined, 3), "none");
	// priya: only dev and ops; the highest of several teams wins.
	assert.equal(levelFor(mock, "priya", agent(["ml"]), 3), "none");
	assert.equal(levelFor(mock, "priya", agent(["dev"]), 3), "chat");
	assert.equal(levelFor(mock, "priya", agent(["ops"]), 3), "view");
	assert.equal(levelFor(mock, "priya", agent(["ops", "dev"]), 3), "chat", "one more team never takes access away");
	assert.equal(levelFor(mock, "priya", agent([]), 3), "none", "no team: the class grant");
	assert.equal(levelFor(mock, "nobody", agent(["ml"]), 3), "chat", "a user with no grants gets the default");
});

test("a user's own class grant beats access.default, and the default beats the built-in", () => {
	const access = parseAccess({ default: { agents: "view" }, users: { sam: { agents: "chat" } } }, ["alex", "sam"]);
	assert.equal(levelFor(access, "alex", agent([]), 2), "view");
	assert.equal(levelFor(access, "sam", agent([]), 2), "chat");
});

test("a mistake in the access section rejects the config instead of granting anything", () => {
	const bad = (raw: unknown, message: RegExp) => assert.throws(() => parseAccess(raw, ["alex"]), message);
	bad("everyone", /access must be an object/);
	bad({ defualt: {} }, /unknown key "defualt"/);
	bad({ default: { agnets: "chat" } }, /access\.default: unknown key "agnets"/);
	bad({ default: { agents: "write" } }, /access\.default\.agents must be one of none, view, chat/);
	bad({ default: { agents: "manage" } }, /"manage" is not supported yet/);
	bad({ users: { bob: { agents: "view" } } }, /access\.users\.bob: no such user/);
	bad({ users: { alex: { teams: { Dev: "chat" } } } }, /access\.users\.alex\.teams\.Dev: team names are lower case/);
	bad({ users: { alex: { agent: { "my-agent": "chat" } } } }, /named by team agent id/);
	bad({ users: { alex: { teams: ["dev"] } } }, /access\.users\.alex\.teams must be an object/);
	bad({ users: { alex: { teams: { dev: true } } } }, /access\.users\.alex\.teams\.dev must be one of/);
});

test("access is part of the config: parsed with the users, and left out of the file when empty", async () => {
	const config = parseConfig({ users, access: { users: { sam: { agents: "view" } } } });
	assert.equal(levelFor(config.access, "sam", agent([]), 3), "view");
	assert.throws(() => parseConfig({ users, access: { users: { bob: {} } } }), ConfigError);
	assert.deepEqual(parseConfig({ users }).access, DEFAULT_ACCESS);
	assert.deepEqual(DEFAULT_CONFIG.access, DEFAULT_ACCESS);

	const { mkdtemp, readFile, rm } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "pi-team-console-access-"));
	try {
		await saveConfig(join(dir, "empty.json"), parseConfig({ users }));
		assert.equal("access" in JSON.parse(await readFile(join(dir, "empty.json"), "utf8")), false);
		await saveConfig(join(dir, "set.json"), config);
		assert.equal(JSON.parse(await readFile(join(dir, "set.json"), "utf8")).access.users.sam.agents, "view");
		await saveConfig(join(dir, "model-only.json"), parseConfig({ users, access: { users: { sam: { modelSwitch: [] } } } }));
		const roundTrip = parseConfig(JSON.parse(await readFile(join(dir, "model-only.json"), "utf8")));
		assert.deepEqual(roundTrip.access.users.sam?.modelSwitch, []);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("model switch rules match exact refs or only a provider-qualified prefix", () => {
	const access = parseAccess({ users: { sam: { modelSwitch: ["demo/one", "other/vendor/mini-*", "wide/*"] }, priya: { modelSwitch: [] } } }, ["sam", "priya", "alex"]);
	const permits = (ref: string) => allowsModelSwitch(access.users.sam?.modelSwitch, ref);
	for (const ref of ["demo/one", "other/vendor/mini-1", "wide/vendor/two"]) assert.ok(permits(ref), ref);
	for (const ref of ["demo/one-more", "DEMO/one", "other/vendor/mini", "others/vendor/mini-1", "wideb/two"]) assert.ok(!permits(ref), ref);
	assert.equal(allowsModelSwitch(access.users.priya?.modelSwitch, "demo/one"), false);
	assert.equal(allowsModelSwitch(access.users.alex?.modelSwitch, "demo/one"), true);
	assert.equal(levelFor(access, "priya", agent(["ml"]), 3), "chat");
	assert.equal(hasAgentAccessRules(access), false);
	assert.equal(hasAgentAccessRules({ ...access, default: { agents: "view" } }), true);
	assert.equal(webModelArgs("/MoDeL\u00a0\ntest/foo"), "test/foo");
	assert.equal(webModelArgs("/model\t"), "");
	assert.equal(webModelArgs("/model/config.json"), undefined);
	assert.equal(webModelArgs("/model-foo"), undefined);
});

test("model switch rules reject malformed lists, wildcard syntax, and oversized input", () => {
	for (const modelSwitch of [null, "test/foo", [123], ["*"], ["test"], ["/foo"], ["test/"], ["test*/foo"], ["test/*foo"], ["test/foo**"], ["test/f?o"], ["test/[a]"], ["test/ f"], [`test/${"a".repeat(252)}`], Array(129).fill("test/foo")]) {
		assert.throws(() => parseConfig({ users, access: { users: { sam: { modelSwitch } } } }), /access\.users\.sam\.modelSwitch/);
	}
	assert.throws(() => parseConfig({ users, access: { default: { modelSwitch: [] } } }), /unknown key/);
});

test("the user id 'all' is reserved because cards use it for everyone", () => {
	assert.match(userIdProblem("all") ?? "", /reserved/);
	assert.match(userIdProblem("ALL") ?? "", /reserved/);
	assert.equal(userIdProblem("default"), undefined, "no name collides with access.default: grants live under access.users");
	assert.equal(userIdProblem("alex"), undefined);
	assert.throws(() => parseConfig({ users: { all: { passwordHash: hash } } }), /reserved/);
});
