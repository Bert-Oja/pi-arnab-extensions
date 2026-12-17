// Draft operations use registry UUIDs only. No sidebar state or socket effects.
export const MAX_LAYOUT_GROUPS = 32;
export const MAX_LAYOUT_LABEL = 64;

export function layoutLabel(value) {
	const label = value.trim();
	return label && label.length <= MAX_LAYOUT_LABEL && !/[\p{Cc}\p{Cf}]/u.test(value) ? label : null;
}

export function newLayoutGroup(groups, label) {
	const base = label.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 64) || "group";
	const ids = new Set(groups.map((group) => group.id));
	let id = base;
	for (let i = 2; ids.has(id); i++) {
		const suffix = `-${i}`;
		id = `${base.slice(0, 64 - suffix.length)}${suffix}`;
	}
	return { id, label, members: [] };
}

export function projectLayoutDraft(groups, agents) {
	const sections = groups.map((group) => ({ group, rows: [] }));
	const explicit = new Map();
	for (const section of sections) {
		for (const id of section.group.members) explicit.set(id, section);
	}
	const other = [];
	for (const agent of agents) {
		const placed = explicit.get(agent.id);
		// Agents can have several teams; the order of configured groups decides.
		const section = placed ?? sections.find(({ group }) => group.includeTeam && agent.teams.includes(group.includeTeam));
		(section?.rows ?? other).push({ agent, explicit: !!placed });
	}
	return { sections, other };
}

export function placeLayoutAgent(groups, id, targetId) {
	if (targetId !== null && !groups.some((group) => group.id === targetId)) return groups;
	return groups.map((group) => {
		if (group.id === targetId) return group.members.includes(id) ? group : { ...group, members: [...group.members, id] };
		if (!group.members.includes(id) && group.lead !== id) return group;
		const next = { ...group, members: group.members.filter((member) => member !== id) };
		if (next.lead === id) delete next.lead;
		return next;
	});
}

export function setLayoutLead(groups, groupId, lead) {
	return groups.map((group) => {
		if (group.id !== groupId) return group;
		const next = { ...group, members: [...new Set([...group.members, ...(group.lead ? [group.lead] : []), ...(lead ? [lead] : [])])] };
		if (lead) next.lead = lead;
		else delete next.lead;
		return next;
	});
}

export function reorderLayoutGroup(groups, id, targetId, after = false) {
	if (id === targetId) return groups;
	const moving = groups.find((group) => group.id === id);
	if (!moving) return groups;
	const next = groups.filter((group) => group.id !== id);
	const target = next.findIndex((group) => group.id === targetId);
	if (target === -1) return groups;
	next.splice(target + Number(after), 0, moving);
	return next;
}
