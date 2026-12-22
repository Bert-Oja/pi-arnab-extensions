/** Direct reporting lines the user set in the Console layout. Display information, not authority. */
export interface HierarchyAgent {
	agent_id: string;
	name: string;
	alias?: string;
}

export interface HierarchyFields {
	leads?: HierarchyAgent[];
	reports_to?: HierarchyAgent;
}

/** Both ends of a line must be in `agents` (the active roster). Agents without a line have no entry. */
export function hierarchyFields(
	agents: readonly { agent_id: string; name: string }[], aliases: ReadonlyMap<string, string>, reportsTo: ReadonlyMap<string, string>,
): Map<string, HierarchyFields> {
	const refs = new Map(agents.map(({ agent_id, name }): [string, HierarchyAgent] => {
		const alias = aliases.get(agent_id);
		return [agent_id, { agent_id, name, ...(alias ? { alias } : {}) }];
	}));
	const fields = new Map<string, HierarchyFields>();
	const entry = (id: string) => {
		let value = fields.get(id);
		if (!value) fields.set(id, value = {});
		return value;
	};
	for (const [id, member] of refs) {
		const lead = refs.get(reportsTo.get(id) ?? "");
		if (!lead) continue;
		entry(id).reports_to = lead;
		(entry(lead.agent_id).leads ??= []).push(member);
	}
	return fields;
}
