import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { TASK_ITEMS_MAX, taskBreakdownFor } from "../protocol.ts";
import type { TaskBreakdown, TaskItem, TaskState, WorklistTaskDetail } from "../protocol.ts";
import { cleanWorklistTaskDetails } from "../task-details.ts";

export interface TaskSummary {
	open: number;
	done: number;
	breakdown?: TaskBreakdown;
	items: TaskItem[];
	details?: WorklistTaskDetail[];
}

const MAX_FILE_BYTES = 2_000_000;
const STATES: readonly string[] = ["pending", "in_progress", "completed"];
const isDecimalId = (value: unknown): value is string => typeof value === "string" && /^[0-9]+$/.test(value);
const clip = (value: unknown, n: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, n) : "");

/** Maps the worklist's personal open-task snapshot to the existing Console status. */
export function summariseWorklist(data: unknown): TaskSummary | undefined {
	if (!data || typeof data !== "object") return undefined;
	const { open, items: rows, breakdown: raw, details: rawDetails } = data as { open?: unknown; items?: unknown; breakdown?: unknown; details?: unknown };
	if (typeof open !== "number" || !Number.isSafeInteger(open) || open < 0 || !Array.isArray(rows)) return undefined;
	const items: TaskItem[] = [];
	for (const row of rows) {
		if (items.length >= Math.min(open, TASK_ITEMS_MAX)) break;
		const { id, subject, state, blockedBy } = (row ?? {}) as Partial<Record<keyof TaskItem, unknown>>;
		if (!isDecimalId(id) || (state !== "pending" && state !== "in_progress")) continue;
		// The worklist supplies unresolved blockers, which may belong to another assignee or fall outside these rows.
		const blockers = Array.isArray(blockedBy) ? blockedBy.slice(0, 10).filter(isDecimalId) : [];
		items.push({ id, subject: clip(subject, 120) || "(untitled task)", state, ...(blockers.length ? { blockedBy: blockers } : {}) });
	}
	const breakdown = taskBreakdownFor(raw, open);
	const details = cleanWorklistTaskDetails(rawDetails, items);
	return { open, done: 0, items, ...(breakdown ? { breakdown } : {}), ...(details.length ? { details } : {}) };
}

/** Where pi-tasks writes this session's JSON file, most likely first. Project-wide and in-memory scopes are not shown. */
export function taskFileCandidates(cwd: string, sessionId: string, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
	const override = env.PI_TASKS;
	if (override === "off") return [];
	if (override) {
		if (isAbsolute(override)) return [override];
		if (override.startsWith(".")) return [resolve(cwd, override)];
		return [join(home, ".pi", "tasks", `${override}.json`)];
	}
	const key = `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	const agentDir = env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
	return [join(cwd, ".pi", "tasks", `tasks-${sessionId}.json`), join(agentDir, "tasks", "sessions", key, `tasks-${sessionId}.json`)];
}

const idOrder = (a: string, b: string): number => (Number(a) - Number(b) || a.localeCompare(b));

/** Turns the file's content into the summary; anything unusable gives undefined. */
export function summariseTasks(data: unknown, max: number = TASK_ITEMS_MAX): TaskSummary | undefined {
	const list = (data as { tasks?: unknown } | null)?.tasks;
	if (!Array.isArray(list)) return undefined;
	const tasks = list.filter(
		(t): t is Record<string, unknown> => Boolean(t) && typeof t === "object" && typeof (t as Record<string, unknown>).id === "string" && STATES.includes((t as Record<string, unknown>).status as string),
	);
	const openIds = new Set(tasks.filter((t) => t.status !== "completed").map((t) => t.id as string));
	const rank: Record<string, number> = { in_progress: 0, pending: 1, completed: 2 };
	const sorted = [...tasks].sort((a, b) => rank[a.status as string]! - rank[b.status as string]! || (a.status === "completed" ? idOrder(b.id as string, a.id as string) : idOrder(a.id as string, b.id as string)));
	const items = sorted.slice(0, max).map((t): TaskItem => {
		const blockedBy = Array.isArray(t.blockedBy) ? t.blockedBy.filter((id): id is string => typeof id === "string" && openIds.has(id)) : [];
		const owner = clip(t.owner, 60);
		return {
			id: t.id as string,
			subject: clip(t.subject, 120) || "(untitled task)",
			state: t.status as TaskState,
			...(t.status !== "completed" && blockedBy.length ? { blockedBy } : {}),
			...(owner ? { owner } : {}),
		};
	});
	return { open: openIds.size, done: tasks.length - openIds.size, items };
}

/** Remembers the last file stamp, so an unchanged file is not read again. */
export class TaskReader {
	private stamp = "";

	/** The summary when the file changed since the last call, `null` when nothing is on disk, undefined when unchanged or unreadable. */
	read(files: string[]): TaskSummary | null | undefined {
		const file = files.find((f) => existsSync(f));
		if (!file) {
			const changed = this.stamp !== "none";
			this.stamp = "none";
			return changed ? null : undefined;
		}
		try {
			const info = statSync(file);
			const stamp = `${file}:${info.mtimeMs}:${info.size}`;
			if (stamp === this.stamp || info.size > MAX_FILE_BYTES) return undefined;
			const summary = summariseTasks(JSON.parse(readFileSync(file, "utf8")));
			if (!summary) return undefined;
			this.stamp = stamp;
			return summary;
		} catch {
			return undefined; // being replaced or unreadable: try again at the next trigger
		}
	}

	forget(): void {
		this.stamp = "";
	}
}
