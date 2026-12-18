import { InboxDelivery as CoreInboxDelivery } from "pi-durable-inbox";

import { readConsoleAliases } from "./console-alias.ts";
import { audienceLabel, formatInlineMessage, isTeamMessageId, teamSenderLabel } from "./message-format.ts";
import type { TeamStore } from "./store.ts";
import type { AgentRegistration, TeamMessage } from "./types.ts";

type TeamSender = AgentRegistration & { alias?: string };

export type NativeMessageSender = (
	prompt: string,
	message: TeamMessage,
	sender: TeamSender,
) => void | Promise<void>;

export async function resolveTeamSender(store: TeamStore, agentId: string): Promise<AgentRegistration> {
	try {
		return await store.getAgent(agentId);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return await store.getArchivedAgent(agentId);
	}
}

function teamHooks(store: TeamStore) {
	return {
		async resolveSender(message: TeamMessage): Promise<TeamSender> {
			const sender = await resolveTeamSender(store, message.metadata.from);
			if (sender.status === "deleted") return sender;
			const alias = (await readConsoleAliases(store.root, [sender])).get(sender.agent_id);
			return alias ? { ...sender, alias } : sender;
		},
		formatInline(sender: TeamSender, message: TeamMessage): string {
			return formatInlineMessage(
				teamSenderLabel(sender.name, sender.alias),
				sender.agent_id,
				message.metadata.id,
				message.body.trimEnd(),
				message.metadata.reply_to,
				message.metadata.broadcast_id ? { teams: message.metadata.teams ?? [], agents: message.metadata.agents ?? [] } : undefined,
			);
		},
		formatReference(sender: TeamSender, message: TeamMessage): string {
			const threading = isTeamMessageId(message.metadata.reply_to) ? ` (in reply to ${message.metadata.reply_to})` : "";
			const kind = message.metadata.broadcast_id ? "Team broadcast" : "Team message";
			const audience = message.metadata.broadcast_id
				? ` to ${audienceLabel({ teams: message.metadata.teams ?? [], agents: message.metadata.agents ?? [] })}`
				: "";
			return [
				`${kind} ${message.metadata.id} from ${teamSenderLabel(sender.name, sender.alias)}${audience} is waiting in your inbox${threading}.`,
				"Use team_read_messages with message_id to read it.",
			].join(" ");
		},
	};
}

/**
 * Team-flavored durable inbox delivery: resolves sender names (including
 * archived agents) and optional Console aliases for team-style prompts.
 * Delivery mechanics live in pi-durable-inbox and are shared with other
 * consumers; this class only supplies the team identity and formatting.
 */
export class InboxDelivery extends CoreInboxDelivery<TeamSender> {
	constructor(store: TeamStore, sendPrompt: NativeMessageSender, onError?: (error: Error) => void) {
		super(store, teamHooks(store), sendPrompt, onError);
	}
}
