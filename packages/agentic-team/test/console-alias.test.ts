import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";

import { consoleAgentSocket, consoleDir, TEAM_ALIAS_PATH, TEAM_ALIAS_RESPONSE_BYTES } from "../src/console-alias-protocol.ts";
import { readConsoleAliases, readConsoleTeam } from "../src/console-alias.ts";

const target = { agent_id: "aaaaaaaa-0000-4000-8000-000000000001", session_id: "fixture-session" };

async function fixture(t: TestContext, listener?: RequestListener) {
	const dir = await mkdtemp(join(tmpdir(), "team-alias-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	if (listener) {
		const socket = consoleAgentSocket(dir);
		await mkdir(dirname(socket), { mode: 0o700 });
		const server = createServer(listener);
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(socket, resolve);
		});
		t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
	}
	return { dir, env: { PI_TEAM_CONSOLE_DIR: dir } };
}

test("Console path discovery respects current/legacy overrides and existing legacy installations", async (t) => {
	const { dir } = await fixture(t);
	const legacy = join(dir, ".pi", "agent", "pi-web-ui");
	await mkdir(legacy, { recursive: true });
	assert.equal(consoleDir({}, dir), legacy);
	const current = join(dir, ".pi", "agent", "pi-team-console");
	await mkdir(current);
	assert.equal(consoleDir({}, dir), current);
	assert.equal(consoleDir({ PI_WEB_UI_DIR: "/older" }, dir), "/older");
	assert.equal(consoleDir({ PI_TEAM_CONSOLE_DIR: "/newer", PI_WEB_UI_DIR: "/older" }, dir), "/newer");
});

test("missing hubs and older hubs leave alias metadata empty", async (t) => {
	const absent = await fixture(t);
	assert.equal((await readConsoleAliases(absent.dir, [target], undefined, absent.env)).size, 0);
	let requests = 0;
	const old = await fixture(t, (req, res) => {
		assert.equal(req.method, "POST");
		assert.equal(req.url, TEAM_ALIAS_PATH);
		requests++;
		res.writeHead(404).end();
	});
	assert.equal((await readConsoleAliases(old.dir, [target], undefined, old.env)).size, 0);
	assert.equal(requests, 1);
	await readConsoleAliases(old.dir, [target], undefined, { ...old.env, PI_TEAM_CONSOLE: "off" });
	assert.equal(requests, 1);
});

test("bad or stalled responses neither fail lookup nor supply stale or cross-session aliases", { timeout: 3_000 }, async (t) => {
	const stalled = await fixture(t, (_req, _res) => {});
	assert.equal((await readConsoleAliases(stalled.dir, [target], undefined, stalled.env)).size, 0);
	for (const payload of [
		JSON.stringify({ aliases: [{ ...target, session_id: "wrong-session", alias: "Wrong" }] }),
		"x".repeat(TEAM_ALIAS_RESPONSE_BYTES + 1),
		"not-json",
	]) {
		const bad = await fixture(t, (_req, res) => res.writeHead(200).end(payload));
		assert.equal((await readConsoleAliases(bad.dir, [target], undefined, bad.env)).size, 0);
	}
});

test("reporting lines are optional and validated against the request", async (t) => {
	const lead = "bbbbbbbb-0000-4000-8000-000000000002";
	const read = async (payload: unknown) => {
		const hub = await fixture(t, (_req, res) => res.end(JSON.stringify(payload)));
		return readConsoleTeam(hub.dir, [target], undefined, hub.env);
	};
	const aliases = [{ ...target, alias: "Desk" }];
	const older = await read({ aliases });
	assert.deepEqual([older.aliases.get(target.agent_id), older.reportsTo.size], ["Desk", 0]);
	assert.deepEqual((await read({ aliases, reportsTo: [{ agent_id: target.agent_id, reports_to: lead }] })).reportsTo, new Map([[target.agent_id, lead]]));
	for (const reportsTo of [
		"not a list",
		[{ agent_id: lead, reports_to: target.agent_id }],
		[{ agent_id: target.agent_id, reports_to: target.agent_id }],
		[{ agent_id: target.agent_id, reports_to: "Beacon" }],
		[null],
	]) assert.equal((await read({ aliases, reportsTo })).reportsTo.size, 0);
});
