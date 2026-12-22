import assert from "node:assert/strict";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import type { HubToBrowser } from "../src/protocol.ts";
import { layoutReportsTo, loadTeamLayout, parseTeamLayout, projectTeamLayout } from "../src/team-layout.ts";
import { KEY, KEY2, agentsMsg, fixture, login, openBrowser } from "./helpers.ts";

const LEAD_ID = "c1000000-0000-4000-8000-000000000001";
const MEMBER_ID = "c1000000-0000-4000-8000-000000000002";
const PEER_ID = "c1000000-0000-4000-8000-000000000003";
const OTHER_ID = "c1000000-0000-4000-8000-000000000004";
const PEER_KEY = "01a1f90a-e00b-7786-a298-913dc193fecb";
const KNOWN_GROUPS = {
	groups: [
		{ id: "development", label: "Development", includeTeam: "dev" },
		{ id: "operations", label: "Operations", lead: LEAD_ID, members: [MEMBER_ID], includeTeam: "ops" },
		{ id: "absent", label: "A group with no visible agents", members: [OTHER_ID] },
	],
};

test("team layout validates separate config without silently accepting ambiguous explicit placements", () => {
	assert.equal(parseTeamLayout({ groups: [] }), undefined);
	assert.deepEqual(parseTeamLayout({ groups: [{ id: "review", label: " Review ", lead: LEAD_ID.toUpperCase(), members: [LEAD_ID, MEMBER_ID] }] }), [
		{ id: "review", label: "Review", lead: LEAD_ID, members: [LEAD_ID, MEMBER_ID] },
	]);
	for (const value of [null, [], {}, { groups: [], extra: true }, { groups: [{}] }, { groups: Array(33).fill(null) }]) {
		assert.throws(() => parseTeamLayout(value), /team-layout.json/);
	}
	const group = { id: "test", label: "Review", lead: LEAD_ID };
	for (const value of [
		{ ...group, label: "\u0000secret" }, { ...group, label: "" }, { ...group, lead: "Nickname" },
		{ ...group, members: "not a list" }, { ...group, includeTeam: "Not a tag" }, { ...group, unknown: true },
		{ id: "empty", label: "Empty", members: [] },
	]) assert.throws(() => parseTeamLayout({ groups: [value] }), /team-layout.json/);
	assert.throws(() => parseTeamLayout({ groups: [group, { ...group, id: "another" }] }), /more than one/);
	assert.throws(() => parseTeamLayout({ groups: [group, { ...group, lead: MEMBER_ID }] }), /id must be unique/);
});

test("explicit assignments override earlier tag groups; overlapping tags do not duplicate agents or leak unseen leads", () => {
	const layout = parseTeamLayout(KNOWN_GROUPS)!;
	const member = { key: "member", registryId: MEMBER_ID, teams: ["dev", "ops"], muted: false, connected: false };
	const lead = { key: "lead", registryId: LEAD_ID, teams: ["dev", "ops"], muted: false, connected: true };
	const peer = { key: "peer", registryId: PEER_ID, teams: ["dev", "ops"], muted: false, connected: true };
	const unassigned = { key: "other", registryId: "unknown", teams: ["unmatched"], muted: false, connected: true };
	assert.deepEqual(projectTeamLayout(layout, [member, lead, peer, unassigned]), [
		{ id: "development", label: "Development", memberKeys: ["peer"] },
		{ id: "operations", label: "Operations", memberKeys: ["member", "lead"], leadKey: "lead" },
	]);
	assert.deepEqual(projectTeamLayout(layout, [member]), [
		{ id: "operations", label: "Operations", memberKeys: ["member"] },
	]);
	assert.deepEqual(projectTeamLayout(layout, [member, { ...lead, muted: true }]), [
		{ id: "operations", label: "Operations", memberKeys: ["member", "lead"] },
	]);
});

test("reporting lines follow group leads and tag rules, and need the lead to be listed", () => {
	const member = { registryId: MEMBER_ID, teams: ["dev"] };
	const lead = { registryId: LEAD_ID, teams: [] };
	const peer = { registryId: PEER_ID, teams: ["dev"] };
	const layout = parseTeamLayout(KNOWN_GROUPS)!;
	assert.deepEqual(layoutReportsTo(layout, [member, lead, peer]), new Map([[MEMBER_ID, LEAD_ID]]), "a group without a lead has no lines");
	assert.equal(layoutReportsTo(layout, [member, peer]).size, 0);
	const tagged = parseTeamLayout({ groups: [{ id: "development", label: "Development", lead: LEAD_ID, includeTeam: "dev" }] })!;
	assert.deepEqual(layoutReportsTo(tagged, [member, lead, peer]), new Map([[MEMBER_ID, LEAD_ID], [PEER_ID, LEAD_ID]]));
});

test("the optional layout reader bounds file size and tolerates only a missing file", async () => {
	const dir = await mkdtemp(join(tmpdir(), "console-layout-test-"));
	try {
		const path = join(dir, "team-layout.json");
		assert.equal(await loadTeamLayout(path), undefined);
		await assert.rejects(loadTeamLayout(dir), /readable regular file/);
		await writeFile(path, Buffer.alloc(256 * 1024 + 1, 0x20));
		await assert.rejects(loadTeamLayout(path), /at most 256 KiB/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

type AgentPacket = Extract<HubToBrowser, { type: "agents" }>;

/** Test browser projections without touching a real registry, preferences or account. */
test("hub hot reload projects only viewer-visible members, keeps the last good layout, and restores the flat list on removal", async () => {
	const registry = { agents: [
		{ sessionId: KEY, registryId: LEAD_ID, name: "Fixture Lead", teams: ["dev", "ops"], cwd: "/work/ops", status: "active" as const },
		{ sessionId: KEY2, registryId: MEMBER_ID, name: "Fixture Member", teams: ["dev", "ops"], cwd: "/work/ops", status: "active" as const },
		{ sessionId: PEER_KEY, registryId: PEER_ID, name: "Fixture Peer", teams: ["dev", "ops"], cwd: "/work/dev", status: "active" as const },
	] };
	const access = parseAccess({ users: { johnny: { agents: "view", agent: { [LEAD_ID]: "none" } } } }, ["arnab", "johnny"]);
	const fx = await fixture(undefined, registry, { access });
	try {
		const admin = await openBrowser(fx, (await login(fx, "arnab")).cookie!);
		const limited = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
		const flat = await admin.waitFor(agentsMsg);
		assert.equal(flat.teamLayout, undefined);
		assert.equal((await limited.waitFor(agentsMsg)).teamLayout, undefined);
		const checkNext = (client: typeof admin, predicate: (m: AgentPacket) => boolean) =>
			client.next((m): m is AgentPacket => agentsMsg(m) && predicate(m)) as Promise<AgentPacket>;
		const layout = join(fx.dir, "team-layout.json");
		await writeFile(layout, JSON.stringify(KNOWN_GROUPS));
		const adminLayout = checkNext(admin, (m) => !!m.teamLayout);
		const limitedLayout = checkNext(limited, (m) => !!m.teamLayout);
		assert.equal(await fx.hub.reloadTeamLayout(), true);
		assert.deepEqual((await adminLayout).teamLayout, [
			{ id: "development", label: "Development", memberKeys: [PEER_KEY] },
			{ id: "operations", label: "Operations", memberKeys: [KEY, KEY2], leadKey: KEY },
		]);
		const projected = await limitedLayout;
		assert.deepEqual(projected.teamLayout, [
			{ id: "development", label: "Development", memberKeys: [PEER_KEY] },
			{ id: "operations", label: "Operations", memberKeys: [KEY2] },
		]);
		assert.ok(!JSON.stringify(projected).includes(LEAD_ID));
		assert.ok(!projected.agents.some((agent) => agent.key === KEY));
		assert.deepEqual(projected.teams, ["dev", "ops"], "visual homes do not remove any team tags");
		assert.equal(await fx.hub.reloadTeamLayout(), false);

		const pinned = checkNext(admin, (m) => m.agents.some((a) => a.key === KEY && a.pinned));
		admin.send({ type: "pin", agentKey: KEY, on: true });
		assert.equal((await pinned).teamLayout?.[1]?.leadKey, KEY, "pinning does not hide an authorized lead label");
		const muted = checkNext(admin, (m) => m.agents.some((a) => a.key === KEY && a.muted));
		admin.send({ type: "mute", agentKey: KEY, on: true });
		assert.ok(!Object.hasOwn((await muted).teamLayout![1]!, "leadKey"));

		await writeFile(layout, "invalid JSON");
		await assert.rejects(fx.hub.reloadTeamLayout(), /not valid JSON/);
		const fresh = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
		assert.deepEqual((await fresh.waitFor(agentsMsg)).teamLayout, projected.teamLayout);
		const removed = checkNext(admin, (m) => m.teamLayout === undefined);
		await unlink(layout);
		assert.equal(await fx.hub.reloadTeamLayout(), true);
		assert.equal((await removed).agents.length, 3);
	} finally {
		await fx.cleanup();
	}
});
