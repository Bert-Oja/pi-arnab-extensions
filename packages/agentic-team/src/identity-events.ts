import { readConsoleAliases } from "./console-alias.ts";
import { resolveTeamSender } from "./inbox-delivery.ts";
import type { TeamStore } from "./store.ts";
import type { AgentRegistration, AgentStatus } from "./types.ts";

export const RESOLVE_IDENTITY_EVENT = "pi-agentic-team:resolve:v1";
export const IDENTITY_CHANGED_EVENT = "pi-agentic-team:identity-changed:v1";

export interface Identity {
	agentId: string;
	sessionId: string;
	name: string;
	alias?: string;
	status: AgentStatus;
}

export interface ResolveIdentityRequest {
	sessionId: string;
	agentIds: string[];
	respond: (result: Promise<{ self: Identity | null; agents: Identity[] }>) => void;
}

const AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function resolveIdentities(
	store: TeamStore,
	{ sessionId, agentIds }: Pick<ResolveIdentityRequest, "sessionId" | "agentIds">,
	binding?: { agentId: string; instanceId: string },
): Promise<{ self: Identity | null; agents: Identity[] }> {
	const targets = [...new Set(agentIds.filter((id) => AGENT_ID.test(id)).map((id) => id.toLowerCase()))];
	const ids = new Set(binding ? [binding.agentId, ...targets] : targets);
	const records = new Map(await Promise.all([...ids].map(async (id) => {
		let record: AgentRegistration;
		try {
			record = await resolveTeamSender(store, id);
		} catch (error) {
			// Missing targets are expected; a missing current record cannot verify an existing binding.
			if (id !== binding?.agentId && (error as NodeJS.ErrnoException).code === "ENOENT") return [id, null] as const;
			throw error;
		}
		if (record.agent_id !== id || typeof record.instance_id !== "string" || typeof record.session_id !== "string" ||
			typeof record.name !== "string" || !["active", "inactive", "deleted"].includes(record.status)) {
			throw new Error("Invalid team registration record");
		}
		return [id, record] as const;
	})));
	const current = binding && records.get(binding.agentId);
	const self = current?.status === "active" && current.session_id === sessionId && current.instance_id === binding?.instanceId
		? current : null;
	const agents = targets.flatMap((id) => records.get(id) ?? []);
	const aliases = agentIds.length ? await readConsoleAliases(store.root,
		[...(self && !targets.includes(self.agent_id) ? [self] : []), ...agents].filter((record) => record.status === "active"),
	) : undefined;
	const project = (record: AgentRegistration): Identity => {
		const alias = aliases?.get(record.agent_id);
		return {
			agentId: record.agent_id, sessionId: record.session_id, name: record.name, status: record.status,
			...(alias ? { alias } : {}),
		};
	};
	return { self: self && project(self), agents: agents.map(project) };
}
