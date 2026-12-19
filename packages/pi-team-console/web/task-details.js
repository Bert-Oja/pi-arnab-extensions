import { esc } from "./render.js";

const labels = { pending: "Pending", in_progress: "In progress", blocked: "Blocked", completed: "Completed", cancelled: "Cancelled" };
const glyphs = { pending: "◻", in_progress: "◼", blocked: "◻", completed: "✔" };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function formatTime(value) {
	if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return "";
	return `<time datetime="${esc(value)}">${esc(dateFormat.format(new Date(value)))}</time>`;
}

function detailsHtml(item, expanded, prefix) {
	const data = expanded.details;
	const description = data?.description ? `<p class="task-description">${esc(data.description)}</p>` : "";
	const created = formatTime(data?.createdAt), updated = formatTime(data?.updatedAt);
	const times = `${data?.createdBy ? `<dt>Created by</dt><dd>${esc(data.createdBy)}${data.creatorInferred ? ' <span class="rmeta">(inferred)</span>' : ""}</dd>` : ""}${created ? `<dt>Created</dt><dd>${created}</dd>` : ""}${updated ? `<dt>Updated</dt><dd>${updated}</dd>` : ""}`;
	const waiting = data?.waiting ?? (item.blockedBy ?? []).map((id) => ({ id }));
	const links = waiting.length ? `<p class="task-wait-label">Waiting on</p><ul class="task-wait">${waiting.map((row) => {
		const meta = [labels[row.state], row.assignee].filter(Boolean).join(" · ");
		return `<li><span>${prefix}${esc(row.id)}${row.subject ? ` ${esc(row.subject)}` : ""}</span>${meta ? `<span class="rmeta">${esc(meta)}</span>` : ""}</li>`;
	}).join("")}</ul>${data?.moreBlockers ? '<p class="rmeta">More prerequisites not shown</p>' : ""}` : "";
	const message = expanded.loading ? "Loading task details…" : expanded.error ? "Task details are unavailable." : !description && !times && !links ? "No additional details" : "";
	return `${message ? `<p class="rmeta" role="status">${message}</p>` : ""}${description}${times ? `<dl>${times}</dl>` : ""}${links}`;
}

export function taskRowHtml(item, index, worklist, expanded) {
	const state = item.blockedBy?.length ? "blocked" : item.state;
	const prefix = worklist || item.detailsAvailable ? "T#" : "#";
	const open = expanded?.id === item.id;
	const panelId = `task-expanded-${index}`;
	return `<li class="task ${esc(state)}"><button type="button" class="task-row" data-task="${esc(item.id)}" aria-expanded="${open}" aria-controls="${panelId}">` +
		`<span class="task-disclosure" aria-hidden="true">${open ? "▾" : "▸"}</span><span class="tglyph" aria-hidden="true">${glyphs[state] ?? "◻"}</span>` +
		`<span class="rname">${prefix}${esc(item.id)} ${esc(item.subject)}</span><span class="rmeta">${esc(labels[state] ?? "")}${item.owner ? ` · ${esc(item.owner)}` : ""}</span></button>` +
		`<div class="task-expanded" id="${panelId}"${open ? "" : " hidden"}>${open ? detailsHtml(item, expanded, prefix) : ""}</div></li>`;
}
