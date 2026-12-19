// What is running for an agent: names for tooltips, the waiting text, and the list opened from the status pills.
import { store, on, selectedAgent } from "./store.js";
import { esc } from "./render.js";
import { contextLines, hasContext } from "./context-format.js";
import { modelLabel } from "./model-label.js";
import { taskHeading } from "./task-heading.js";
import { taskRowHtml } from "./task-details.js";
import { appUrl } from "./paths.js";

let expandedTask;
let renderedHtml;

export const KINDS = {
	jobs: { icon: "🖥️", one: "job", many: "jobs", count: "jobs", items: "jobItems" },
	watches: { icon: "👀", one: "watch", many: "watches", count: "watches", items: "watchItems" },
	subagents: { icon: "🤖", one: "subagent", many: "subagents", count: "subagents", items: "subagentItems" },
	// Worklist supplies open tasks only; legacy pi-tasks can also supply recent completions.
	tasks: { icon: "☑️", one: "open task", many: "open tasks", count: "tasks", items: "taskItems" },
};

// The same glyphs the pi-tasks terminal widget draws, so a task looks alike in both places.
const TASK_GLYPH = { completed: "✔", in_progress: "◼", pending: "◻" };

/** How many entries the kind has in all, which the list may not fully show. */
function totalOf(agent, kind) {
	return agent[KINDS[kind].count] + (kind === "tasks" ? agent.tasksDone ?? 0 : 0);
}

function taskMeta(item) {
	return [item.blockedBy?.length ? `› blocked by ${item.blockedBy.map((id) => `#${id}`).join(", ")}` : "", item.owner].filter(Boolean);
}

export function itemsOf(agent, kind) {
	return agent?.[KINDS[kind].items] ?? [];
}

export function countText(agent, kind) {
	const n = agent[KINDS[kind].count];
	return `${n} ${n === 1 ? KINDS[kind].one : KINDS[kind].many}`;
}

export function fmtTokens(n) {
	if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
	if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k`;
	return String(Math.round(n));
}

export function elapsed(startedAt, now = Date.now()) {
	const s = Math.max(0, Math.floor((now - startedAt) / 1000));
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	const h = Math.floor(s / 3600);
	return `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

/** One plain-text line per item: name, then detail, how long it has run, tokens used. */
export function itemText(item, now = Date.now()) {
	if (item.subject) return [`${TASK_GLYPH[item.state] ?? "◻"} #${item.id} ${item.subject}`, ...taskMeta(item)].join(" ");
	const parts = [item.name];
	if (item.detail) parts.push(item.detail);
	if (item.model) parts.push(item.model);
	if (typeof item.startedAt === "number") parts.push(elapsed(item.startedAt, now));
	if (item.tokens > 0) parts.push(`${fmtTokens(item.tokens)} tokens`);
	return parts.join(" · ");
}

/** Tooltip text: the items, plus a note when more are running than the hub keeps. */
export function titleFor(agent, kind, now = Date.now()) {
	const items = itemsOf(agent, kind);
	const lines = kind === "jobs" ? ["Background jobs"] : [];
	if (!items.length) return [...lines, countText(agent, kind)].join("\n");
	lines.push(...items.map((item) => itemText(item, now)));
	const more = totalOf(agent, kind) - items.length;
	if (more > 0) lines.push(`…and ${more} more`);
	return lines.join("\n");
}

/** Keep the existing tool label when known; the prompt contents never leave Pi. */
export function inputWaitText(agent) {
	return agent.activity ? `Waiting for input · ${agent.activity}` : "Waiting for input";
}

/** "waiting on a, b" when the names are known and few; otherwise the count. */
export function waitingText(agent) {
	const items = itemsOf(agent, "subagents");
	if (items.length && items.length === agent.subagents && items.length <= 3) return `waiting on ${items.map((i) => i.name).join(", ")}`;
	return `waiting on ${countText(agent, "subagents")}`;
}

function listHtml(agent, kind, now) {
	const { icon, many } = KINDS[kind];
	const items = itemsOf(agent, kind);
	const rows = items
		.map((item, index) => {
			if (item.subject) return taskRowHtml(item, index, agent.taskBreakdown != null, expandedTask);
			const indent = item.depth > 1 ? ` style="margin-left:${(Math.min(item.depth, 6) - 1) * 14}px"` : "";
			const meta = [item.detail, modelLabel(item.model), typeof item.startedAt === "number" ? elapsed(item.startedAt, now) : "", item.tokens > 0 ? `${fmtTokens(item.tokens)} tokens` : ""].filter(Boolean);
			return `<li${indent}><span class="rname">${esc(item.name)}</span>${meta.length ? `<span class="rmeta"${item.model ? ` title="${esc(item.model)}"` : ""}>${esc(meta.join(" · "))}</span>` : ""}</li>`;
		})
		.join("");
	const more = totalOf(agent, kind) - items.length;
	const activity = kind === "watches" ? "Active watches" : `Running ${many}`;
	const title = kind === "tasks" ? taskHeading(agent) : `${activity} (${agent[KINDS[kind].count]})`;
	return `<div class="rhead"><b>${icon} ${esc(title)}</b><button class="rclose" title="Close">✕</button></div><ul>${rows}</ul>${more > 0 ? `<div class="rmore">…and ${more} more</div>` : ""}`;
}

function contextHtml(agent) {
	const rows = contextLines(agent)
		.map((line) => (line.main ? `<div class="cmain">${esc(line.main)}</div>` : `<div class="rmeta">${esc(line.sub)}</div>`))
		.join("");
	return `<div class="rhead"><b>🧠 Context</b><button class="rclose" title="Close">✕</button></div>${rows}`;
}

function collapseTask() {
	expandedTask?.controller?.abort();
	expandedTask = undefined;
}

function toggleTask(id) {
	const agent = selectedAgent();
	const item = itemsOf(agent, "tasks").find((row) => row.id === id);
	if (store.runOpen !== "tasks" || !agent || !item) return;
	const same = expandedTask?.id === id && expandedTask?.key === agent.key;
	collapseTask();
	if (same) renderRunlist();
	else void showTask(agent, item);
}

async function showTask(agent, item) {
	const request = {
		id: item.id, key: agent.key, row: JSON.stringify(item),
		visible: new Set(store.agents.map(({ key }) => key)),
		controller: item.detailsAvailable ? new AbortController() : null, loading: Boolean(item.detailsAvailable),
	};
	expandedTask = request;
	renderRunlist();
	if (!request.controller) return;
	const url = appUrl("api/task-details");
	url.searchParams.set("agent", agent.key);
	url.searchParams.set("task", item.id);
	const timer = setTimeout(() => request.controller.abort(), 5_000);
	try {
		const response = await fetch(url, { signal: request.controller.signal, cache: "no-store" });
		if (!response.ok) throw new Error("Task details unavailable");
		request.details = await response.json();
	} catch {
		request.error = true;
	} finally {
		clearTimeout(timer);
		request.loading = false;
		if (expandedTask === request) renderRunlist();
	}
}

export function renderRunlist() {
	const panel = document.getElementById("runlist");
	const agent = selectedAgent();
	const kind = store.runOpen;
	const available = !kind ? false : kind === "context" ? hasContext(agent) : Boolean(agent && itemsOf(agent, kind).length);
	if (kind && !available) store.runOpen = null;
	if (expandedTask) {
		const item = itemsOf(agent, "tasks").find((row) => row.id === expandedTask.id);
		if (store.runOpen !== "tasks" || !agent || agent.key !== expandedTask.key || !item) collapseTask();
		else if (expandedTask.row !== JSON.stringify(item) || [...expandedTask.visible].some((key) => !store.agents.some((peer) => peer.key === key))) {
			// On task changes or a narrower roster, replace the prior snapshot.
			collapseTask();
			void showTask(agent, item);
			return;
		}
	}
	panel.hidden = !store.runOpen;
	const html = !store.runOpen ? "" : store.runOpen === "context" ? contextHtml(agent) : listHtml(agent, store.runOpen, Date.now());
	if (html === renderedHtml) return;
	renderedHtml = html;
	const top = panel.scrollTop;
	const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.task : undefined;
	panel.innerHTML = html;
	if (store.runOpen === "tasks") {
		panel.scrollTop = top;
		if (focus !== undefined) [...panel.querySelectorAll(".task-row")].find((button) => button.dataset.task === focus)?.focus({ preventScroll: true });
	}
}

export function initRunning(onChange) {
	const toggle = (kind) => {
		store.runOpen = store.runOpen === kind ? null : kind;
		onChange();
	};
	document.getElementById("status").addEventListener("click", (e) => {
		const pill = e.target.closest("[data-run]");
		if (pill) toggle(pill.dataset.run);
	});
	document.getElementById("status").addEventListener("keydown", (e) => {
		const pill = e.target.closest("[data-run]");
		if (pill && (e.key === "Enter" || e.key === " ")) {
			e.preventDefault();
			toggle(pill.dataset.run);
		}
	});
	document.getElementById("runlist").addEventListener("click", (e) => {
		if (e.target.closest(".rclose")) toggle(store.runOpen);
		const row = e.target.closest(".task-row");
		if (row) toggleTask(row.dataset.task);
	});
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && store.runOpen && !document.querySelector(".lightbox")) toggle(store.runOpen);
	});
	on("beforeSelect", () => {
		collapseTask();
		store.runOpen = null;
	});
	// Keep the "how long" figures fresh while the list is open.
	setInterval(() => {
		if (store.runOpen && !document.hidden) renderRunlist();
	}, 15000);
}
