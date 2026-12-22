import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { groupFilterKey, groupStorageKey, sidebarSections, SidebarGroupExpansion } from "../web/sidebar-layout.js";

type Agent = { key: string; name: string; alias?: string; pinned?: boolean; muted?: boolean; ephemeral?: boolean; flags?: number; highlights?: number; unread?: number };
const member: Agent = { key: "finch", name: "Finch", flags: 4, highlights: 3 };
const lead: Agent = { key: "robin", name: "Robin", alias: "Ruby", flags: 6, highlights: 8, unread: 2 };
const unmapped: Agent = { key: "wren", name: "Wren" };
const scratch: Agent = { key: "scratch-1", name: "Sketchpad", ephemeral: true };
const grove = { id: "grove", label: "Grove", leadKey: lead.key, memberKeys: [lead.key, member.key] };
const keys = (rows: Agent[]) => rows.map((row) => row.key);

const filters = { team: "All", needs: false, unread: false, q: "" };
const mount = "/fictional/console/";
const viewer = groupStorageKey(mount, "viewer-one");
function setupExpansion() {
	const data = new Map<string, string>();
	const storage = {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { data.set(key, value); },
	};
	return { data, storage, expansion: new SidebarGroupExpansion(storage) };
}

test("omitted and empty layouts share legacy buckets but only the latter enables group mode", () => {
	const both = { ...member, muted: true, pinned: true };
	const pinnedScratch = { ...scratch, muted: true, pinned: true };
	const otherScratch = { ...scratch, key: "scratch-2", muted: true };
	const rows = [both, lead, unmapped, pinnedScratch, otherScratch];
	const flat = sidebarSections(rows, undefined, rows, null);
	assert.equal(flat.groups, undefined);
	assert.deepEqual(keys(flat.rest), [lead.key, unmapped.key]);
	assert.deepEqual(keys(flat.pinned), [pinnedScratch.key]);
	assert.deepEqual(keys(flat.muted), [both.key]);
	assert.deepEqual(keys(flat.other), [otherScratch.key]);
	assert.deepEqual(sidebarSections(rows, [], rows, null), { ...flat, groups: [] });
});

test("projected rows are unique and the separate lead card does not contribute to peer counts or badges", () => {
	const newMember: Agent = { key: "oriole", name: "Oriole", unread: 3 };
	const second = { id: "meadow", label: "Meadow", memberKeys: [member.key, newMember.key] };
	const rows = [member, newMember, lead, unmapped, scratch];
	const { groups, rest, other, selectedGroup } = sidebarSections(rows, [
		{ ...grove, memberKeys: [member.key, lead.key, member.key, scratch.key, "absent"] }, second,
	], rows, member.key);
	assert.deepEqual(groups.map((group: { rows: Agent[]; reviews: number; highlights: number }) => [keys(group.rows), group.reviews, group.highlights]), [
		[[member.key], 4, 3], [[newMember.key], 0, 0],
	]);
	assert.ok(groups.every((group: object) => !("unread" in group)), "unread messages are not projected onto a group");
	assert.equal(groups[0].leadRow, lead);
	assert.equal(groups[1].leadRow, undefined);
	assert.deepEqual(keys(rest), [unmapped.key]);
	assert.deepEqual(keys(other), [scratch.key]);
	assert.equal(selectedGroup, grove.id);
});

test("a pinned lead stays in their group, and leads are reported so that they get no pin button", () => {
	const pinnedLead = { ...lead, pinned: true };
	const rows = [member, pinnedLead];
	const { groups, leads, pinned, selectedGroup } = sidebarSections(rows, [grove], rows, lead.key);
	assert.equal(groups[0].leadRow, pinnedLead);
	assert.deepEqual(groups[0].pinnedRows, []);
	assert.deepEqual(keys(groups[0].rows), [member.key]);
	assert.deepEqual(pinned, []);
	assert.deepEqual([...leads], [lead.key]);
	assert.equal(selectedGroup, undefined);
	const flat = sidebarSections(rows, undefined, rows, null);
	assert.deepEqual([keys(flat.pinned), keys(flat.rest), flat.leads.size], [[lead.key], [member.key], 0], "without a layout, pins go to the top");
});

test("pinned members stay in their group, outside the rows that fold; other pins go to the top", () => {
	const pinnedMember = { ...member, pinned: true };
	const other: Agent = { key: "oriole", name: "Oriole", flags: 1 };
	const layout = [{ ...grove, memberKeys: [lead.key, member.key, other.key] }];
	const rows = [pinnedMember, other, lead, { ...unmapped, pinned: true }, { ...scratch, pinned: true }];
	const { groups, pinned, rest, selectedGroup } = sidebarSections(rows, layout, rows, member.key);
	assert.deepEqual(keys(groups[0].pinnedRows), [member.key]);
	assert.deepEqual(keys(groups[0].rows), [other.key]);
	assert.equal(groups[0].reviews, 1, "a pinned member's own card shows their marks");
	assert.deepEqual(keys(pinned), [unmapped.key, scratch.key]);
	assert.deepEqual(rest, []);
	assert.equal(selectedGroup, undefined, "a pinned member is visible without unfolding");
	assert.equal(sidebarSections([pinnedMember], layout, rows, null).groups.length, 1, "a pinned member keeps the group visible on their own");
	const muted = sidebarSections([{ ...pinnedMember, muted: true }], layout, rows, null);
	assert.deepEqual([muted.groups, keys(muted.muted)], [[], [member.key]]);
});

test("a muted or ACL-absent lead has no card in the group; groups with no eligible rows disappear", () => {
	const mutedLead = { ...lead, pinned: true, muted: true };
	const rows = [member, mutedLead];
	const onlyLead = { id: "hidden", label: "Hidden", leadKey: "invisible", memberKeys: ["invisible"] };
	const { groups, muted, pinned } = sidebarSections(rows, [grove, onlyLead], rows, null);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].leadRow, undefined);
	assert.deepEqual(keys(muted), [lead.key]);
	assert.deepEqual(pinned, []);
	const absentLead = sidebarSections([member], [grove], [member], null);
	assert.equal(absentLead.groups[0].leadRow, undefined);
	assert.deepEqual(sidebarSections([mutedLead], [grove], rows, null).groups, []);
});

test("filters can show the lead alone or peers alone without changing peer selection ownership", () => {
	const rows = [member, lead];
	const peersOnly = sidebarSections([member], [grove], rows, lead.key);
	assert.deepEqual(keys(peersOnly.groups[0].rows), [member.key]);
	assert.equal(peersOnly.groups[0].leadRow, undefined);
	assert.equal(peersOnly.groups[0].reviews, 4);
	assert.equal(peersOnly.groups[0].highlights, 3);
	assert.equal(peersOnly.selectedGroup, undefined);
	const leadOnly = sidebarSections([lead], [grove], rows, member.key);
	assert.equal(leadOnly.groups[0].leadRow, lead);
	assert.deepEqual(leadOnly.groups[0].rows, []);
	assert.equal(leadOnly.groups[0].reviews, 0);
	assert.equal(leadOnly.groups[0].highlights, 0);
	assert.equal(leadOnly.selectedGroup, grove.id);
});

test("peer totals count marks, not agents, and exclude pinned, muted, absent and filtered peers", () => {
	const marked = [
		{ ...member, key: "extra", flags: 2, highlights: 5 },
		{ ...member, key: "pinned-peer", pinned: true },
		{ ...member, key: "muted-peer", muted: true },
		{ ...member, key: "filtered-peer" },
	];
	const all = [lead, member, ...marked];
	const [group] = sidebarSections(all.slice(0, -1), [{ ...grove, memberKeys: [...keys(all), "absent"] }], all, null).groups;
	assert.deepEqual(keys(group.rows), [member.key, "extra"]);
	assert.equal(group.reviews, 6);
	assert.equal(group.highlights, 8);
});

test("lead navigation leaves a group collapsed or open according to the existing preference", () => {
	const { data, expansion } = setupExpansion();
	const rows = [member, lead];
	const select = (key: string) => {
		const { selectedGroup } = sidebarSections(rows, [grove], rows, key);
		expansion.sync(viewer, key, selectedGroup, null);
	};
	select(member.key);
	assert.equal(expansion.isOpen(grove.id), true);
	expansion.toggle(grove.id);
	const collapsed = data.get(viewer);
	select(lead.key);
	expansion.revealSelection();
	assert.equal(expansion.isOpen(grove.id), false);
	assert.equal(data.get(viewer), collapsed);
	expansion.toggle(grove.id);
	select(member.key);
	select(lead.key);
	assert.equal(expansion.isOpen(grove.id), true);
});

test("new selections open their group without persisting; manual collapse survives a routine refresh", () => {
	const { data, expansion } = setupExpansion();
	expansion.sync(viewer, null, undefined, null);
	assert.equal(expansion.isOpen(grove.id), false);
	expansion.sync(viewer, member.key, grove.id, null);
	assert.equal(expansion.isOpen(grove.id), true);
	assert.equal(data.size, 0);
	expansion.toggle(grove.id);
	expansion.sync(viewer, member.key, grove.id, null);
	assert.equal(expansion.isOpen(grove.id), false);
	expansion.revealSelection();
	assert.equal(expansion.isOpen(grove.id), true, "an explicit re-selection reveals the group");
	expansion.toggle(grove.id);
	expansion.sync(viewer, "other-peer", grove.id, null);
	assert.equal(expansion.isOpen(grove.id), true, "selecting a different peer in the same group reveals it");
	expansion.sync(viewer, unmapped.key, undefined, null);
	assert.equal(expansion.isOpen(grove.id), false);
});

test("all active filter modes reveal matching groups without changing saved expansion", () => {
	const { data, expansion } = setupExpansion();
	const second = "meadow";
	expansion.sync(viewer, member.key, grove.id, null);
	expansion.toggle(grove.id); // Manually collapse the selected group.
	expansion.toggle(second); // Manually persist an open group.
	const saved = data.get(viewer);
	for (const patch of [{ q: " Finch " }, { team: "Unassigned" }, { needs: true }, { unread: true }]) {
		const active = groupFilterKey({ ...filters, ...patch });
		expansion.sync(viewer, member.key, grove.id, active);
		assert.equal(expansion.isOpen(grove.id), true);
		assert.equal(expansion.isOpen(second), true);
		expansion.toggle(grove.id);
		expansion.toggle(second);
		expansion.sync(viewer, member.key, grove.id, active);
		assert.equal(expansion.isOpen(grove.id), false);
		assert.equal(expansion.isOpen(second), false);
		assert.equal(data.get(viewer), saved);
	}
	assert.equal(groupFilterKey({ ...filters, q: "   " }), null);
	expansion.sync(viewer, member.key, grove.id, null);
	assert.equal(expansion.isOpen(grove.id), false);
	assert.equal(expansion.isOpen(second), true);
});

test("expansion persists across instances but is isolated by viewer and mount", () => {
	const { storage, expansion } = setupExpansion();
	expansion.sync(viewer, null, undefined, null);
	expansion.toggle(grove.id);
	const reloaded = new SidebarGroupExpansion(storage);
	for (const scope of [groupStorageKey(mount, "viewer-two"), groupStorageKey("/fictional/other/", "viewer-one"), groupStorageKey(mount, undefined)]) {
		reloaded.sync(scope, null, undefined, null);
		assert.equal(reloaded.isOpen(grove.id), false);
	}
	reloaded.sync(viewer, null, undefined, null);
	assert.equal(reloaded.isOpen(grove.id), true);
	assert.notEqual(groupStorageKey("/a:b/", "c"), groupStorageKey("/a/", "b/:c"));
});

test("malformed or unavailable storage does not break manual toggling", () => {
	const { data, expansion } = setupExpansion();
	data.set(viewer, "[invalid JSON]");
	expansion.sync(viewer, null, undefined, null);
	assert.equal(expansion.isOpen(grove.id), false);
	const blocked = new SidebarGroupExpansion({
		getItem: () => { throw new Error("storage blocked"); },
		setItem: () => { throw new Error("storage blocked"); },
	});
	blocked.sync(viewer, null, undefined, null);
	blocked.toggle(grove.id);
	assert.equal(blocked.isOpen(grove.id), true);
});
