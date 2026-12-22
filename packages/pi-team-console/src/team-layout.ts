import { createHash, randomUUID } from "node:crypto";
import { constants, fchmodSync, fchownSync, fstatSync, renameSync } from "node:fs";
import { open, rm, type FileHandle } from "node:fs/promises";

import type { LayoutEditGroup, TeamLayoutGroup } from "./protocol.ts";

export type TeamLayout = LayoutEditGroup[];

/** Only agent keys and names already available to this viewer may inform the result. */
export interface LayoutAgent {
	key: string;
	registryId?: string | undefined;
	teams: readonly string[];
	muted: boolean;
	connected: boolean;
}

const TAG = /^[a-z0-9_-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_GROUPS = 32;
const MAX_MEMBERS = 128;
const MAX_LABEL = 64;
const MAX_FILE_BYTES = 256 * 1024;

export function isLayoutAgentId(id: string): boolean { return UUID.test(id); }

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseTeamLayout(raw: unknown): TeamLayout | undefined {
	if (!isRecord(raw) || Object.keys(raw).length !== 1 || !Array.isArray(raw.groups) || raw.groups.length > MAX_GROUPS) {
		throw new Error(`team-layout.json must contain a groups array of up to ${MAX_GROUPS} entries`);
	}
	const groupIds = new Set<string>();
	const assigned = new Set<string>();
	const groups = raw.groups.map((group: unknown, index): LayoutEditGroup => {
		const field = `team-layout.json groups[${index}]`;
		if (!isRecord(group) || Object.keys(group).some((key) => !["id", "label", "lead", "members", "includeTeam"].includes(key))) {
			throw new Error(`${field}: allowed keys are id, label, lead, members and includeTeam`);
		}
		const { id, label, includeTeam } = group;
		if (typeof id !== "string" || !TAG.test(id) || groupIds.has(id)) throw new Error(`${field}: id must be unique, with 1–64 lower-case letters, digits, _ or -`);
		if (typeof label !== "string" || !label.trim() || label.trim().length > MAX_LABEL || /[\p{Cc}\p{Cf}]/u.test(label)) {
			throw new Error(`${field}: label must be 1–${MAX_LABEL} characters without controls`);
		}
		if (includeTeam !== undefined && (typeof includeTeam !== "string" || !TAG.test(includeTeam))) {
			throw new Error(`${field}: includeTeam must be a lower-case team tag`);
		}
		const readId = (rawId: unknown): string => {
			if (typeof rawId !== "string" || !UUID.test(rawId)) throw new Error(`${field}: lead and members must use registry agent UUIDs, not display names or session IDs`);
			return rawId.toLowerCase();
		};
		const lead = group.lead === undefined ? undefined : readId(group.lead);
		const entries = group.members === undefined ? [] : group.members;
		if (!Array.isArray(entries) || entries.length > MAX_MEMBERS) throw new Error(`${field}: members must be an array of up to ${MAX_MEMBERS} agent UUIDs`);
		const members = [...new Set<string>(entries.map(readId))];
		if (lead && !members.includes(lead)) members.unshift(lead);
		if (!includeTeam && !members.length) throw new Error(`${field}: provide lead, members or includeTeam`);
		for (const member of members) {
			if (assigned.has(member)) throw new Error(`${field}: an explicit agent cannot belong to more than one layout group`);
			assigned.add(member);
		}
		groupIds.add(id);
		return { id, label: label.trim(), members, ...(lead ? { lead } : {}), ...(includeTeam ? { includeTeam } : {}) };
	});
	return groups.length ? groups : undefined;
}

interface LayoutFile {
	layout: TeamLayout | undefined;
	revision: string;
	file?: { mode: number; gid: number };
}

async function readTeamLayout(path: string, editing: boolean): Promise<LayoutFile> {
	let handle: FileHandle;
	try {
		handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (editing ? constants.O_NOFOLLOW : 0));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { layout: undefined, revision: "missing" };
		throw new Error("team-layout.json could not be read");
	}
	let text: string;
	let revision: string;
	let file: NonNullable<LayoutFile["file"]>;
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.size > MAX_FILE_BYTES || (editing && stat.uid !== process.getuid?.())) throw new Error();
		file = { mode: stat.mode & 0o777, gid: stat.gid };
		const buf = Buffer.alloc(MAX_FILE_BYTES + 1);
		let offset = 0;
		while (offset < buf.length) {
			const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
			if (!bytesRead) break;
			offset += bytesRead;
		}
		if (offset > MAX_FILE_BYTES) throw new Error();
		const bytes = buf.subarray(0, offset);
		text = editing ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : bytes.toString("utf8");
		revision = createHash("sha256").update(bytes).digest("hex");
	} catch {
		throw new Error("team-layout.json must be a readable regular file of at most 256 KiB");
	} finally {
		await handle.close();
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new Error("team-layout.json is not valid JSON");
	}
	return { layout: parseTeamLayout(raw), revision, file };
}

export async function loadTeamLayout(path: string): Promise<TeamLayout | undefined> {
	return (await readTeamLayout(path, false)).layout;
}

export function openTeamLayoutDraft(path: string): Promise<LayoutFile> {
	return readTeamLayout(path, true);
}

export class LayoutDraftError extends Error {}

/** Compare the on-disk revision again immediately before replacing the file. */
export async function saveTeamLayoutDraft(path: string, revision: string, groups: TeamLayout, allowed: () => boolean): Promise<void> {
	const data = `${JSON.stringify({ groups }, null, 2)}\n`;
	if (Buffer.byteLength(data) > MAX_FILE_BYTES) throw new LayoutDraftError("The layout exceeds 256 KiB.");
	const tmp = `${path}.${randomUUID()}.tmp`;
	try {
		const handle = await open(tmp, "wx", 0o600);
		try {
			await handle.writeFile(data);
			await handle.sync();
			let current;
			try { current = await openTeamLayoutDraft(path); }
			catch { throw new LayoutDraftError("The layout changed or cannot be read. Reopen the editor before saving."); }
			if (current.revision !== revision) throw new LayoutDraftError("The layout changed. Reopen the editor before saving.");
			if (!allowed()) throw new LayoutDraftError("Layout access changed. Reopen the editor before saving.");
			// Match the existing file, including shared write access, without yielding before the rename.
			if (current.file) {
				if (fstatSync(handle.fd).gid !== current.file.gid) fchownSync(handle.fd, -1, current.file.gid);
				fchmodSync(handle.fd, current.file.mode);
			}
			renameSync(tmp, path);
		} finally { await handle.close(); }
	} finally { await rm(tmp, { force: true }).catch(() => {}); }
}

/** Explicit placement beats every tag rule; for overlapping tags, the first group wins. */
export function projectTeamLayout(layout: TeamLayout, agents: readonly LayoutAgent[]): TeamLayoutGroup[] {
	const explicit = new Map<string, LayoutEditGroup>();
	for (const group of layout) for (const member of group.members) explicit.set(member, group);
	const placed = new Map<string, LayoutAgent[]>();
	for (const agent of agents) {
		const group = (agent.registryId ? explicit.get(agent.registryId.toLowerCase()) : undefined) ??
			layout.find((entry) => entry.includeTeam !== undefined && agent.teams.includes(entry.includeTeam));
		if (!group) continue;
		const bucket = placed.get(group.id);
		if (bucket) bucket.push(agent);
		else placed.set(group.id, [agent]);
	}
	return layout.flatMap((group) => {
		const members = placed.get(group.id);
		if (!members?.length) return [];
		// If a retained row and an active row share a registry ID, prefer the active one.
		const lead = group.lead ? members.filter((member) => !member.muted && member.registryId?.toLowerCase() === group.lead) : [];
		const leadKey = (lead.find((member) => member.connected) ?? lead[0])?.key;
		return [{ id: group.id, label: group.label, memberKeys: members.map((member) => member.key), ...(leadKey ? { leadKey } : {}) }];
	});
}

/** Each grouped agent's direct lead, as registry UUIDs. Groups without a listed lead contribute nothing. */
export function layoutReportsTo(layout: TeamLayout, agents: readonly { registryId: string; teams: readonly string[] }[]): Map<string, string> {
	const groups = projectTeamLayout(layout, agents.map((agent) => ({ ...agent, key: agent.registryId, muted: false, connected: true })));
	return new Map(groups.flatMap(({ leadKey, memberKeys }) => leadKey === undefined ? [] :
		memberKeys.filter((key) => key !== leadKey).map((key): [string, string] => [key, leadKey])));
}
