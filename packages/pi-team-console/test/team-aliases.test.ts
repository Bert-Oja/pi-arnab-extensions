import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readConsoleAliases, readConsoleTeam } from "pi-agentic-team/src/console-alias.ts";
import { TEAM_ALIAS_PATH } from "pi-agentic-team/src/console-alias-protocol.ts";
import { searchAgents } from "pi-agentic-team/src/search.ts";
import { TeamStore } from "pi-agentic-team/src/store.ts";

import { teamRegistrySource } from "../src/hub/registry.ts";
import { KEY, KEY2, agentOf, agentsMsg, fixture, login, openBridge, openBrowser } from "./helpers.ts";

test("Console alias lookup is local, current, and bound to the registration and session", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "team-alias-registry-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const store = new TeamStore(root);
	const register = (sessionId: string) => store.register({
		name: "Build Steward", sessionId, duties: "Fixture", cwd: root, pid: process.pid, teams: ["engineering"], transport: { type: "none" },
	});
	const target = await register(KEY);
	const registry = teamRegistrySource(root);
	let fx = await fixture(undefined, undefined, { registry });
	let browser = await openBrowser(fx, (await login(fx)).cookie!);
	t.after(async () => { browser.close(); await fx.cleanup(); });
	const dir = fx.dir;
	const env = { PI_TEAM_CONSOLE_DIR: dir };
	const lookup = (...agents: Array<{ agent_id: string; session_id: string }>) => readConsoleAliases(root, agents, undefined, env);
	const setAlias = async (alias: string) => {
		const visible = browser.next((m) => agentsMsg(m) && agentOf(m)?.alias === (alias || undefined), "updated alias");
		browser.send({ type: "alias", agentKey: KEY, alias });
		await visible;
	};
	const bridge = await openBridge(fx);
	await setAlias("Dispatch Desk");
	assert.equal((await stat(fx.hub.socketPath)).mode & 0o777, 0o600);
	assert.deepEqual(await lookup(target), new Map([[target.agent_id, "Dispatch Desk"]]));
	const search = async (pattern: string) => {
		const roster = await store.listAgents();
		const aliases = await lookup(...roster);
		return searchAgents(roster.map((agent) => ({ ...agent, ...(aliases.has(agent.agent_id) ? { alias: aliases.get(agent.agent_id)! } : {}) })), pattern);
	};
	assert.deepEqual((await search("^dispatch")).agents, [{
		agent_id: target.agent_id, name: target.name, alias: "Dispatch Desk", teams: ["engineering"], matched_fields: ["alias"],
	}]);
	assert.equal((await lookup({ ...target, session_id: KEY2 })).size, 0);
	assert.equal((await lookup({ ...target, agent_id: "aaaaaaaa-0000-4000-8000-000000000001" })).size, 0);
	assert.equal((await readConsoleAliases(dir, [target], undefined, env)).size, 0, "different registry root");
	const direct = await fetch(`${fx.base}${TEAM_ALIAS_PATH}`, {
		method: "POST",
		headers: { Cookie: (await login(fx)).cookie!, "Content-Type": "application/json" },
		body: JSON.stringify({ registryRoot: root, agents: [target] }),
	});
	assert.equal(direct.ok, false);
	assert.doesNotMatch(await direct.text(), /Dispatch Desk/);

	const disconnected = browser.next((m) => agentsMsg(m) && agentOf(m)?.connected === false, "bridge disconnected");
	bridge.close();
	await disconnected;
	assert.equal((await lookup(target)).get(target.agent_id), "Dispatch Desk", "does not require a live bridge");
	await setAlias("Routing Desk");
	assert.equal((await search("^dispatch")).agents.length, 0);
	assert.equal((await search("^routing")).agents[0]?.alias, "Routing Desk");

	browser.close();
	await fx.hub.stop();
	assert.equal((await lookup(target)).size, 0, "no alias while the hub is stopped");
	fx = await fixture(dir, undefined, { registry });
	browser = await openBrowser(fx, (await login(fx)).cookie!);
	assert.equal((await lookup(target)).get(target.agent_id), "Routing Desk");
	await setAlias("");
	assert.equal((await lookup(target)).size, 0);
	await setAlias("Previous Registration");
	await store.deleteAgent(target.agent_id, true);
	const next = await register(KEY);
	await fx.hub.syncRegistry();
	assert.equal((await lookup(target, next)).size, 0, "archived UUID and replacement registration do not inherit aliases");
	await setAlias("New Registration");
	assert.deepEqual(await lookup(next), new Map([[next.agent_id, "New Registration"]]));
});

test("agents read the hierarchy from the current layout, without a hub restart", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "team-hierarchy-registry-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const store = new TeamStore(root);
	const register = (name: string, sessionId: string) => store.register({ name, sessionId, duties: "Fixture", cwd: root, pid: process.pid, transport: { type: "none" } });
	const lead = await register("Lead", KEY);
	const member = await register("Member", KEY2);
	const fx = await fixture(undefined, undefined, { registry: teamRegistrySource(root) });
	t.after(() => fx.cleanup());
	const lines = async () => (await readConsoleTeam(root, [lead, member], undefined, { PI_TEAM_CONSOLE_DIR: fx.dir })).reportsTo;
	const layout = async (leadId?: string) => {
		await writeFile(join(fx.dir, "team-layout.json"), JSON.stringify({ groups: [{ id: "ops", label: "Ops", members: [lead.agent_id, member.agent_id], ...(leadId ? { lead: leadId } : {}) }] }));
		await fx.hub.reloadTeamLayout();
	};
	assert.equal((await lines()).size, 0, "no layout");
	await layout(lead.agent_id);
	assert.deepEqual(await lines(), new Map([[member.agent_id, lead.agent_id]]));
	await layout(member.agent_id);
	assert.deepEqual(await lines(), new Map([[lead.agent_id, member.agent_id]]));
	await layout();
	assert.equal((await lines()).size, 0, "a group without a lead has no hierarchy");
	await layout(lead.agent_id);
	await store.deleteAgent(lead.agent_id, true);
	await fx.hub.syncRegistry();
	assert.equal((await lines()).size, 0, "an archived lead is not reported");
});
