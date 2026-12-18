import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./database.ts";
import { currentOwner, type Owner } from "./identity.ts";
import type { Status } from "./api.ts";

interface Task { id: number; subject: string; creator: string; assignee: string; status: Status; result: string | null }
const title = (task: Task) => `T#${task.id} — ${task.subject}`;
const blockers = (ids: number[]) => ids.length ? ` Blocked by ${ids.map((id) => `T#${id}`).join(", ")}.` : "";

/** Notification matrix (ADR 0001). Decisions run inside the task transaction, not on delivery.
 * - Self-creation, ordinary edits and repeated transitions are silent.
 * - Assignment informs the new and former owners, except the actor. Include outstanding blockers.
 * - Closing delegated work informs its creator, with the result, including cancellation.
 * - An open dependent becomes ready only after its LAST blocker clears. Attaching an already
 *   completed prerequisite to a ready task also signals readiness. A later reopen can block it again.
 * - Cancellation is NOT completion: inform affected owners, do not unblock or cascade cancellation.
 * - Readiness is for the current assignee, even when they caused it. Coalesce per recipient per change.
 */
export class Notifications {
	private readonly pending = new Map<string, string[]>();
	private readonly actor: Owner;
	constructor(actor: Owner) { this.actor = actor; }

	private add(key: string, body: string): void {
		const parts = this.pending.get(key) ?? [];
		parts.push(body);
		this.pending.set(key, parts);
	}
	assignment(task: Task, old: string | undefined, unresolved: number[]): void {
		if (old === task.assignee) return;
		if (task.assignee !== this.actor.key) {
			this.add(task.assignee, `${this.actor.name ?? "Another session"} assigned you ${title(task)}.${blockers(unresolved)}`);
		}
		if (old && old !== this.actor.key) this.add(old, `${title(task)} was reassigned. It is no longer yours.`);
	}
	closed(task: Task): void {
		if (task.creator !== task.assignee) this.add(task.creator,
			`${this.actor.name ?? "Another session"} ${task.status} ${title(task)}.\n${task.result}`);
	}
	ready(task: Task): void { this.add(task.assignee, `${title(task)} is ready. No unresolved prerequisites remain.`); }
	prerequisite(task: Task, prerequisite: Task, cancelled: boolean): void {
		const action = cancelled ? "was cancelled; review the dependency" : "reopened";
		this.add(task.assignee, `${title(prerequisite)} ${action}. ${title(task)} is blocked.`);
	}
	queue(db: DatabaseSync, now: string): number {
		const insert = db.prepare("INSERT INTO notices(recipient,body,created_at) VALUES(?,?,?)");
		for (const [recipient, parts] of this.pending) insert.run(recipient, parts.join("\n\n"), now);
		return this.pending.size;
	}
}

export function hasNotices(db: DatabaseSync, session: string): boolean {
	return !!db.prepare(`SELECT 1 FROM notices WHERE recipient = ? AND delivered_at IS NULL AND
		(lease_until IS NULL OR lease_until <= ?) LIMIT 1`).get(currentOwner(db, session).key, Date.now());
}

/** SQLite is the durable inbox for task events, independent of the team message/reply namespace.
 * Claim before native dispatch, acknowledge after acceptance. A crash between dispatch and ack
 * can redeliver a notice, never a task mutation. An abandoned lease expires on the next drain.
 */
export function drainNotices(db: DatabaseSync, session: string, send: (id: number, body: string) => void): void {
	const now = Date.now();
	const lease = randomUUID();
	const claimed = transaction(db, () => {
		const owner = currentOwner(db, session);
		return db.prepare(`UPDATE notices SET lease = ?, lease_until = ? WHERE id IN (
			SELECT id FROM notices WHERE recipient = ? AND delivered_at IS NULL AND (lease_until IS NULL OR lease_until <= ?)
			ORDER BY id LIMIT 20) RETURNING id, body`).all(lease, now + 30_000, owner.key, now);
	});
	try {
		for (const row of claimed.sort((a, b) => Number(a.id) - Number(b.id))) {
			send(Number(row.id), String(row.body));
			db.prepare("UPDATE notices SET delivered_at = ?, lease = NULL, lease_until = NULL WHERE id = ? AND lease = ?")
				.run(new Date().toISOString(), Number(row.id), lease);
		}
	} catch (error) {
		db.prepare("UPDATE notices SET lease = NULL, lease_until = NULL WHERE lease = ?").run(lease);
		throw error;
	}
}
