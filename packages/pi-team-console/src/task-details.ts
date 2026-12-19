import { TASK_ITEMS_MAX } from "./protocol.ts";
import type { TaskBlockerState, TaskItem, WorklistTaskDetail } from "./protocol.ts";

const BLOCKER_MAX = 10;
const DESCRIPTION_MAX = 2000;
const body = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const idOf = (value: unknown): value is string => typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
const states = new Set<TaskBlockerState>(["pending", "in_progress", "blocked", "cancelled"]);
function teamId(value: unknown): string | undefined {
	return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : undefined;
}
function timestamp(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > 35 || !/^\d{4}-\d\d-\d\dT/.test(value)) return undefined;
	const instant = Date.parse(value);
	return Number.isFinite(instant) ? new Date(instant).toISOString() : undefined;
}

/** Keep private metadata bounded and attached only to the corresponding open preview row. */
export function cleanWorklistTaskDetails(raw: unknown, items: readonly TaskItem[]): WorklistTaskDetail[] {
	if (!Array.isArray(raw)) return [];
	const byId = new Map(items.filter(({ state }) => state !== "completed").map((item) => [item.id, item]));
	const result: WorklistTaskDetail[] = [];
	for (const entry of raw.slice(0, TASK_ITEMS_MAX)) {
		const { id, createdAt: rawCreated, updatedAt: rawUpdated, description, creator: rawCreator, creatorInferred, waiting, moreBlockers } = body(entry);
		const row = idOf(id) ? byId.get(id) : undefined;
		const createdAt = timestamp(rawCreated);
		if (!row || !createdAt) continue;
		byId.delete(row.id);
		const updatedAt = timestamp(rawUpdated);
		const creator = teamId(rawCreator);
		const text = typeof description === "string" ? description.slice(0, DESCRIPTION_MAX + 1).trim() : "";
		const validIds = new Set(row.blockedBy);
		const links: NonNullable<WorklistTaskDetail["waiting"]> = [];
		for (const value of Array.isArray(waiting) ? waiting.slice(0, BLOCKER_MAX) : []) {
			const { id: linkId, subject, state, assignee: rawAssignee } = body(value);
			if (!idOf(linkId) || !validIds.has(linkId) || typeof subject !== "string" || typeof state !== "string" || !states.has(state as TaskBlockerState)) continue;
			validIds.delete(linkId);
			const assignee = rawAssignee === "self" ? rawAssignee : teamId(rawAssignee);
			links.push({ id: linkId, subject: subject.slice(0, 120), state: state as TaskBlockerState, ...(assignee ? { assignee } : {}) });
		}
		result.push({ id: row.id, createdAt,
			...(updatedAt && updatedAt > createdAt ? { updatedAt } : {}),
			...(text ? { description: text.length > DESCRIPTION_MAX ? `${text.slice(0, DESCRIPTION_MAX - 1)}…` : text } : {}),
			...(creator ? { creator, ...(creatorInferred === true ? { creatorInferred: true as const } : {}) } : {}),
			...(links.length ? { waiting: links } : {}),
			...(moreBlockers === true && links.length === BLOCKER_MAX ? { moreBlockers: true } : {}),
		});
	}
	return result;
}
