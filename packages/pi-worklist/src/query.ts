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

function buildQuery(self: Owner, options: ListOptions, workingFirst = false): Query {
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
		ORDER BY ${workingFirst ? "(t.status = 'in_progress') DESC, " : ""}t.id`;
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
	const query = buildQuery(self, { limit: 20 }, true);
	const items = rows(db, query).slice(0, 20).map((row) => {
		const blockedBy = (JSON.parse(row.unresolved) as number[]).map(String);
		return { id: String(row.id), subject: row.subject.slice(0, 120), state: row.status, ...(blockedBy.length ? { blockedBy } : {}) };
	});
	return { open, breakdown, items };
}
