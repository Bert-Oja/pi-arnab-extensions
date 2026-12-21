// The Tasks page's address and wording. Pure, so it is unit tested without a browser.
// #/tasks            the list      #/tasks/1092   one task beside the list
// A query keeps the list's filters in the address: #/tasks/1092?status=open&q=review&owner=<agent id>

export const STATUSES = ["all", "open", "blocked", "completed", "cancelled"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TASK_ID = /^[1-9][0-9]{0,15}$/;
export const SEARCH_MAX = 100;

export const STATUS_LABELS = { pending: "Pending", in_progress: "In progress", completed: "Completed", cancelled: "Cancelled", blocked: "Blocked" };
export const STATUS_GLYPHS = { pending: "◻", in_progress: "◼", completed: "✔", cancelled: "✕", blocked: "◻" };
const CHIP_LABELS = { all: "All", open: "Open", blocked: "Blocked", completed: "Completed", cancelled: "Cancelled" };

export const emptyFilters = () => ({ status: "all", q: "", owner: "" });

/** The route a hash names, or null when it is not the Tasks page. Unknown or malformed parts fall back to defaults. */
export function parseRoute(hash) {
	const match = /^#\/tasks(?:\/([^?]*))?(?:\?(.*))?$/.exec(typeof hash === "string" ? hash : "");
	if (!match) return null;
	const [, rawId, rawQuery] = match;
	const params = new URLSearchParams(rawQuery ?? "");
	const status = params.get("status");
	const owner = (params.get("owner") ?? "").toLowerCase();
	const route = {
		filters: {
			status: STATUSES.includes(status) ? status : "all",
			q: (params.get("q") ?? "").slice(0, SEARCH_MAX),
			owner: UUID.test(owner) ? owner : "",
		},
	};
	if (rawId !== undefined && rawId !== "") {
		route.id = TASK_ID.test(rawId) && Number.isSafeInteger(Number(rawId)) ? Number(rawId) : null;
	}
	return route;
}

/** The address for a list or task view; only filters that differ from the defaults are written. */
export function routeHash(id, filters = emptyFilters()) {
	const params = new URLSearchParams();
	if (filters.status && filters.status !== "all") params.set("status", filters.status);
	if (filters.q) params.set("q", filters.q.slice(0, SEARCH_MAX));
	if (filters.owner) params.set("owner", filters.owner);
	const query = params.toString();
	return `#/tasks${id ? `/${id}` : ""}${query ? `?${query}` : ""}`;
}

/** What the page asks the hub for. */
export function listParams(filters, before) {
	const params = new URLSearchParams({ limit: "50" });
	if (filters.status !== "all") params.set("status", filters.status);
	if (filters.q.trim()) params.set("q", filters.q.trim());
	if (filters.owner) params.set("owner", filters.owner);
	if (before) params.set("before", String(before));
	return params;
}

/** A task's state as a person reads it: an open task that waits on another is "blocked". */
export function stateOf(task) {
	return task.blocked && (task.status === "pending" || task.status === "in_progress") ? "blocked" : task.status;
}

export function chipText(status, counts) {
	const n = counts?.[status];
	return `${CHIP_LABELS[status]}${Number.isInteger(n) ? ` · ${n}` : ""}`;
}

/** "3 of 41 tasks", or what the list is empty of. */
export function summaryText(shown, counts, filters) {
	const total = counts?.[filters.status] ?? shown;
	if (!shown) return filters.q.trim() || filters.owner || filters.status !== "all" ? "No tasks match." : "No tasks yet.";
	return `${shown === total ? shown : `${shown} of ${total}`} ${total === 1 ? "task" : "tasks"}`;
}

export function idText(id) {
	return `T#${id}`;
}
