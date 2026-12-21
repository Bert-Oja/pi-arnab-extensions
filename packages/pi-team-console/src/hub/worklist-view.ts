/**
 * Read-only queries for the Console's global Tasks page. The page lists every Worklist task, so each answer is
 * filtered through the viewer: a task whose assignee the viewer may not see is neither listed nor counted, and a
 * link to it carries only its number. This file never writes to the database and never returns a session id.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { scrubSecrets } from "./scrub.ts";
import { buildSeries, dayOf, lastDays } from "./worklist-stats.ts";
import type { SeriesResult, StatsEvent, StatsTask } from "./worklist-stats.ts";

/** The database that pi-worklist writes; the same location rules as its own `worklistPath`. */
export function worklistDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
	return join(resolve(env.PI_WORKLIST_DIR || join(env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "pi-worklist")), "worklist.db");
}

export type TaskStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type TaskFilter = "all" | "open" | "blocked" | TaskStatus;
export const TASK_FILTERS: readonly TaskFilter[] = ["all", "open", "blocked", "pending", "in_progress", "completed", "cancelled"];
export const LIST_LIMIT_MAX = 100;
export const SEARCH_MAX = 100;
const LINKS_MAX = 50;
const TEXT_MAX = 8000;
const SUBJECT_MAX = 200;
const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the hub knows about the viewer. It decides who may see which assignee. */
export interface TaskViewer {
	/** True when the viewer may see work owned by this assignee key (a team agent id, or `@session`). */
	visible(owner: string): boolean;
	/** The name to show for a visible assignee, when the hub knows one. */
	name(owner: string): string | undefined;
	/** The sidebar entry that selects this assignee, when the viewer has one. Only ever asked about visible assignees. */
	key(owner: string): string | undefined;
	/** A team agent that is no longer in the team registry. Only ever asked about visible assignees. */
	retired(owner: string): boolean;
}

export class WorklistUnavailable extends Error {}

export interface TaskListQuery {
	status: TaskFilter;
	/** A task number, as typed (`1092`, `#1092`, `T#1092`). Takes precedence over text. */
	id?: number;
	text?: string;
	/** A team agent id: only that agent's tasks. */
	owner?: string;
	/** Return tasks with a number below this one. */
	before?: number;
	limit: number;
}

export interface TaskRow {
	id: number;
	subject: string;
	status: TaskStatus;
	blocked: boolean;
	assignee?: string;
	assigneeRetired?: true;
}
export interface TaskCounts { all: number; open: number; blocked: number; pending: number; in_progress: number; completed: number; cancelled: number }
export interface OwnerOption { id: string; name: string; count: number }
export interface TaskListResult {
	tasks: TaskRow[];
	counts: TaskCounts;
	owners: OwnerOption[];
	/** The last number returned, when more remain. */
	next?: number;
}
export interface TaskLink {
	id: number;
	/** Only present when the viewer may see the linked task. */
	subject?: string;
	status?: TaskStatus;
	blocked?: boolean;
	assignee?: string;
	assigneeRetired?: true;
	/** For a prerequisite: it has not been completed, so it still holds this task back. */
	holdsBack?: boolean;
}
export interface TaskDetailResult {
	id: number;
	subject: string;
	status: TaskStatus;
	blocked: boolean;
	assignee?: string;
	/** The sidebar entry for each person the viewer may select, and whether a named team agent has been retired. */
	assigneeKey?: string;
	assigneeRetired?: true;
	createdBy?: string;
	createdByKey?: string;
	createdByRetired?: true;
	createdAt: string;
	startedAt?: string;
	closedAt?: string;
	closedBy?: string;
	closedByKey?: string;
	closedByRetired?: true;
	description?: string;
	result?: string;
	truncated?: true;
	blockedBy: TaskLink[];
	blocks: TaskLink[];
	moreBlockedBy?: true;
	moreBlocks?: true;
}

export const STATS_RANGES: readonly (number | "all")[] = [14, 21, 90, "all"];
export const STATS_DAYS_MAX = 365;
export interface TaskStatsQuery {
	/** How many days to chart, ending today, or everything the viewer's tasks cover. */
	days: number | "all";
	/** A team agent id: only that agent's tasks. */
	owner?: string;
	/** The viewer's IANA time zone, so a day means their day. */
	timeZone: string;
}
export type TaskStatsResult = SeriesResult & { range: number | "all"; today: string };

interface Raw { [key: string]: string | number | bigint | null | Uint8Array }

/** Parses what a person types into the search box: a bare number or `#12` / `T#12` is a task number. */
export function parseSearch(input: string): { id?: number; text?: string } {
	const trimmed = input.trim().slice(0, SEARCH_MAX);
	if (!trimmed) return {};
	const number = /^(?:t\s*)?#?\s*([1-9][0-9]{0,15})$/i.exec(trimmed);
	if (number && Number.isSafeInteger(Number(number[1]))) return { id: Number(number[1]) };
	return { text: trimmed };
}

const OPEN = "('pending','in_progress')";
const blockedSql = (alias: string) => `(${alias}.status IN ${OPEN} AND EXISTS (SELECT 1 FROM unresolved u WHERE u.task = ${alias}.id))`;
const clip = (value: unknown, max: number): string => (typeof value === "string" ? scrubSecrets(value.replace(/\s+/g, " ").trim()).slice(0, max) : "");

export class WorklistView {
	private readonly path: string;

	constructor(path: string) {
		this.path = path;
	}

	get available(): boolean {
		return existsSync(this.path);
	}

	private open(): DatabaseSync {
		if (!this.available) throw new WorklistUnavailable("The worklist is not available on this host.");
		let db: DatabaseSync | undefined;
		try {
			db = new DatabaseSync(this.path, { readOnly: true });
			db.exec("PRAGMA busy_timeout = 2000");
			if (Number(db.prepare("PRAGMA user_version").get()?.user_version) !== 1) throw new Error("version");
			return db;
		} catch {
			db?.close();
			throw new WorklistUnavailable("The worklist could not be read. It may need an update.");
		}
	}

	private run<T>(work: (db: DatabaseSync) => T): T {
		const db = this.open();
		try {
			return work(db);
		} catch (error) {
			if (error instanceof WorklistUnavailable) throw error;
			throw new WorklistUnavailable("The worklist could not be read.");
		} finally {
			db.close();
		}
	}

	/** The assignee keys the viewer may see, and their display names where a binding records one. */
	private visibleOwners(db: DatabaseSync, viewer: TaskViewer): { keys: string[]; names: Map<string, string> } {
		const keys = (db.prepare("SELECT DISTINCT assignee FROM tasks").all() as Raw[]).map((row) => String(row.assignee)).filter((key) => viewer.visible(key));
		const names = new Map<string, string>();
		const binding = db.prepare("SELECT name FROM bindings WHERE agent = ? ORDER BY id DESC LIMIT 1");
		for (const key of keys) {
			if (key.startsWith("@")) continue;
			const name = viewer.name(key) ?? (binding.get(key)?.name as string | undefined);
			if (name) names.set(key, clip(name, 120));
		}
		return { keys, names };
	}

	private label(key: string, visible: Set<string>, names: Map<string, string>): string | undefined {
		if (!visible.has(key)) return undefined;
		return key.startsWith("@") ? "Unregistered session" : names.get(key) ?? "Team agent";
	}

	list(query: TaskListQuery, viewer: TaskViewer): TaskListResult {
		return this.run((db) => {
			const { keys, names } = this.visibleOwners(db, viewer);
			const visible = new Set(keys);
			const base: string[] = ["t.assignee IN (SELECT value FROM json_each(?))"];
			const baseParams: (string | number)[] = [JSON.stringify(keys)];
			// Asking for one task by number means that task, whatever else is selected.
			if (query.id === undefined && query.owner !== undefined) {
				if (!TEAM_ID.test(query.owner)) return { tasks: [], counts: zero(), owners: [] };
				base.push("t.assignee = ?");
				baseParams.push(query.owner);
			}
			if (query.id !== undefined) { base.push("t.id = ?"); baseParams.push(query.id); }
			else if (query.text) {
				const needle = query.text.toLowerCase();
				base.push("(instr(lower(t.subject), ?) > 0 OR instr(lower(t.description), ?) > 0)");
				baseParams.push(needle, needle);
			}
			const filtered = [...base];
			const params = [...baseParams];
			switch (query.id === undefined ? query.status : "all") {
				case "all": break;
				case "open": filtered.push(`t.status IN ${OPEN}`); break;
				case "blocked": filtered.push(blockedSql("t")); break;
				default: filtered.push("t.status = ?"); params.push(query.status);
			}
			if (query.before !== undefined) { filtered.push("t.id < ?"); params.push(query.before); }
			const limit = Math.max(1, Math.min(LIST_LIMIT_MAX, Math.floor(query.limit)));
			const rows = db.prepare(`SELECT t.id, t.subject, t.status, t.assignee, ${blockedSql("t")} AS blocked
				FROM tasks t WHERE ${filtered.join(" AND ")} ORDER BY t.id DESC LIMIT ?`).all(...params, limit + 1) as Raw[];
			const page = rows.slice(0, limit);
			const tasks: TaskRow[] = page.map((row) => {
				const assignee = this.label(String(row.assignee), visible, names);
				return { id: Number(row.id), subject: clip(row.subject, SUBJECT_MAX) || "(untitled task)", status: row.status as TaskStatus, blocked: Number(row.blocked) === 1,
					...(assignee ? { assignee } : {}), ...(assignee && viewer.retired(String(row.assignee)) ? { assigneeRetired: true as const } : {}) };
			});
			const counts = zero();
			const tally = db.prepare(`SELECT t.status AS status, ${blockedSql("t")} AS blocked, count(*) AS n FROM tasks t WHERE ${base.join(" AND ")} GROUP BY 1, 2`).all(...baseParams) as Raw[];
			for (const row of tally) {
				const n = Number(row.n), status = row.status as TaskStatus;
				counts.all += n;
				counts[status] += n;
				if (status === "pending" || status === "in_progress") counts.open += n;
				if (Number(row.blocked) === 1) counts.blocked += n;
			}
			// The agent filter lists who owns tasks, not who matches the current search.
			const perOwner = db.prepare("SELECT assignee, count(*) AS n FROM tasks WHERE assignee IN (SELECT value FROM json_each(?)) GROUP BY assignee").all(JSON.stringify(keys.filter((key) => !key.startsWith("@")))) as Raw[];
			const owners = perOwner.map((row) => ({ id: String(row.assignee), name: names.get(String(row.assignee)) ?? "Team agent", count: Number(row.n) }))
				.sort((a, b) => a.name.localeCompare(b.name));
			return { tasks, counts, owners, ...(rows.length > limit ? { next: tasks.at(-1)!.id } : {}) };
		});
	}

	/** Open tasks per day by status, for the tasks the viewer may see. See worklist-stats.ts for what the records can say. */
	stats(query: TaskStatsQuery, viewer: TaskViewer, now = Date.now()): TaskStatsResult {
		return this.run((db) => {
			const { keys } = this.visibleOwners(db, viewer);
			const owner = query.owner !== undefined && TEAM_ID.test(query.owner) ? query.owner : undefined;
			if (query.owner !== undefined && !owner) return { days: [], range: query.days, today: dayOf(now, query.timeZone) };
			const shown = new Set(owner ? keys.filter((key) => key === owner) : keys);
			const imported = new Map<number, StatsTask["imported"]>();
			for (const row of db.prepare("SELECT task, at, data FROM events WHERE kind = 'imported'").all() as Raw[]) {
				try {
					const data = JSON.parse(String(row.data)) as { status?: unknown; legacyUpdatedAt?: unknown };
					imported.set(Number(row.task), { at: String(row.at), status: String(data.status), ...(typeof data.legacyUpdatedAt === "string" ? { updatedAt: data.legacyUpdatedAt } : {}) });
				} catch {
					imported.set(Number(row.task), { at: String(row.at), status: "pending" });
				}
			}
			const prerequisites = new Map<number, number[]>();
			for (const row of db.prepare("SELECT task, prerequisite FROM dependencies").all() as Raw[]) {
				const list = prerequisites.get(Number(row.task));
				if (list) list.push(Number(row.prerequisite));
				else prerequisites.set(Number(row.task), [Number(row.prerequisite)]);
			}
			const tasks: StatsTask[] = (db.prepare("SELECT id, assignee, status, created_at, started_at, closed_at FROM tasks").all() as Raw[]).map((row) => {
				const id = Number(row.id);
				return { id, visible: shown.has(String(row.assignee)), status: row.status as StatsTask["status"], createdAt: String(row.created_at),
					...(typeof row.started_at === "string" ? { startedAt: row.started_at } : {}), ...(typeof row.closed_at === "string" ? { closedAt: row.closed_at } : {}),
					prerequisites: prerequisites.get(id) ?? [], ...(imported.has(id) ? { imported: imported.get(id)! } : {}) };
			});
			const events = db.prepare("SELECT task, at, kind FROM events WHERE kind IN ('completed','cancelled','reopened','in_progress','pending')").all() as unknown as StatsEvent[];
			const today = dayOf(now, query.timeZone);
			let count = typeof query.days === "number" ? query.days : STATS_DAYS_MAX;
			if (query.days === "all") {
				const firsts = tasks.filter((task) => task.visible).map((task) => Date.parse(task.createdAt)).filter(Number.isFinite);
				if (firsts.length) count = Math.max(1, Math.min(STATS_DAYS_MAX, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dayOf(Math.min(...firsts), query.timeZone)}T00:00:00Z`)) / 86_400_000) + 1));
				else count = 1;
			}
			count = Math.max(1, Math.min(STATS_DAYS_MAX, Math.floor(count)));
			return { ...buildSeries({ tasks, events, days: lastDays(today, count), timeZone: query.timeZone, now }), range: query.days, today };
		});
	}

	detail(id: number, viewer: TaskViewer): TaskDetailResult | undefined {
		return this.run((db) => {
			const row = db.prepare(`SELECT t.*, ${blockedSql("t")} AS blocked FROM tasks t WHERE t.id = ?`).get(id) as Raw | undefined;
			if (!row || !viewer.visible(String(row.assignee))) return undefined;
			const { keys, names } = this.visibleOwners(db, viewer);
			const visible = new Set(keys);
			const person = (key: unknown): string | undefined => {
				if (typeof key !== "string") return undefined;
				if (visible.has(key)) return this.label(key, visible, names);
				// Creators and closers need not be assignees of any task; ask the viewer directly.
				if (!viewer.visible(key)) return undefined;
				return key.startsWith("@") ? "Unregistered session" : viewer.name(key) ?? "Team agent";
			};
			/** What a click on the person does, and whether to say they are retired. Only for people the viewer may see. */
			const mark = (key: unknown, name: string | undefined): { key?: string; retired?: true } => {
				if (typeof key !== "string" || !name) return {};
				const entry = viewer.key(key);
				return { ...(entry ? { key: entry } : {}), ...(viewer.retired(key) ? { retired: true as const } : {}) };
			};
			const links = (sql: string): { links: TaskLink[]; more: boolean } => {
				const found = db.prepare(sql).all(id, LINKS_MAX + 1) as Raw[];
				return {
					more: found.length > LINKS_MAX,
					links: found.slice(0, LINKS_MAX).map((link) => {
						const owner = String(link.assignee);
						if (!visible.has(owner)) return { id: Number(link.id) };
						const assignee = this.label(owner, visible, names);
						return { id: Number(link.id), subject: clip(link.subject, SUBJECT_MAX) || "(untitled task)", status: link.status as TaskStatus,
							blocked: Number(link.blocked) === 1, holdsBack: link.status !== "completed", ...(assignee ? { assignee } : {}),
							...(assignee && viewer.retired(owner) ? { assigneeRetired: true as const } : {}) };
					}),
				};
			};
			const columns = `o.id, o.subject, o.status, o.assignee, ${blockedSql("o")} AS blocked`;
			const waitingOn = links(`SELECT ${columns} FROM dependencies d JOIN tasks o ON o.id = d.prerequisite WHERE d.task = ? ORDER BY o.id LIMIT ?`);
			const dependents = links(`SELECT ${columns} FROM dependencies d JOIN tasks o ON o.id = d.task WHERE d.prerequisite = ? ORDER BY o.id LIMIT ?`);
			for (const link of dependents.links) delete link.holdsBack;
			const long = (value: unknown): { text?: string; truncated: boolean } => {
				if (typeof value !== "string" || !value.trim()) return { truncated: false };
				const text = scrubSecrets(value.trim());
				return text.length > TEXT_MAX ? { text: `${text.slice(0, TEXT_MAX - 1)}…`, truncated: true } : { text, truncated: false };
			};
			const description = long(row.description), result = long(row.result);
			const assignee = person(row.assignee), createdBy = person(row.creator), closedBy = person(row.closed_by);
			const assigneeMark = mark(row.assignee, assignee), createdMark = mark(row.creator, createdBy), closedMark = mark(row.closed_by, closedBy);
			return {
				id,
				subject: clip(row.subject, SUBJECT_MAX) || "(untitled task)",
				status: row.status as TaskStatus,
				blocked: Number(row.blocked) === 1,
				...(assignee ? { assignee } : {}),
				...(assigneeMark.key ? { assigneeKey: assigneeMark.key } : {}),
				...(assigneeMark.retired ? { assigneeRetired: true as const } : {}),
				...(createdBy ? { createdBy } : {}),
				...(createdMark.key ? { createdByKey: createdMark.key } : {}),
				...(createdMark.retired ? { createdByRetired: true as const } : {}),
				createdAt: String(row.created_at),
				...(typeof row.started_at === "string" ? { startedAt: row.started_at } : {}),
				...(typeof row.closed_at === "string" ? { closedAt: row.closed_at } : {}),
				...(closedBy ? { closedBy } : {}),
				...(closedMark.key ? { closedByKey: closedMark.key } : {}),
				...(closedMark.retired ? { closedByRetired: true as const } : {}),
				...(description.text ? { description: description.text } : {}),
				...(result.text ? { result: result.text } : {}),
				...(description.truncated || result.truncated ? { truncated: true as const } : {}),
				blockedBy: waitingOn.links,
				blocks: dependents.links,
				...(waitingOn.more ? { moreBlockedBy: true as const } : {}),
				...(dependents.more ? { moreBlocks: true as const } : {}),
			};
		});
	}
}

function zero(): TaskCounts {
	return { all: 0, open: 0, blocked: 0, pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
}
