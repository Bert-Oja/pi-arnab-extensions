/** The common path is a bounded SQL query. Only a free-form regex needs a worker. */
import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { AgentFilter, ListOptions, Status, TaskSummary } from "./api.ts";
import { person, type Owner } from "./identity.ts";

interface Item {
	id: number;
	subject: string;
	status: Status;
	assignee: string;
	unresolved: string;
}
interface Query { sql: string; params: (string | number)[]; limit: number }

function buildQuery(self: Owner, options: ListOptions): Query {
	const { limit = 30, status = "open", cursor } = options;
	if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Choose a list limit between 1 and 100.");
	const where: string[] = [];
	const params: (string | number)[] = [];
	if (cursor !== undefined) {
		if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) throw new Error("Invalid list cursor.");
		where.push("t.id > ?");
		params.push(Number(cursor));
	}
	function filter(field: string, value: AgentFilter) {
		if (value === "all") return;
		if (value === "self") { where.push(`${field} = ?`); params.push(self.key); return; }
		if (!Array.isArray(value) || !value.length) throw new Error('Agent filters require "self", "all", or a nonempty UUID list.');
		where.push(`${field} IN (SELECT value FROM json_each(?))`);
		params.push(JSON.stringify(value.map((id) => id.toLowerCase())));
	}
	filter("t.assignee", options.assignee ?? "self");
	filter("t.creator", options.createdBy ?? "all");
	if (status === "open" || status === "blocked") {
		where.push("t.status IN ('pending','in_progress')");
		if (status === "blocked") where.push("EXISTS (SELECT 1 FROM unresolved u WHERE u.task = t.id)");
	} else if (status !== "all") {
		where.push("t.status = ?");
		params.push(status);
	}
	const sql = `SELECT t.id, t.subject, t.status, t.assignee${options.query === undefined ? "" : ", t.description"},
		(SELECT json_group_array(u.prerequisite ORDER BY u.prerequisite) FROM unresolved u WHERE u.task = t.id) AS unresolved
		FROM tasks t ${where.length ? "WHERE " + where.join(" AND ") : ""}
		ORDER BY t.id`;
	return { sql, params, limit };
}

async function regexRows(path: string, query: Query, pattern: string): Promise<Item[]> {
	if (!pattern.length || pattern.length > 256) throw new Error("Use a regex of 1–256 characters.");
	const worker = new Worker(new URL("./query-worker.mjs", import.meta.url), {
		workerData: { path, ...query, pattern }, execArgv: [],
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await new Promise<Item[]>((resolve, reject) => {
			timer = setTimeout(() => reject(new Error("Worklist query timed out. Narrow the filters or simplify the regex.")), 1500);
			worker.once("message", (result: Item[] | null) => result ? resolve(result) : reject(new Error("Invalid regular expression.")));
			worker.once("error", () => reject(new Error("Could not search the worklist.")));
			worker.once("exit", () => reject(new Error("Search stopped without a result.")));
		});
	} finally {
		if (timer) clearTimeout(timer);
		await worker.terminate();
	}
}

function rows(db: DatabaseSync, query: Query): Item[] {
	return db.prepare(query.sql + " LIMIT ?").all(...query.params, query.limit + 1) as unknown as Item[];
}

export async function listTasks(db: DatabaseSync, path: string, self: Owner, options: ListOptions) {
	const query = buildQuery(self, options);
	const items = options.query === undefined ? rows(db, query) : await regexRows(path, query, options.query);
	const showAssignee = options.assignee !== undefined && options.assignee !== "self";
	const tasks: TaskSummary[] = items.slice(0, query.limit).map((row) => {
		const unresolvedBlockers: number[] = JSON.parse(row.unresolved);
		return {
			id: row.id, status: row.status, subject: row.subject,
			...(unresolvedBlockers.length ? { unresolvedBlockers } : {}),
			...(showAssignee ? { assignee: person(db, row.assignee, self) } : {}),
		};
	});
	return { tasks, ...(items.length > query.limit ? { cursor: String(tasks.at(-1)!.id) } : {}) };
}

export function consoleSummary(db: DatabaseSync, self: Owner) {
	// Count before the preview limit. A task waiting on several prerequisites is still
	// one blocked task, even if work had started before it became blocked.
	const counts = db.prepare(`SELECT CASE
		WHEN EXISTS (SELECT 1 FROM unresolved u WHERE u.task = t.id) THEN 'blocked'
		WHEN t.status = 'in_progress' THEN 'inProgress' ELSE 'pending' END AS bucket, count(*) AS n
		FROM tasks t WHERE t.assignee = ? AND t.status IN ('pending','in_progress') GROUP BY bucket`).all(self.key);
	const breakdown = { inProgress: 0, pending: 0, blocked: 0 };
	for (const row of counts) breakdown[row.bucket as keyof typeof breakdown] = Number(row.n);
	const open = breakdown.inProgress + breakdown.pending + breakdown.blocked;
	const preview = db.prepare(`SELECT t.id, substr(t.subject, 1, 120) AS subject, t.status,
		substr(t.description, 1, 2001) AS description, t.creator, t.created_at,
		(SELECT e.kind FROM events e WHERE e.task = t.id ORDER BY e.id LIMIT 1) AS origin,
		(SELECT CASE WHEN e.kind = 'imported' THEN json_extract(e.data, '$.legacyUpdatedAt') ELSE e.at END
		 FROM events e WHERE e.task = t.id ORDER BY e.id DESC LIMIT 1) AS updated_at
		FROM tasks t WHERE t.assignee = ? AND t.status IN ('pending','in_progress')
		ORDER BY (t.status = 'in_progress') DESC, t.id LIMIT 20`).all(self.key) as Array<{
		id: number; subject: string; status: Status; description: string; creator: string; created_at: string; updated_at: string | null; origin: string | null;
	}>;
	const waitingOn = db.prepare(`SELECT p.id, substr(p.subject, 1, 120) AS subject, p.assignee,
		CASE WHEN p.status IN ('pending','in_progress') AND EXISTS (SELECT 1 FROM unresolved b WHERE b.task = p.id)
		THEN 'blocked' ELSE p.status END AS state
		FROM unresolved u JOIN tasks p ON p.id = u.prerequisite WHERE u.task = ? ORDER BY u.prerequisite LIMIT 11`);
	const items = [], details = [];
	for (const row of preview) {
		const blockers = waitingOn.all(row.id) as Array<{ id: number; subject: string; assignee: string; state: Status | "blocked" }>;
		const waiting = blockers.slice(0, 10).map(({ id, subject, assignee, state }) => ({
			id: String(id), subject, state, ...(assignee === self.key ? { assignee: "self" } : !assignee.startsWith("@") ? { assignee } : {}),
		}));
		const id = String(row.id);
		items.push({ id, subject: row.subject, state: row.status, ...(waiting.length ? { blockedBy: waiting.map((item) => item.id) } : {}) });
		details.push({ id, createdAt: row.created_at,
			...(row.description ? { description: row.description } : {}),
			...(row.updated_at && Date.parse(row.updated_at) > Date.parse(row.created_at) ? { updatedAt: row.updated_at } : {}),
			...(row.creator !== self.key && !row.creator.startsWith("@") ? { creator: row.creator, ...(row.origin === "imported" ? { creatorInferred: true as const } : {}) } : {}),
			...(waiting.length ? { waiting } : {}),
			...(blockers.length > waiting.length ? { moreBlockers: true as const } : {}),
		});
	}
	return { open, breakdown, items, ...(details.length ? { details } : {}) };
}
