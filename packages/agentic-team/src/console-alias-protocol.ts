// Read-only same-OS-user protocol. Never mount this route on the Console's browser listener.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const TEAM_ALIAS_PATH = "/v1/team-aliases";
export const TEAM_ALIAS_BATCH = 128;
export const TEAM_ALIAS_REQUEST_BYTES = 32 * 1024;
export const TEAM_ALIAS_RESPONSE_BYTES = 80 * 1024;
export const MAX_CONSOLE_ALIAS = 64;

export interface AliasIdentity {
	agent_id: string;
	session_id: string;
}

export interface ConsoleAlias extends AliasIdentity {
	alias: string;
}

/** The lead of the agent's Console layout group. Older hubs omit these entries; older clients ignore them. */
export interface ConsoleReportingLine {
	agent_id: string;
	reports_to: string;
}

export function isAliasIdentity(value: unknown): value is AliasIdentity {
	if (typeof value !== "object" || value === null || !("agent_id" in value) || !("session_id" in value)) return false;
	return typeof value.agent_id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.agent_id) &&
		typeof value.session_id === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(value.session_id);
}

/** Keep Console and team-tool socket discovery in sync, including the pre-rename directory. */
export function consoleDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
	const explicit = env.PI_TEAM_CONSOLE_DIR?.trim() || env.PI_WEB_UI_DIR?.trim();
	if (explicit) return explicit;
	const current = join(home, ".pi", "agent", "pi-team-console");
	const legacy = join(home, ".pi", "agent", "pi-web-ui");
	return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

export function consoleAgentSocket(dir: string): string {
	return join(dir, "state", "agent.sock");
}
