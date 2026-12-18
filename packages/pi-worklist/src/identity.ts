import type { DatabaseSync } from "node:sqlite";
import type { Person } from "./api.ts";

export interface Registration {
	sessionId: string;
	agentId: string;
	name: string;
	alias?: string;
	status: "active" | "inactive" | "deleted";
}
export interface Resolution { self: Registration | null; agents: Registration[] }
/** Undefined means the team plugin is absent. A null self is an explicit unregistered session. */
export type Resolver = (agentIds: string[]) => Promise<Resolution | undefined>;
export interface Owner { key: string; session: string; name: string | null }

// Team UUIDs and standalone session keys occupy disjoint namespaces. Never project a session key.
export const localKey = (session: string) => `@${session}`;
export const isTeam = (key: string) => !key.startsWith("@");

export function currentOwner(db: DatabaseSync, session: string): Owner {
	const row = db.prepare("SELECT agent, name FROM bindings WHERE session = ? AND until IS NULL").get(session);
	return row ? { key: String(row.agent), name: String(row.name), session } : { key: localKey(session), name: null, session };
}

/** Detect a concurrent takeover while a team lookup was awaiting I/O. A new binding increases
 * max(id); an explicit removal without a replacement changes this session's current row. */
export function bindingStamp(db: DatabaseSync, session: string) {
	const stamp = db.prepare(`SELECT max(id) AS newest,
		(SELECT id FROM bindings WHERE session = ? AND until IS NULL) AS current FROM bindings`).get(session)!;
	return { newest: Number(stamp.newest), current: stamp.current };
}

/** Only a registration observed by the owning session can establish a binding, never a roster query.
 * A team moving to a new session keeps its tasks. Reusing its old session does not confer ownership.
 * Historical events retain their original keys; these updates affect only current projections and mail.
 */
export function reconcile(db: DatabaseSync, session: string, registration: Registration | null | undefined): Owner {
	const prior = currentOwner(db, session);
	if (registration === undefined) return prior;
	const now = new Date().toISOString();
	if (registration === null) {
		if (isTeam(prior.key)) db.prepare("UPDATE bindings SET until = ? WHERE session = ? AND until IS NULL").run(now, session);
		return { key: localKey(session), name: null, session };
	}
	if (registration.sessionId !== session || registration.status !== "active") throw new Error("Team registration changed. Try again.");
	const { agentId: key, name } = registration;
	if (prior.key === key && prior.name === name) return prior;
	db.prepare("UPDATE bindings SET until = ? WHERE (session = ? OR agent = ?) AND until IS NULL").run(now, session, key);
	db.prepare(`INSERT INTO bindings(session,agent,name,since,through_event)
		VALUES(?,?,?,?,(SELECT coalesce(max(id), 0) FROM events))`).run(session, key, name, now);
	for (const field of ["creator", "assignee", "closed_by"]) {
		db.prepare(`UPDATE tasks SET ${field} = ? WHERE ${field} = ?`).run(key, localKey(session));
	}
	db.prepare("UPDATE notices SET recipient = ? WHERE recipient = ? AND delivered_at IS NULL").run(key, localKey(session));
	return { key, session, name };
}

export function destination(assignee: string | undefined, self: Owner, peers: Registration[]): Owner {
	if (assignee === undefined || assignee === "self" || assignee.toLowerCase() === self.key) return self;
	const target = peers.find((peer) => peer.agentId === assignee.toLowerCase() && peer.status === "active");
	if (!target) throw new Error("Assignment requires an active team agent UUID or self.");
	return { key: target.agentId, session: target.sessionId, name: target.name };
}

/** Attribute pre-registration events to the first binding that adopted them. Later reuse of
 * the same session must not rewrite an earlier actor. The stored event itself stays immutable. */
export function historicalPerson(db: DatabaseSync, key: string, self: Owner, event: number, name?: string | null): Person {
	if (!isTeam(key)) {
		const binding = db.prepare(`SELECT agent, name FROM bindings WHERE session = ? AND through_event >= ?
			ORDER BY through_event, id LIMIT 1`).get(key.slice(1), event);
		if (binding) return person(db, String(binding.agent), self, String(binding.name));
	}
	return person(db, key, self, name);
}

export function person(db: DatabaseSync, key: string, self: Owner, knownName?: string | null): Person {
	const mine = key === self.key;
	if (!isTeam(key)) return mine ? { name: "self", isSelf: true } : { name: "Unregistered session" };
	const name = knownName ?? db.prepare("SELECT name FROM bindings WHERE agent = ? ORDER BY id DESC LIMIT 1").get(key)?.name;
	return { name: String(name ?? "Team agent"), agentId: key, ...(mine ? { isSelf: true } : {}) };
}
