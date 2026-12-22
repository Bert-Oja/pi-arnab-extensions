import type { ExtensionAPI, SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";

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

export default function piCompactNoFileLists(pi: ExtensionAPI): void {
	pi.on("session_before_compact", (event, ctx) => {
		if (!dropFileLists(event.preparation)) ctx.ui.notify("pi-compact-no-file-lists does not work with this Pi version; the summary keeps its file lists.", "warning");
	});
}
