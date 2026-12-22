import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Sent by Compact At just before it compacts at the user's limit, which Pi then reports as a manual compaction. */
const LIMIT_REACHED_EVENT = "pi-compact-at:triggered:v1";

const tokens = (count: number) => (count < 1_000 ? String(count) : `${Math.round(count / 1_000)}k`);

/**
 * Tells a team agent that its context was compacted. Otherwise it can only guess: the summary has no date, and it looks
 * the same after every compaction. The note never starts a turn; an idle agent sees it on its next one.
 */
export function noteCompactions(pi: ExtensionAPI, isTeamAgent: (ctx: ExtensionContext) => Promise<boolean>): void {
	let limit: number | undefined;
	pi.events?.on(LIMIT_REACHED_EVENT, (trigger) => { limit = (trigger as { limit?: number } | undefined)?.limit; });
	pi.on("session_compact_failed", async () => { limit = undefined; });

	pi.on("session_compact", async ({ compactionEntry, reason }, ctx) => {
		const why = limit ? `automatic at the ${tokens(limit)} limit` : { manual: "manual", threshold: "automatic", overflow: "automatic, context overflowed" }[reason];
		limit = undefined;
		if (!(await isTeamAgent(ctx))) return;
		const at = new Date(compactionEntry.timestamp).toISOString().slice(0, 16).replace("T", " ");
		const count = ctx.sessionManager.getBranch().filter((entry) => entry.type === "compaction").length;
		pi.sendMessage({
			customType: "compaction-note",
			content: `Compacted ${at} UTC (${why}, #${count} this session, ${tokens(compactionEntry.tokensBefore)} tokens before).`,
			display: true,
		}, { triggerTurn: false });
	});
}
