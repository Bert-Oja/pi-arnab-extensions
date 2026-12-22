// Pure sidebar projection and expansion state. The browser still owns row rendering.
const canGroup = (a) => a && !a.ephemeral && !a.muted;

export function sidebarSections(list, layout, agents, selected) {
	const sections = {
		// Unregistered sessions keep their Pinned/Other placement even when muted.
		pinned: list.filter((a) => a.pinned && (!a.muted || a.ephemeral)),
		muted: list.filter((a) => !a.ephemeral && a.muted),
		other: list.filter((a) => a.ephemeral && !a.pinned),
		rest: list.filter((a) => canGroup(a) && !a.pinned),
		// Leads always show in their group, so pinning them would do nothing.
		leads: new Set(),
		groups: undefined,
		selectedGroup: undefined,
	};
	if (layout === undefined) return sections;

	const byKey = new Map(agents.map((a) => [a.key, a]));
	const groupOf = new Map();
	const groups = layout.map(({ id, label, leadKey, memberKeys }) => {
		const group = { id, label, leadKey, leadRow: undefined, pinnedRows: [], rows: [] };
		// A row belongs to at most one group; the first projected group wins.
		for (const key of memberKeys) if (!groupOf.has(key)) groupOf.set(key, group);
		return group;
	});
	for (const { leadKey } of groups) if (groupOf.get(leadKey)?.leadKey === leadKey) sections.leads.add(leadKey);
	const ungrouped = (a) => a.ephemeral || !groupOf.has(a.key);
	sections.pinned = sections.pinned.filter(ungrouped);
	sections.rest = sections.rest.filter(ungrouped);
	for (const a of list.filter(canGroup)) {
		const group = groupOf.get(a.key);
		if (!group) continue;
		// Only the other members collapse; the lead and pinned members always show.
		if (a.key === group.leadKey) group.leadRow = a;
		else (a.pinned ? group.pinnedRows : group.rows).push(a);
	}
	sections.groups = groups.filter(({ rows, leadRow, pinnedRows }) => leadRow || pinnedRows.length > 0 || rows.length > 0).map((group) => ({
		...group,
		reviews: group.rows.reduce((total, a) => total + (a.flags ?? 0), 0),
		highlights: group.rows.reduce((total, a) => total + (a.highlights ?? 0), 0),
	}));
	// Temporary filters do not change ownership. Only a selected collapsible member needs revealing.
	const selectedHome = groupOf.get(selected);
	if (selectedHome && selected !== selectedHome.leadKey && canGroup(byKey.get(selected)) && !byKey.get(selected).pinned) {
		sections.selectedGroup = selectedHome.id;
	}
	return sections;
}

export function groupFilterKey({ team, needs, unread, q }) {
	const needle = q.trim().toLowerCase();
	return team !== "All" || needs || unread || needle ? JSON.stringify([team, needs, unread, needle]) : null;
}

export function groupStorageKey(mountPath, viewerId) {
	return viewerId ? `pi-team-console.sidebar-groups:${JSON.stringify([mountPath, viewerId])}` : null;
}

export class SidebarGroupExpansion {
	#storage;
	#scope;
	#savedOpen = new Set();
	#filterKey = null;
	#filterClosed = new Set();
	#selected;
	#selectedGroup;
	#selectionCollapsed = false;

	constructor(storage) {
		this.#storage = storage;
	}

	sync(scope, selected, selectedGroup, filterKey) {
		if (scope !== this.#scope) {
			this.#scope = scope;
			this.#savedOpen.clear();
			this.#filterClosed.clear();
			this.#selectionCollapsed = false;
			try {
				const saved = scope && JSON.parse(this.#storage.getItem(scope));
				if (Array.isArray(saved)) this.#savedOpen = new Set(saved.filter((id) => typeof id === "string"));
			} catch { /* Preferences are optional. */ }
		}
		if (filterKey !== this.#filterKey) {
			this.#filterKey = filterKey;
			this.#filterClosed.clear();
		}
		if (selected !== this.#selected || selectedGroup !== this.#selectedGroup) {
			this.#selected = selected;
			this.#selectedGroup = selectedGroup;
			this.revealSelection();
		}
	}

	revealSelection() {
		this.#selectionCollapsed = false;
		this.#filterClosed.delete(this.#selectedGroup);
	}

	isOpen(id) {
		if (this.#filterKey !== null) return !this.#filterClosed.has(id);
		return this.#savedOpen.has(id) || (id === this.#selectedGroup && !this.#selectionCollapsed);
	}

	toggle(id) {
		const open = this.isOpen(id);
		if (this.#filterKey !== null) {
			// Search and filter toggles are temporary, including manual overrides.
			if (open) this.#filterClosed.add(id);
			else this.#filterClosed.delete(id);
			return;
		}
		if (id === this.#selectedGroup) this.#selectionCollapsed = open;
		if (open) this.#savedOpen.delete(id);
		else this.#savedOpen.add(id);
		try {
			if (this.#scope) this.#storage.setItem(this.#scope, JSON.stringify([...this.#savedOpen]));
		} catch { /* In-memory toggles still work. */ }
	}
}
