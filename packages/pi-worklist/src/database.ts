import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function worklistPath(env = process.env): string {
	return join(resolve(env.PI_WORKLIST_DIR || join(env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "pi-worklist")), "worklist.db");
}

/** Synchronous only: never hold a SQLite write lock while asking another extension or sending a notice. */
export function transaction<T>(db: DatabaseSync, run: () => T, write = true): T {
	db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
	try {
		const value = run();
		db.exec("COMMIT");
		return value;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

export function openDatabase(path: string): DatabaseSync {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(path);
	try {
		db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON");
		transaction(db, () => {
			const version = db.prepare("PRAGMA user_version").get()!.user_version;
			if (version === 1) return;
			if (version !== 0) throw new Error("Unsupported worklist database version. Update pi-worklist.");
			db.exec(`
				CREATE TABLE bindings (
					id INTEGER PRIMARY KEY, session TEXT NOT NULL, agent TEXT NOT NULL, name TEXT NOT NULL,
					since TEXT NOT NULL, until TEXT, through_event INTEGER NOT NULL
				) STRICT;
				CREATE UNIQUE INDEX current_session ON bindings(session) WHERE until IS NULL;
				CREATE UNIQUE INDEX current_agent ON bindings(agent) WHERE until IS NULL;
				CREATE INDEX agent_history ON bindings(agent, id DESC);
				CREATE INDEX session_history ON bindings(session, through_event, id);

				CREATE TABLE tasks (
					id INTEGER PRIMARY KEY AUTOINCREMENT,
					subject TEXT NOT NULL, description TEXT NOT NULL,
					status TEXT NOT NULL CHECK(status IN ('pending','in_progress','completed','cancelled')),
					creator TEXT NOT NULL, creator_session TEXT NOT NULL, created_at TEXT NOT NULL,
					assignee TEXT NOT NULL, assignee_session TEXT NOT NULL, started_at TEXT,
					closed_by TEXT, closed_session TEXT, closed_at TEXT, result TEXT
				) STRICT;
				CREATE INDEX owned_tasks ON tasks(assignee, id);
				CREATE INDEX created_tasks ON tasks(creator, id);
				CREATE INDEX task_status ON tasks(status, id);
				CREATE INDEX open_tasks ON tasks(assignee, id) WHERE status IN ('pending','in_progress');
				CREATE TABLE dependencies (
					task INTEGER NOT NULL REFERENCES tasks(id), prerequisite INTEGER NOT NULL REFERENCES tasks(id),
					PRIMARY KEY (task, prerequisite), CHECK (task <> prerequisite)
				) STRICT;
				CREATE INDEX dependents ON dependencies(prerequisite, task);
				CREATE VIEW unresolved AS
					SELECT d.task, d.prerequisite FROM dependencies d JOIN tasks p ON p.id = d.prerequisite
					WHERE p.status <> 'completed';
				CREATE TABLE events (
					id INTEGER PRIMARY KEY, task INTEGER NOT NULL REFERENCES tasks(id), at TEXT NOT NULL,
					actor TEXT NOT NULL, actor_session TEXT NOT NULL, actor_name TEXT,
					kind TEXT NOT NULL, data TEXT NOT NULL
				) STRICT;
				CREATE INDEX task_history ON events(task, id);
				CREATE TABLE notices (
					id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL, body TEXT NOT NULL,
					created_at TEXT NOT NULL, lease TEXT, lease_until INTEGER, delivered_at TEXT
				) STRICT;
				CREATE INDEX pending_notices ON notices(recipient, id) WHERE delivered_at IS NULL;
				PRAGMA user_version = 1;
			`);
		});
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
