import assert from "node:assert/strict";
import { chmod, lstat, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import { hashPassword } from "../src/auth.ts";
import { DEFAULT_CONFIG, parseConfig } from "../src/config.ts";
import type { HubToBrowser, LayoutEditUpdate } from "../src/protocol.ts";
import { KEY, KEY2, agentsMsg, fixture, login, openBrowser, type Client } from "./helpers.ts";

const FIRST = "c1000000-0000-4000-8000-000000000001";
const SECOND = "c1000000-0000-4000-8000-000000000002";
const UNKNOWN = "c1000000-0000-4000-8000-000000000003";
const update = (m: HubToBrowser): m is LayoutEditUpdate => m.type === "layoutEdit";
const registry = () => ({ agents: [
	{ sessionId: KEY, registryId: FIRST, name: "Fixture First", cwd: "/work", teams: ["one", "two"], status: "active" as const },
	{ sessionId: KEY2, registryId: SECOND, name: "Fixture Second", cwd: "/work", teams: ["one"], status: "active" as const },
] });
async function server(t: { after: (fn: () => Promise<void>) => void }, restricted = false) {
	const config = { ...DEFAULT_CONFIG, server: { ...DEFAULT_CONFIG.server, port: 0 }, users: {
		arnab: { displayName: "Fixture Editor", passwordHash: await hashPassword("arnab-password") },
		johnny: { displayName: "Fixture Viewer", passwordHash: await hashPassword("johnny-password") },
	}, layoutEditors: restricted ? ["arnab", "johnny"] : ["arnab"], ...(restricted ? {
		access: parseAccess({ users: { johnny: { agent: { [SECOND]: "none" } } } }, ["arnab", "johnny"]),
	} : {}) };
	const team = registry();
	const fx = await fixture(undefined, team, { config });
	t.after(fx.cleanup);
	return { fx, config, team, path: join(fx.dir, "team-layout.json") };
}

async function request(client: Client<HubToBrowser>, m: unknown, accept: (r: LayoutEditUpdate) => boolean) {
	const result = client.next((r) => update(r) && accept(r));
	client.send(m);
	return await result as LayoutEditUpdate;
}
const openDraft = async (b: Client<HubToBrowser>) => {
	const result = await request(b, { type: "layoutEdit", action: "open" }, (r) => !!r.draft || !!r.error);
	assert.ok(result.draft, result.error ?? "Expected an editable draft");
	return result.draft;
};

const teamGroups = [
	{ id: "primary", label: "Primary", members: [SECOND], includeTeam: "one", lead: SECOND },
	{ id: "secondary", label: "Secondary", members: [FIRST], includeTeam: "two" },
];

test("layout grant defaults off and accepts only configured users", () => {
	const users = { editor: { passwordHash: "scrypt$fixture" } };
	assert.equal(parseConfig({ users }).layoutEditors, undefined);
	assert.deepEqual(parseConfig({ users, layoutEditors: ["editor", "editor"] }).layoutEditors, ["editor"]);
	assert.throws(() => parseConfig({ users, layoutEditors: ["missing"] }), /layoutEditors/);
});

test("authorized drafts save to the file atomically and publish only presentation, with concurrent tabs rejected", async (t) => {
	const { fx, path } = await server(t);
	const cookie = (await login(fx)).cookie!;
	const winner = await openBrowser(fx, cookie);
	const loser = await openBrowser(fx, cookie);
	const viewer = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
	assert.equal((await winner.waitFor(update)).enabled, true);
	assert.equal((await viewer.waitFor(update)).enabled, false);
	assert.equal((await request(viewer, { type: "layoutEdit", action: "open" }, () => true)).draft, undefined);
	const before = await openDraft(winner), stale = await openDraft(loser);
	await assert.rejects(readFile(path), { code: "ENOENT" });
	assert.deepEqual(before.groups, []);
	assert.deepEqual(before.agents.map(({ id }) => id), [FIRST, SECOND]);
	const forged = await request(loser, { type: "layoutEdit", action: "save", revision: before.revision, groups: [] }, (r) => !!r.error);
	assert.match(forged.error ?? "", /no longer current/);
	const seen = viewer.next((m) => agentsMsg(m) && m.teamLayout?.[1]?.id === "primary");
	const layout = [...teamGroups].reverse();
	const save = await request(winner, { type: "layoutEdit", action: "save", revision: before.revision, groups: layout }, (r) => r.saved === true);
	assert.equal(save.saved, true);
	const packet = await seen;
	assert.ok(agentsMsg(packet));
	assert.equal(packet.teamLayout?.[1]?.leadKey, KEY2);
	assert.deepEqual(packet.agents.find((item) => item.key === KEY)?.teams, ["one", "two"]);
	const bytes = await readFile(path, "utf8");
	assert.deepEqual(JSON.parse(bytes), { groups: layout });
	assert.equal((await lstat(path)).mode & 0o777, 0o600);
	const conflict = await request(loser, { type: "layoutEdit", action: "save", revision: stale.revision, groups: [] }, (r) => !!r.error);
	assert.match(conflict.error ?? "", /layout changed/i);
	assert.equal(await readFile(path, "utf8"), bytes);
});

test("layout editing requires access to the entire roster and refuses stale or fabricated assignments", async (t) => {
	const { fx, path } = await server(t, true);
	const restricted = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
	assert.equal((await restricted.waitFor(update)).enabled, false);
	assert.equal((await request(restricted, { type: "layoutEdit", action: "open" }, () => true)).draft, undefined);
	const editor = await openBrowser(fx, (await login(fx)).cookie!);
	const before = await openDraft(editor);
	const fake = await request(editor, { type: "layoutEdit", action: "save", revision: before.revision, groups: [{ ...teamGroups[0], members: [UNKNOWN] }] }, (r) => !!r.error);
	assert.match(fake.error ?? "", /editor’s roster/);
	const duplicate = await request(editor, { type: "layoutEdit", action: "save", revision: before.revision, groups: [teamGroups[0], teamGroups[0]] }, (r) => !!r.error);
	assert.match(duplicate.error ?? "", /unique/);
	await assert.rejects(readFile(path), { code: "ENOENT" });
	const text = JSON.stringify({ groups: [{ id: "stale", label: "Stale", members: [UNKNOWN] }] });
	await writeFile(path, text);
	const rejected = await request(editor, { type: "layoutEdit", action: "open" }, (r) => !!r.error);
	assert.equal(rejected.draft, undefined);
	assert.ok(!JSON.stringify(rejected).includes(UNKNOWN));
	assert.equal(await readFile(path, "utf8"), text);
});

test("save refuses both a manual file change and stale team-tag placement", async (t) => {
	const { fx, path, team } = await server(t);
	const editor = await openBrowser(fx, (await login(fx)).cookie!);
	const before = await openDraft(editor);
	const manual = JSON.stringify({ groups: [{ id: "manual", label: "Manual", includeTeam: "one" }] });
	await writeFile(path, manual, { mode: 0o600 });
	const conflict = await request(editor, { type: "layoutEdit", action: "save", revision: before.revision, groups: [] }, (r) => !!r.error);
	assert.match(conflict.error ?? "", /layout changed/i);
	assert.equal(await readFile(path, "utf8"), manual);
	const next = await openDraft(editor);
	team.agents[0]!.teams = ["other"];
	const staleRoster = await request(editor, { type: "layoutEdit", action: "save", revision: next.revision, groups: [] }, (r) => !!r.error);
	assert.match(staleRoster.error ?? "", /draft is no longer current/);
	assert.equal(await readFile(path, "utf8"), manual);
});

test("a shared-writable layout can be edited without changing its mode or owning group", async (t) => {
	const { fx, path } = await server(t);
	await writeFile(path, '{"groups":[]}');
	await chmod(path, 0o664);
	const original = await lstat(path);
	const editor = await openBrowser(fx, (await login(fx)).cookie!);
	const before = await openDraft(editor);
	const result = await request(editor, { type: "layoutEdit", action: "save", revision: before.revision, groups: teamGroups }, (r) => !!r.saved || !!r.error);
	assert.equal(result.saved, true, result.error);
	assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { groups: teamGroups });
	const saved = await lstat(path);
	assert.equal(saved.mode & 0o777, 0o664);
	assert.equal(saved.gid, original.gid);
	assert.deepEqual((await openDraft(editor)).groups, teamGroups);
});

test("revocation disables open drafts; the editor refuses symlinks and invalid UTF-8", async (t) => {
	const { fx, config, path } = await server(t);
	const cookie = (await login(fx)).cookie!;
	const editor = await openBrowser(fx, cookie);
	const before = await openDraft(editor);
	await fx.hub.reloadConfig({ ...config, layoutEditors: [] });
	await editor.waitFor((r) => update(r) && !r.enabled);
	const blocked = await request(editor, { type: "layoutEdit", action: "save", revision: before.revision, groups: teamGroups }, () => true);
	assert.equal(blocked.enabled, false);
	await assert.rejects(readFile(path), { code: "ENOENT" });
	await fx.hub.reloadConfig(config);
	const original = join(fx.dir, "hand-edited.json");
	await writeFile(original, '{"groups":[]}');
	await symlink(original, path);
	const response = await request(editor, { type: "layoutEdit", action: "open" }, (r) => !!r.error);
	assert.ok(response.error);
	assert.equal(await readFile(original, "utf8"), '{"groups":[]}');
	assert.equal((await lstat(path)).isSymbolicLink(), true);
	await unlink(path);
	await writeFile(path, Buffer.from([0x7b, 0xff, 0x7d]), { mode: 0o600 });
	const invalid = await request(editor, { type: "layoutEdit", action: "open" }, (r) => !!r.error);
	assert.equal(invalid.draft, undefined);
});
