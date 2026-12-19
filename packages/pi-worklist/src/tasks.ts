import type { DatabaseSync } from "node:sqlite";
import type { Change, CreateOptions, Status, TaskDetail, UpdateOptions } from "./api.ts";
import { destination, historicalPerson, person, type Owner, type Registration } from "./identity.ts";
import { Notifications } from "./notifications.ts";

export interface Row {
	id: number;
	subject: string;
	description: string;
	status: Status;
	creator: string;
	assignee: string;
	created_at: string;
	started_at: string | null;
	closed_by: string | null;
	closed_at: string | null;
	result: string | null;
}
export const open = (status: Status) => status === "pending" || status === "in_progress";

function task(db: DatabaseSync, id: number): Row {
	const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
	if (!row) throw new Error(`Task T#${id} does not exist.`);
	return row as unknown as Row;
}

function subject(input: string): string {
	const clean = input.trim().replace(/\s+/g, " ");
	if (!clean) throw new Error("A task needs a nonempty subject.");
	return clean;
}

export function unresolved(db: DatabaseSync, id: number): number[] {
	return db.prepare("SELECT prerequisite FROM unresolved WHERE task = ? ORDER BY prerequisite").all(id).map((r) => Number(r.prerequisite));
}

function dependencies(db: DatabaseSync, id: number): number[] {
	return db.prepare("SELECT prerequisite FROM dependencies WHERE task = ? ORDER BY prerequisite").all(id).map((r) => Number(r.prerequisite));
}

function dependents(db: DatabaseSync, id: number): number[] {
	return db.prepare("SELECT task FROM dependencies WHERE prerequisite = ? ORDER BY task").all(id).map((r) => Number(r.task));
}

function changeLinks(db: DatabaseSync, id: number, add: number[] = [], remove: number[] = []) {
	const added: number[] = [], removed: number[] = [];
	for (const other of remove) {
		if (add.includes(other)) throw new Error(`Cannot both add and remove T#${other}.`);
		if (db.prepare("DELETE FROM dependencies WHERE task = ? AND prerequisite = ?").run(id, other).changes) removed.push(other);
	}
	for (const other of add) {
		task(db, other);
		const cycle = db.prepare(`WITH RECURSIVE ancestors(id) AS (
			SELECT ? UNION SELECT d.prerequisite FROM dependencies d JOIN ancestors a ON a.id = d.task
		) SELECT 1 FROM ancestors WHERE id = ?`).get(other, id);
		if (cycle) throw new Error(`T#${id} cannot depend on T#${other}: this would create a cycle.`);
		if (db.prepare("INSERT OR IGNORE INTO dependencies(task, prerequisite) VALUES(?,?)").run(id, other).changes) added.push(other);
	}
	return { added, removed };
}

/** All operations on one ChangeSet run in a single BEGIN IMMEDIATE transaction. */
export class ChangeSet {
	private readonly db: DatabaseSync;
	private readonly actor: Owner;
	private readonly peers: Registration[];
	private readonly notices: Notifications;
	private readonly now = new Date().toISOString();

	constructor(db: DatabaseSync, actor: Owner, peers: Registration[]) {
		this.db = db;
		this.actor = actor;
		this.peers = peers;
		this.notices = new Notifications(actor);
	}
	private record(id: number, kind: string, data: Record<string, unknown> = {}): void {
		this.db.prepare("INSERT INTO events(task,at,actor,actor_session,actor_name,kind,data) VALUES(?,?,?,?,?,?,?)")
			.run(id, this.now, this.actor.key, this.actor.session, this.actor.name, kind, JSON.stringify(data));
	}
	private finish(id: number): Change {
		const count = this.notices.queue(this.db, this.now);
		return count ? { id, notificationsQueued: count } : { id };
	}
	create(options: CreateOptions): Change {
		const assignee = destination(options.assignee, this.actor, this.peers);
		const id = Number(this.db.prepare(`INSERT INTO tasks(subject,description,status,creator,creator_session,created_at,assignee,assignee_session)
			VALUES (?,?,'pending',?,?,?,?,?)`).run(subject(options.subject), options.description ?? "", this.actor.key, this.actor.session,
			this.now, assignee.key, assignee.session).lastInsertRowid);
		const { added } = changeLinks(this.db, id, options.blockedBy);
		const current = task(this.db, id);
		const blockers = unresolved(this.db, id);
		this.record(id, "created", { subject: current.subject, assigneeKey: assignee.key, assigneeName: assignee.name,
			assigneeSession: assignee.session, status: "pending", blockedBy: added });
		this.notices.assignment(current, undefined, blockers);
		if (added.length) this.notices.dependencies(current, added.map((other) => task(this.db, other)), [], blockers, false);
		if (blockers.length) this.record(id, "blocked", { unresolvedBlockers: blockers });
		else if (added.length && current.assignee !== this.actor.key) this.notices.ready(current);
		return this.finish(id);
	}
	update(options: UpdateOptions): Change {
		const id = options.taskId;
		const previous = task(this.db, id);
		const fields = Object.keys(options).filter((key) => key !== "taskId");
		if (!fields.length) throw new Error("Supply a field to update.");
		if (previous.assignee !== this.actor.key) {
			// Anyone may reassign open work, or change which tasks it waits on. Both are told to its assignee, and neither is combined with the other.
			const reassignOnly = fields.every((key) => key === "assignee");
			const dependenciesOnly = fields.every((key) => key === "addBlockedBy" || key === "removeBlockedBy");
			if (!open(previous.status) || !(reassignOnly || dependenciesOnly)) {
				throw new Error(`Only the assignee can edit T#${id}. Reassign open work or change its prerequisites separately first.`);
			}
		}
		const nextStatus = options.status ?? previous.status;
		const changing = previous.status !== nextStatus;
		const closing = changing && !open(nextStatus);
		const reopening = changing && open(nextStatus) && !open(previous.status);
		if (!open(previous.status) && !reopening && (changing || fields.some((field) => field !== "status"))) {
			throw new Error(`Reopen T#${id} before editing closed work.`);
		}
		if (options.result !== undefined && !closing) throw new Error("Supply a result when completing or cancelling a task.");
		if (options.assignee !== undefined && (!open(previous.status) || closing)) throw new Error("Reassign open work separately from closing or reopening it.");
		const result = options.result?.trim() || null;
		if (closing && previous.creator !== previous.assignee && !result) {
			throw new Error(`Include a result for delegated task T#${id}. Its creator will be notified.`);
		}
		const before = unresolved(this.db, id);
		const { added, removed } = changeLinks(this.db, id, options.addBlockedBy, options.removeBlockedBy);
		if (added.length || removed.length) this.record(id, "dependencies", { added, removed });
		const changedLinks = { added: added.map((other) => task(this.db, other)), removed: removed.map((other) => task(this.db, other)) };
		const newSubject = options.subject === undefined ? previous.subject : subject(options.subject);
		const description = options.description ?? previous.description;
		if (newSubject !== previous.subject || description !== previous.description) {
			this.db.prepare("UPDATE tasks SET subject = ?, description = ? WHERE id = ?").run(newSubject, description, id);
			this.record(id, "edited", { subject: newSubject, descriptionChanged: description !== previous.description });
		}
		if (options.assignee !== undefined) {
			const owner = destination(options.assignee, this.actor, this.peers);
			if (owner.key !== previous.assignee) {
				this.db.prepare("UPDATE tasks SET assignee = ?, assignee_session = ? WHERE id = ?").run(owner.key, owner.session, id);
				this.record(id, "assigned", { assigneeKey: owner.key, assigneeName: owner.name, assigneeSession: owner.session });
			}
		}
		if (changing) {
			const started = nextStatus === "in_progress" ? previous.started_at ?? this.now : previous.started_at;
			this.db.prepare(`UPDATE tasks SET status = ?, started_at = ?, closed_at = ?, closed_by = ?, closed_session = ?, result = ? WHERE id = ?`)
				.run(nextStatus, started, closing ? this.now : null, closing ? this.actor.key : null, closing ? this.actor.session : null, result, id);
			this.record(id, reopening ? "reopened" : nextStatus, { from: previous.status, status: nextStatus, ...(result ? { result } : {}) });
		}
		const current = task(this.db, id);
		if (closing) this.notices.closed(current);
		if (open(nextStatus)) {
			const after = unresolved(this.db, id);
			this.notices.assignment(current, previous.assignee, after);
			if (added.length || removed.length) this.notices.dependencies(current, changedLinks.added, changedLinks.removed, after, true);
			if ((reopening || !before.length) && after.length) this.record(id, "blocked", { unresolvedBlockers: after });
			if (!after.length && (before.length || added.length)) {
				if (before.length) this.record(id, "unblocked");
				// The assignee who just cleared the last prerequisite already knows.
				if (current.assignee !== this.actor.key) this.notices.ready(current);
			}
		}
		if (changing && (closing || reopening)) this.propagate(current, previous.status);
		return this.finish(id);
	}
	private propagate(prerequisite: Row, previous: Status): void {
		for (const id of dependents(this.db, prerequisite.id)) {
			const dependent = task(this.db, id);
			if (!open(dependent.status)) continue;
			const remaining = unresolved(this.db, id);
			if (!remaining.length) {
				this.record(id, "unblocked", { prerequisite: prerequisite.id });
				this.notices.ready(dependent);
			} else if (prerequisite.status === "cancelled") {
				this.notices.prerequisite(dependent, prerequisite, true);
			} else if (previous === "completed" && remaining.length === 1) {
				this.record(id, "blocked", { unresolvedBlockers: remaining });
				this.notices.prerequisite(dependent, prerequisite, false);
			}
		}
	}
}

function history(db: DatabaseSync, id: number, actor: Owner) {
	return db.prepare("SELECT id,at,actor,actor_name,kind,data FROM events WHERE task = ? ORDER BY id").all(id).map((event) => {
		const { assigneeKey, assigneeName, assigneeSession: _session, ...data } = JSON.parse(String(event.data));
		return {
			at: event.at, kind: event.kind,
			actor: historicalPerson(db, String(event.actor), actor, Number(event.id), event.actor_name as string | null),
			...(assigneeKey ? { assignee: historicalPerson(db, assigneeKey, actor, Number(event.id), assigneeName) } : {}), ...data,
		};
	});
}

export function detail(db: DatabaseSync, actor: Owner, id: number, withHistory: boolean): TaskDetail {
	const row = task(db, id);
	const blockedBy = dependencies(db, id), blocks = dependents(db, id), unresolvedBlockers = unresolved(db, id);
	const output: TaskDetail = {
		id, subject: row.subject, status: row.status, createdAt: row.created_at,
		createdBy: person(db, row.creator, actor), assignee: person(db, row.assignee, actor),
		...(row.description ? { description: row.description } : {}),
		...(row.started_at ? { startedAt: row.started_at } : {}),
		...(row.result ? { result: row.result } : {}),
		...(blockedBy.length ? { blockedBy } : {}), ...(blocks.length ? { blocks } : {}),
		...(unresolvedBlockers.length ? { unresolvedBlockers } : {}),
		...(withHistory ? { history: history(db, id, actor) } : {}),
	};
	if (row.closed_by && row.closed_at) {
		const by = person(db, row.closed_by, actor);
		if (row.status === "completed") { output.completedBy = by; output.completedAt = row.closed_at; }
		else { output.cancelledBy = by; output.cancelledAt = row.closed_at; }
	}
	return output;
}
