// Synthetic usage widget at the bottom of the Board column: plan quota and today's per-model tokens.
import { store, send } from "./store.js";
import { esc } from "./render.js";
import { ago } from "./stats-format.js";
import { dayText, modelLabel, quotaView, tokenText } from "./synthetic-format.js";

const $ = (id) => document.getElementById(id);
const exact = (n) => Number(n || 0).toLocaleString("en-US");

function planHtml(view, quotaUpdatedAt, now) {
	if (!view) return `<div class="syn-plan syn-empty">Plan usage unavailable.</div>`;
	const levelClass = view.level === "ok" ? "" : ` ${view.level}`;
	const age = quotaUpdatedAt ? ` · updated ${ago(new Date(quotaUpdatedAt).toISOString(), now)}` : "";
	const usedText = `${Math.round(view.usedPercent * 10) / 10}% used`;
	const resetTitle = view.resetsAt ? ` title="Next regeneration: ${esc(new Date(view.resetsAt).toLocaleString())}"` : "";
	return (
		`<div class="syn-plan">` +
		`<div class="syn-plan-top"><span>${esc(view.label)}</span><span class="syn-pct${levelClass}">${esc(usedText)}</span></div>` +
		`<span class="sbar syn-bar"><span class="sfill${levelClass}" style="width:${view.usedPercent.toFixed(1)}%"></span></span>` +
		`<div class="syn-sub"${resetTitle}>${esc(view.remainingText)}${view.regenText ? ` · ${esc(view.regenText)}` : ""}${esc(age)}</div>` +
		`</div>`
	);
}

function rowHtml(row) {
	return (
		`<tr>` +
		`<td class="syn-model" title="${esc(row.model)}">${esc(modelLabel(row.model))}</td>` +
		`<td title="${exact(row.requests)} requests">${esc(String(row.requests))}</td>` +
		`<td title="${exact(row.input)} uncached input tokens">${esc(tokenText(row.input))}</td>` +
		`<td title="${exact(row.cached)} cached input tokens">${esc(tokenText(row.cached))}</td>` +
		`<td title="${exact(row.output)} output tokens">${esc(tokenText(row.output))}</td>` +
		`</tr>`
	);
}

function tableHtml(usage) {
	if (!usage.models?.length) return `<div class="syn-empty">No Synthetic usage today.</div>`;
	const totals = usage.totals ?? { requests: 0, input: 0, cached: 0, output: 0 };
	return (
		`<table class="syn-table">` +
		`<colgroup><col class="syn-col-model"><col class="syn-col-req"><col class="syn-col-tok"><col class="syn-col-tok"><col class="syn-col-tok"></colgroup>` +
		`<thead><tr><th>Model</th><th title="Requests">Req</th><th title="Uncached input tokens">Uncached</th><th title="Cached input tokens">Cached</th><th title="Output tokens">Out</th></tr></thead>` +
		`<tbody>${usage.models.map(rowHtml).join("")}</tbody>` +
		`<tfoot><tr><th>Total</th><td>${esc(String(totals.requests))}</td><td>${esc(tokenText(totals.input))}</td><td>${esc(tokenText(totals.cached))}</td><td>${esc(tokenText(totals.output))}</td></tr></tfoot>` +
		`</table>`
	);
}

export function renderSyntheticUsage() {
	const el = $("synthetic-usage");
	if (!el) return;
	const usage = store.syntheticUsage;
	const now = Date.now();
	const view = quotaView(usage?.quota, now);
	const hasModels = (usage?.models?.length ?? 0) > 0;
	if (!usage || (!view && !hasModels)) {
		el.hidden = true;
		el.innerHTML = "";
		return;
	}
	el.hidden = false;
	el.innerHTML =
		`<div class="syn-head"><span class="syn-title">⚡ Synthetic</span><button class="syn-refresh" id="syn-refresh" type="button" title="Refresh Synthetic usage" aria-label="Refresh Synthetic usage">↻</button></div>` +
		planHtml(view, usage.quotaUpdatedAt, now) +
		`<div class="syn-day-head"><span>Today</span><span>${esc(dayText(usage.day))}</span></div>` +
		tableHtml(usage);
}

export function initSyntheticUsage() {
	const el = $("synthetic-usage");
	if (!el) return;
	el.addEventListener("click", (e) => {
		if (e.target.closest("#syn-refresh")) send({ type: "refreshSyntheticUsage" });
	});
	renderSyntheticUsage();
}
