import { realpath } from "node:fs/promises";
import { request } from "node:http";

import {
	consoleAgentSocket, consoleDir, isAliasIdentity, MAX_CONSOLE_ALIAS, TEAM_ALIAS_BATCH, TEAM_ALIAS_PATH,
	TEAM_ALIAS_REQUEST_BYTES, TEAM_ALIAS_RESPONSE_BYTES, type AliasIdentity,
} from "./console-alias-protocol.ts";

const TOTAL_TIMEOUT_MS = 250;

function lookup(socketPath: string, registryRoot: string, agents: AliasIdentity[], signal: AbortSignal): Promise<unknown[]> {
	const body = JSON.stringify({ registryRoot, agents });
	if (Buffer.byteLength(body) > TEAM_ALIAS_REQUEST_BYTES) return Promise.reject(new Error("Alias request too large"));
	return new Promise((resolve, reject) => {
		const req = request({
			socketPath, path: TEAM_ALIAS_PATH, method: "POST", signal, agent: false,
			headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
		}, (res) => {
			res.on("error", reject);
			if (res.statusCode !== 200) {
				res.destroy();
				reject(new Error("Alias service unavailable"));
				return;
			}
			const chunks: Buffer[] = [];
			let size = 0;
			res.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > TEAM_ALIAS_RESPONSE_BYTES) {
					res.destroy(new Error("Alias response too large"));
					return;
				}
				chunks.push(chunk);
			});
			res.on("end", () => {
				try {
					const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
					if (typeof result !== "object" || !result || !("aliases" in result) || !Array.isArray(result.aliases) || result.aliases.length > agents.length) {
						throw new Error("Invalid alias response");
					}
					resolve(result.aliases);
				} catch (error) { reject(error); }
			});
		});
		req.on("error", reject);
		req.end(body);
	});
}

/** Optional, bounded, uncached metadata. Missing/older hubs, timeouts, and invalid responses fall back to names. */
export async function readConsoleAliases(
	teamRoot: string, roster: readonly AliasIdentity[], signal?: AbortSignal, env: NodeJS.ProcessEnv = process.env,
): Promise<Map<string, string>> {
	const aliases = new Map<string, string>();
	if (!roster.length || env.PI_TEAM_CONSOLE?.trim().toLowerCase() === "off") return aliases;
	const budget = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
	const requestSignal = signal ? AbortSignal.any([budget, signal]) : budget;
	try {
		requestSignal.throwIfAborted();
		const registryRoot = await realpath(teamRoot);
		const socket = consoleAgentSocket(consoleDir(env));
		for (let offset = 0; offset < roster.length; offset += TEAM_ALIAS_BATCH) {
			requestSignal.throwIfAborted();
			const batch = roster.slice(offset, offset + TEAM_ALIAS_BATCH).filter(isAliasIdentity).map(({ agent_id, session_id }) => ({ agent_id, session_id }));
			if (!batch.length) continue;
			const requested = new Map(batch.map(({ agent_id, session_id }) => [agent_id, session_id]));
			for (const entry of await lookup(socket, registryRoot, batch, requestSignal)) {
				if (!isAliasIdentity(entry) || requested.get(entry.agent_id) !== entry.session_id || aliases.has(entry.agent_id) ||
					!("alias" in entry) || typeof entry.alias !== "string" || !entry.alias.trim() || entry.alias.length > MAX_CONSOLE_ALIAS) {
					throw new Error("Invalid alias response entry");
				}
				aliases.set(entry.agent_id, entry.alias);
			}
		}
	} catch {
		aliases.clear();
	}
	return aliases;
}
