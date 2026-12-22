import type { ExtensionAPI, SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import * as runningPi from "@earendil-works/pi-coding-agent";

import { carriesOldPaths } from "./probe.ts";

/** The blocks Pi appends to a summary. Their tags are on their own lines; a mention inside the text is not a block. */
const LISTS = /\n*^<(read-files|modified-files)>\n[\s\S]*?\n<\/\1>$/gm;

/**
 * Leaves the file lists out of the summary Pi is about to write. Pi passes this same object to its summarizer, so it is
 * changed in place; Pi does not document that. Returns false, changing nothing, if the object is not as expected.
 * See docs/adr/0002-compaction-file-lists.md.
 */
export function dropFileLists(preparation: SessionBeforeCompactEvent["preparation"]): boolean {
	const { fileOps, previousSummary } = preparation;
	const sets = [fileOps?.read, fileOps?.written, fileOps?.edited];
	if (!sets.every((set) => set instanceof Set)) return false;
	for (const set of sets) set.clear();
	if (previousSummary !== undefined) preparation.previousSummary = previousSummary.replace(LISTS, "");
	return true;
}

/** Asks agentic-team whether this session is a registered agent. Without that extension nobody answers, so it is not. */
async function isTeamAgent(pi: ExtensionAPI, sessionId: string): Promise<boolean> {
	let answer: Promise<{ self: { status: string } | null }> | undefined;
	pi.events.emit("pi-agentic-team:resolve:v1", { sessionId, agentIds: [], respond: (result: typeof answer) => { answer = result; } });
	return (await answer)?.self?.status === "active";
}

export default function piCompactNoFileLists(pi: ExtensionAPI, sdk: typeof runningPi = runningPi): void {
	let probe: Promise<boolean> | undefined;
	let warned = false;

	pi.on("session_before_compact", async (event, ctx) => {
		// Whatever goes wrong, compaction continues with Pi's own behaviour.
		const keepPiDefault = (reason: string) => {
			if (!warned) ctx.ui.notify(`pi-compact-no-file-lists did nothing: ${reason}`, "warning");
			warned = true;
		};
		try {
			if (!(await isTeamAgent(pi, ctx.sessionManager.getSessionId()))) return;
			if (!(await (probe ??= carriesOldPaths(sdk)))) {
				keepPiDefault("this Pi version no longer carries every old file path forward, so the extension may not be needed.");
			} else if (!dropFileLists(event.preparation)) {
				keepPiDefault("it does not work with this Pi version.");
			}
		} catch (error) {
			keepPiDefault(error instanceof Error ? error.message : String(error));
		}
	});
}
