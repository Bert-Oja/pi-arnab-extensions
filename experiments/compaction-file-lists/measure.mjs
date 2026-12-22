#!/usr/bin/env node
// Measures Pi compaction summaries in session files. Read-only; prints counts, never session text or paths.
//   node measure.mjs <session.jsonl>...          one line per session, then totals
//   node measure.mjs --each <session.jsonl>      one line per compaction (use this during a trial)
import { createReadStream } from "node:fs";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const each = args[0] === "--each";
const files = each ? args.slice(1) : args;
if (!files.length) {
	console.error("usage: node measure.mjs [--each] <session.jsonl>...");
	process.exit(2);
}

// Tags must be on their own lines: a summary may also mention the tag names in its text.
const LISTS = /^<(read-files|modified-files)>\n[\s\S]*?\n<\/\1>$/gm;
const FILE_TOOLS = new Set(["read", "edit", "write"]);
const SEARCH = /\b(?:rg|grep|find|fd|ls)\b/;
const NEWEST = 50;
const tokens = (text) => Math.round(text.length / 4); // Rough: paths usually need more tokens than this.

/** One record per compaction. A window runs from one compaction to the next (or to the end of the file). */
async function windows(file) {
	const out = [];
	const last = new Map(); // absolute path -> order of last touch
	let order = 0, cwd = "/", span = new Set(), cur;
	for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
		if (!/"type":"(?:compaction|session|toolCall)"/.test(line)) continue;
		let entry;
		try { entry = JSON.parse(line); } catch { continue; }
		if (entry.type === "session" && entry.cwd) cwd = entry.cwd;
		if (entry.type === "compaction" && typeof entry.summary === "string") {
			const lists = entry.summary.match(LISTS) ?? [];
			cur = {
				at: entry.timestamp, before: entry.tokensBefore, prose: entry.summary.replace(LISTS, ""),
				proseTokens: 0, listTokens: tokens(lists.join("")), listed: lists.reduce((n, l) => n + l.split("\n").length - 2, 0),
				known: new Set(last.keys()), span, newest: new Set([...last].sort((a, b) => b[1] - a[1]).slice(0, NEWEST).map(([p]) => p)),
				touched: new Set(), searches: [], reused: 0, unnamed: 0, unnamedInSpan: 0, unnamedInNewest: 0, searched: 0,
			};
			cur.proseTokens = tokens(cur.prose);
			out.push(cur);
			span = new Set();
			continue;
		}
		if (entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
		for (const block of entry.message.content) {
			if (block.type !== "toolCall") continue;
			const text = block.name === "bash" ? String(block.arguments?.command ?? "") : ["grep", "find", "ls"].includes(block.name) ? `${block.name} ${JSON.stringify(block.arguments)}` : "";
			if (cur && SEARCH.test(text)) cur.searches.push(text);
			if (!FILE_TOOLS.has(block.name) || typeof block.arguments?.path !== "string") continue;
			const raw = block.arguments.path, path = resolve(cwd, raw);
			if (cur && cur.known.has(path) && !cur.touched.has(path)) {
				cur.reused++;
				if (!cur.prose.includes(basename(path))) {
					cur.unnamed++;
					if (cur.span.has(path)) cur.unnamedInSpan++;
					if (cur.newest.has(path)) cur.unnamedInNewest++;
					if (cur.searches.some((s) => s.includes(basename(path)))) cur.searched++;
				}
			}
			cur?.touched.add(path);
			span.add(path);
			last.set(path, ++order);
		}
	}
	return out;
}

const SUM = ["proseTokens", "listTokens", "listed", "reused", "unnamed", "unnamedInSpan", "unnamedInNewest", "searched"];
const all = { compactions: 0, spanFiles: 0, ...Object.fromEntries(SUM.map((k) => [k, 0])) };
const show = (label, row) => console.log(label.padEnd(26), Object.entries(row).map(([k, v]) => `${k}=${v}`).join(" "));
for (const [i, file] of files.entries()) {
	const rows = await windows(file);
	if (each) for (const w of rows) show(w.at ?? "?", { before: w.before, ...Object.fromEntries(SUM.map((k) => [k, w[k]])), spanFiles: w.span.size });
	const sum = { compactions: rows.length, spanFiles: rows.reduce((n, w) => n + w.span.size, 0), ...Object.fromEntries(SUM.map((k) => [k, rows.reduce((n, w) => n + w[k], 0)])) };
	for (const k in all) all[k] += sum[k];
	if (!each) show(`session ${i + 1}`, sum);
}
if (all.compactions) show("average per compaction", Object.fromEntries(Object.entries(all).filter(([k]) => k !== "compactions").map(([k, v]) => [k, (v / all.compactions).toFixed(1)])));
