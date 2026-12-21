import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { SyntheticModelUsage, SyntheticQuotas } from "../protocol.ts";

/** The sessions directory of the Pi agent install the hub serves. */
export function sessionsRoot(env: NodeJS.ProcessEnv = process.env): string {
	return join(env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "sessions");
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const finiteNonNegative = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const percent = (value: unknown): number | undefined => {
	const n = finiteNonNegative(value);
	return n === undefined ? undefined : Math.min(100, n);
};
const isoTime = (value: unknown): string | undefined => {
	if (typeof value !== "string" || !value) return undefined;
	const at = Date.parse(value);
	return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
};
const shortText = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const text = value.replace(/\s+/g, " ").trim().slice(0, 32);
	return text || undefined;
};

/**
 * Validates the quota shapes the widget understands. Unknown fields and malformed windows are dropped, so a
 * misbehaving bridge cannot grow the stored snapshot or feed nonsense to every browser.
 */
export function cleanSyntheticQuotas(raw: unknown): SyntheticQuotas | undefined {
	if (!isRecord(raw)) return undefined;
	const out: SyntheticQuotas = {};
	const plan = raw.planWeeklyLimit;
	if (isRecord(plan)) {
		const percentRemaining = percent(plan.percentRemaining);
		if (percentRemaining !== undefined) {
			out.planWeeklyLimit = {
				percentRemaining,
				...(isoTime(plan.nextRegenAt) ? { nextRegenAt: isoTime(plan.nextRegenAt) as string } : {}),
				...(percent(plan.nextRegenPercent) !== undefined ? { nextRegenPercent: percent(plan.nextRegenPercent) as number } : {}),
			};
		}
	}
	const weekly = raw.weeklyTokenLimit;
	if (isRecord(weekly)) {
		const percentRemaining = percent(weekly.percentRemaining);
		if (percentRemaining !== undefined) {
			out.weeklyTokenLimit = {
				percentRemaining,
				...(isoTime(weekly.nextRegenAt) ? { nextRegenAt: isoTime(weekly.nextRegenAt) as string } : {}),
				...(shortText(weekly.maxCredits) ? { maxCredits: shortText(weekly.maxCredits) as string } : {}),
				...(shortText(weekly.remainingCredits) ? { remainingCredits: shortText(weekly.remainingCredits) as string } : {}),
				...(shortText(weekly.nextRegenCredits) ? { nextRegenCredits: shortText(weekly.nextRegenCredits) as string } : {}),
			};
		}
	}
	const rolling = raw.rollingFiveHourLimit;
	if (isRecord(rolling)) {
		const remaining = finiteNonNegative(rolling.remaining);
		const max = finiteNonNegative(rolling.max);
		if (remaining !== undefined && max !== undefined && max > 0) {
			out.rollingFiveHourLimit = {
				remaining,
				max,
				...(isoTime(rolling.nextTickAt) ? { nextTickAt: isoTime(rolling.nextTickAt) as string } : {}),
				...(percent(rolling.tickPercent) !== undefined ? { tickPercent: percent(rolling.tickPercent) as number } : {}),
				...(rolling.limited === true ? { limited: true } : {}),
			};
		}
	}
	const subscription = raw.subscription;
	if (isRecord(subscription)) {
		const limit = finiteNonNegative(subscription.limit);
		const requests = finiteNonNegative(subscription.requests);
		if (limit !== undefined && requests !== undefined) {
			out.subscription = {
				limit,
				requests,
				...(isoTime(subscription.renewsAt) ? { renewsAt: isoTime(subscription.renewsAt) as string } : {}),
			};
		}
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

export interface SyntheticDailyUsage {
	day: string;
	models: SyntheticModelUsage[];
	totals: Omit<SyntheticModelUsage, "model">;
	collectedAt: string;
}

interface Counters {
	requests: number;
	input: number;
	cached: number;
	output: number;
}

interface FileState {
	offset: number;
	carry: Buffer;
	models: Map<string, Counters>;
}

const emptyCounters = (): Counters => ({ requests: 0, input: 0, cached: 0, output: 0 });
const tokenCount = (value: unknown): number => {
	const n = finiteNonNegative(value);
	return n === undefined ? 0 : Math.min(Number.MAX_SAFE_INTEGER, Math.floor(n));
};

/** The current local day and the instants it starts and ends (exclusive). */
export function localDay(now: number): { day: string; start: number; end: number } {
	const date = new Date(now);
	const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
	const end = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
	const pad = (n: number) => String(n).padStart(2, "0");
	return { day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, start, end };
}

export function emptyDailyUsage(now: number): SyntheticDailyUsage {
	return { day: localDay(now).day, models: [], totals: emptyCounters(), collectedAt: new Date(now).toISOString() };
}

/** One transcript line: count a finished Synthetic assistant message if its timestamp falls in the day. */
export function ingestUsageLine(line: string, models: Map<string, Counters>, start: number, end: number): boolean {
	let entry: unknown;
	try {
		entry = JSON.parse(line);
	} catch {
		return false;
	}
	if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) return false;
	const message = entry.message;
	if (message.role !== "assistant" || message.provider !== "synthetic" || !isRecord(message.usage)) return false;
	const timestamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : typeof message.timestamp === "string" ? Date.parse(message.timestamp) : Number.NaN;
	if (!Number.isFinite(timestamp) || timestamp < start || timestamp >= end) return false;
	const model = typeof message.model === "string" && message.model.trim() ? message.model.trim().slice(0, 200) : "unknown";
	const usage = message.usage;
	const counters = models.get(model) ?? emptyCounters();
	counters.requests += 1;
	// Pi's `input` excludes cache reads and writes; cache writes are uncached input too.
	counters.input = Math.min(Number.MAX_SAFE_INTEGER, counters.input + tokenCount(usage.input) + tokenCount(usage.cacheWrite));
	counters.cached = Math.min(Number.MAX_SAFE_INTEGER, counters.cached + tokenCount(usage.cacheRead));
	counters.output = Math.min(Number.MAX_SAFE_INTEGER, counters.output + tokenCount(usage.output));
	models.set(model, counters);
	return true;
}

async function listSessionFiles(root: string): Promise<string[]> {
	const files: string[] = [];
	const walk = async (dir: string, depth: number): Promise<void> => {
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (depth < 3) await walk(path, depth + 1);
			} else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				files.push(path);
			}
		}
	};
	await walk(root, 0);
	return files;
}

export interface SyntheticUsageCollectorOptions {
	sessionsDir?: string;
	now?: () => number;
}

/**
 * Sums today's Synthetic token usage per model from the Pi transcripts under the sessions directory. Files are read
 * incrementally (only lines appended since the last snapshot), so the hub can refresh often without re-parsing
 * yesterday's conversations. Everything is derived from the transcripts; nothing here calls the network.
 */
export class SyntheticUsageCollector {
	private readonly sessionsDir: string;
	private readonly now: () => number;
	private day = "";
	private readonly files = new Map<string, FileState>();

	constructor(options: SyntheticUsageCollectorOptions = {}) {
		this.sessionsDir = options.sessionsDir ?? sessionsRoot();
		this.now = options.now ?? Date.now;
	}

	async snapshot(): Promise<SyntheticDailyUsage> {
		const now = this.now();
		const { day, start, end } = localDay(now);
		if (day !== this.day) {
			this.day = day;
			this.files.clear();
		}
		const paths = await listSessionFiles(this.sessionsDir);
		const present = new Set(paths);
		for (const path of [...this.files.keys()]) if (!present.has(path)) this.files.delete(path);

		for (const path of paths) {
			let info;
			try {
				info = await stat(path);
			} catch {
				this.files.delete(path);
				continue;
			}
			// A file untouched since before today cannot hold messages from today.
			if (info.mtimeMs < start || info.size === 0) {
				this.files.delete(path);
				continue;
			}
			let state = this.files.get(path);
			if (!state || info.size < state.offset) {
				state = { offset: 0, carry: Buffer.alloc(0), models: new Map() };
				this.files.set(path, state);
			}
			if (info.size > state.offset || state.carry.length > 0) await this.readTail(path, info.size, state, start, end);
		}

		const merged = new Map<string, Counters>();
		for (const state of this.files.values()) {
			for (const [model, counters] of state.models) {
				const total = merged.get(model) ?? emptyCounters();
				total.requests += counters.requests;
				total.input += counters.input;
				total.cached += counters.cached;
				total.output += counters.output;
				merged.set(model, total);
			}
		}
		const models: SyntheticModelUsage[] = [...merged.entries()]
			.map(([model, counters]) => ({ model, ...counters }))
			.sort((a, b) => b.input + b.cached + b.output - (a.input + a.cached + a.output) || a.model.localeCompare(b.model));
		const totals = models.reduce(
			(sum, row) => ({ requests: sum.requests + row.requests, input: sum.input + row.input, cached: sum.cached + row.cached, output: sum.output + row.output }),
			emptyCounters(),
		);
		return { day, models, totals, collectedAt: new Date(now).toISOString() };
	}

	private async readTail(path: string, size: number, state: FileState, start: number, end: number): Promise<void> {
		const handle = await open(path, "r");
		try {
			let position = state.offset;
			let carry = state.carry;
			while (position < size) {
				const buffer = Buffer.alloc(Math.min(1024 * 1024, size - position));
				const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
				if (bytesRead <= 0) break;
				position += bytesRead;
				const chunk = buffer.subarray(0, bytesRead);
				const combined = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
				let lineStart = 0;
				for (let i = 0; i < combined.length; i++) {
					if (combined[i] !== 0x0a) continue;
					const line = combined.subarray(lineStart, i).toString("utf8");
					lineStart = i + 1;
					if (line.trim()) ingestUsageLine(line, state.models, start, end);
				}
				carry = Buffer.from(combined.subarray(lineStart));
			}
			state.offset = position;
			state.carry = carry;
		} finally {
			await handle.close();
		}
	}
}
