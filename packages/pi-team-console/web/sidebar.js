// Agent list: search, team/status filters, groups, rows.
import { KINDS, titleFor, waitingText, inputWaitText } from "./running.js";
import { store, send, selectAgent } from "./store.js";
import { esc, dur, plainInline } from "./render.js";
import { modelLabel } from "./model-label.js";
import { appUrl } from "./paths.js";
import { groupFilterKey, groupStorageKey, sidebarSections, SidebarGroupExpansion } from "./sidebar-layout.js";

const label = (a) => a.alias || a.name;
const $ = (id) => document.getElementById(id);
const OTHER_TOGGLE = "[data-other-toggle]";
const GROUP_TOGGLE = "[data-group-toggle]";
const LEAD_CARD = "[data-group-lead]";
const PINNED_LEAD = "[data-pinned-lead]";
const groupExpansion = new SidebarGroupExpansion(localStorage);
const mountPath = appUrl("./").pathname;
let otherOpen = false;
let chipLayoutFrame = 0;

function fitChips(agentlist) {
	if (chipLayoutFrame) return;
	chipLayoutFrame = requestAnimationFrame(() => {
		chipLayoutFrame = 0;
		const insets = [];
		// Read all the geometry before setting margins. Chip layout never depends on those margins.
		for (const chips of agentlist.querySelectorAll(".agent-copy > .chips")) {
			const lines = chips.nextElementSibling;
			const { right, width } = lines.getBoundingClientRect();
			if (!width) continue;
			const boxes = Array.from(chips.children, (chip) => chip.getBoundingClientRect());
			for (const line of lines.children) {
				const { top, bottom } = line.getBoundingClientRect();
				const leftmost = boxes.reduce((left, box) => box.top < bottom && box.bottom > top ? Math.min(left, box.left) : left, right);
				const occupied = Math.ceil(right - leftmost);
				insets.push([line, occupied ? `calc(${occupied}px + var(--agent-chip-gap))` : "0px"]);
			}
		}
		for (const [line, inset] of insets) line.style.setProperty("--chip-inset", inset);
	});
}

function visible(a) {
	const { team, needs, unread, q } = store.filters;
	if (team === "Unassigned" ? a.teams.length > 0 : team !== "All" && !a.teams.includes(team)) return false;
	if (needs && !(a.flags > 0)) return false;
	if (unread && !(a.unread > 0)) return false;
	const needle = q.trim().toLowerCase();
	return !needle || `${a.alias ?? ""} ${a.name} ${a.model ?? ""}`.toLowerCase().includes(needle);
}

function secondLine(a) {
	if (a.waitingForInput) return { cls: "input-wait", text: inputWaitText(a) };
	if (a.flags > 0) return { cls: "flag", text: `⚑ ${plainInline(a.flagTitle) || "Needs review"}` };
	if (a.state === "offline") return { text: "offline" };
	if (a.state === "busy") return { text: a.activity || "working…" };
	if (a.state === "waiting") return { text: waitingText(a) };
	if (a.unread > 0) return { text: `${a.unread} new${a.lastMessageAt ? ` · ${dur(a.lastMessageAt)} ago` : ""}` };
	return { text: a.idleSince ? `idle ${dur(a.idleSince)}` : "idle" };
}

function row(a, leadGroup) {
	const line = secondLine(a);
	const dot = a.waitingForInput ? "waiting" : a.state;
	const displayName = esc(label(a));
	const name = esc(a.name);
	const unread = a.unread > 0 && !(a.flags > 0);
	// An offline agent has no current model to show.
	const model = a.state === "offline" ? "" : modelLabel(a.model);
	const chips = [
		leadGroup ? '<span class="chip team-lead-chip" title="Team lead">Lead</span>' : "",
		a.access === "view" ? '<span class="chip" title="Read-only: you can view this agent but not message it">👁</span>' : "",
		a.flags > 0 ? `<span class="chip flag">⚑ ${a.flags}</span>` : "",
		a.highlights > 0 ? `<span class="chip star">★ ${a.highlights}</span>` : "",
		a.bookmarks > 0 ? `<span class="chip" title="Your bookmarks on this agent (Board, Mine tab)">🔖 ${a.bookmarks}</span>` : "",
		a.jobs > 0 ? `<span class="chip" title="${esc(titleFor(a, "jobs"))}">${KINDS.jobs.icon} ${a.jobs}</span>` : "",
		a.watches > 0 ? `<span class="chip" title="${esc(titleFor(a, "watches"))}">👀 ${a.watches}</span>` : "",
		a.subagents > 0 ? `<span class="chip" title="${esc(titleFor(a, "subagents"))}">🤖 ${a.subagents}</span>` : "",
		a.tasks > 0 ? `<span class="chip" title="${esc(titleFor(a, "tasks"))}">☑️ ${a.tasks}</span>` : "",
	].join("");
	const cls = ["agent", a.key === store.selected ? "sel" : "", a.flags > 0 ? "flagged" : a.highlights > 0 ? "starred" : "", a.pinned ? "pinned" : "", a.muted ? "muted" : ""].join(" ");
	const leadAttrs = leadGroup ? ` data-group-lead="${esc(leadGroup)}" role="button" tabindex="0" aria-label="Open ${displayName}, team lead"${a.key === store.selected ? ' aria-current="true"' : ""}` : "";
	return `<div class="${cls}" data-key="${esc(a.key)}"${leadAttrs}>
		<span class="ctl"><span class="pin" title="${a.pinned ? "Unpin" : "Pin to top"}">📌</span><span class="mute" title="${a.muted ? "Unmute" : "Mute unread dots"}">🔕</span></span><div class="dot ${esc(dot)}" title="${a.waitingForInput ? "Waiting for input" : esc(a.state)}"></div>
		<div class="agent-copy">${chips ? `<div class="chips">${chips}</div>` : ""}
		<div class="agent-lines"><div class="alias${unread ? " unread" : ""}" title="${displayName}">${displayName}${unread ? '<span class="udot"></span>' : ""}</div>
		<div class="orig" title="${name}">${name}${model ? ` <span class="model" title="${esc(a.model)}">· ${esc(model)}</span>` : ""}</div><div class="line2 ${line.cls ?? ""}">${esc(line.text)}</div></div></div></div>`;
}

function groupSection(group, index, selectedGroup) {
	const { id, label: name, leadRow, pinnedLead, rows, reviews, highlights } = group;
	const title = esc(name);
	const groupId = esc(id);
	let heading = `<div class="team-group-heading"><span class="team-group-title" title="${title}">${title}</span></div>`;
	let peers = "";
	if (rows.length) {
		const open = groupExpansion.isOpen(id);
		const target = `team-group-rows-${index}`;
		const count = open ? "" : `${rows.length}${leadRow || pinnedLead ? " more" : ""} ${rows.length === 1 ? "agent" : "agents"}`;
		// Peers only: the lead's own card already shows the lead's flag. The chips stay when the group is open, so
		// the header says where to look without a scroll.
		const reviewLabel = reviews > 0 ? `${reviews} open ${reviews === 1 ? "review" : "reviews"}` : "";
		const highlightLabel = highlights > 0 ? `${highlights} ${highlights === 1 ? "highlight" : "highlights"}` : "";
		const badges = (reviewLabel ? `<span class="chip flag" title="${reviewLabel}">⚑ ${reviews}</span>` : "") +
			(highlightLabel ? `<span class="chip star" title="${highlightLabel}">★ ${highlights}</span>` : "");
		const attention = reviews > 0 ? " attn-flag" : highlights > 0 ? " attn-star" : "";
		const accessibleName = [name, count, reviewLabel, highlightLabel].filter(Boolean).join(", ");
		heading = `<button type="button" class="team-group-toggle${attention}${id === selectedGroup ? " contains-selection" : ""}" data-group-toggle="${groupId}" aria-expanded="${open}" aria-controls="${target}" aria-label="${esc(accessibleName)}">
			<span class="team-group-chevron" aria-hidden="true">${open ? "▾" : "▸"}</span>
			<span class="team-group-title" title="${title}">${title}</span>
			${count || badges ? `<span class="team-group-meta${badges ? " has-attention" : ""}" aria-hidden="true">${count ? `<span class="team-group-count" title="${count}">${count}</span><span class="team-group-count-short" title="${count}">+${rows.length}</span>` : ""}${badges}</span>` : ""}
		</button>`;
		peers = `<div class="team-group-rows" id="${target}"${open ? "" : " hidden"}>${open ? rows.map((a) => row(a)).join("") : ""}</div>`;
	}
	let lead = leadRow ? row(leadRow, id) : "";
	if (pinnedLead) {
		const leadText = `Lead: ${label(pinnedLead)}`;
		lead = `<button type="button" class="team-group-lead" title="${esc(leadText)}" data-pinned-lead="${groupId}" data-lead-key="${esc(pinnedLead.key)}"${pinnedLead.key === store.selected ? ' aria-current="true"' : ""}>${esc(leadText)}</button>`;
	}
	return `<div class="team-group" data-team-group="${groupId}">${heading}${lead}${peers}</div>`;
}

let afterRender = () => {};
/** Called after every sidebar render, so other parts of the page can follow the agent list (the header's view switcher). */
export function onSidebarRender(fn) { afterRender = fn; }

export function renderSidebar() {
	const sort = (x, y) => label(x).toLowerCase().localeCompare(label(y).toLowerCase());
	const selectedSession = (a) => a.ephemeral && a.key === store.selected;
	const list = store.agents.filter((a) => visible(a) || selectedSession(a)).sort(sort);
	const { pinned, muted, other, rest, groups, selectedGroup } = sidebarSections(list, store.teamLayout, store.agents, store.selected);
	groupExpansion.sync(groups ? groupStorageKey(mountPath, store.user?.id) : null,
		groups ? store.selected : null, selectedGroup, groups ? groupFilterKey(store.filters) : null);
	let html = "";
	if (pinned.length) html += `<div class="section">Pinned</div>${pinned.map((a) => row(a)).join("")}`;
	if (groups) {
		html += groups.map((group, index) => groupSection(group, index, selectedGroup)).join("");
		if (rest.length) html += '<div class="section">Other agents</div>' + rest.map((a) => row(a)).join("");
	} else if (rest.length) html += (pinned.length ? '<div class="section">Agents</div>' : "") + rest.map((a) => row(a)).join("");
	if (other.length) {
		const { team, needs, unread, q } = store.filters;
		const keepOpen = team !== "All" || needs || unread || q.trim() !== "" || other.some(selectedSession);
		const open = otherOpen || keepOpen;
		html += `<div class="section mutedhead" data-other-toggle role="button" tabindex="0" aria-expanded="${open}" aria-controls="other-sessions" aria-disabled="${keepOpen}"><span aria-hidden="true">${open ? "▾" : "▸"}</span> Other sessions · ${other.length}</div>` +
			`<div id="other-sessions"${open ? "" : " hidden"}>${open ? other.map((a) => row(a)).join("") : ""}</div>`;
	}
	if (muted.length) {
		const flags = muted.reduce((n, a) => n + (a.flags > 0 ? 1 : 0), 0);
		const open = store.mutedOpen || store.filters.needs || store.filters.q.trim() !== "" || muted.some((a) => a.key === store.selected);
		const badge = flags > 0 ? ` <span class="chip flag">⚑ ${flags}</span>` : "";
		html += `<div class="section mutedhead" data-muted-toggle="1">${open ? "▾" : "▸"} Muted · ${muted.length}${badge}</div>${open ? muted.map((a) => row(a)).join("") : ""}`;
	}
	const agentlist = $("agentlist");
	const otherFocused = document.activeElement?.matches(OTHER_TOGGLE);
	const focus = document.activeElement;
	const focusedGroup = focus?.closest(GROUP_TOGGLE)?.dataset.groupToggle;
	const focusedLead = focus?.dataset.groupLead ?? focus?.dataset.pinnedLead;
	agentlist.innerHTML = html || '<div class="empty">No agents match these filters.</div>';
	fitChips(agentlist);
	if (otherFocused) agentlist.querySelector(OTHER_TOGGLE)?.focus({ preventScroll: true });
	if (focusedGroup !== undefined || focusedLead !== undefined) {
		const teamGroup = Array.from(agentlist.querySelectorAll("[data-team-group]")).find((el) => el.dataset.teamGroup === (focusedGroup ?? focusedLead));
		const toggle = teamGroup?.querySelector(GROUP_TOGGLE);
		const lead = teamGroup?.querySelector(`${LEAD_CARD}, ${PINNED_LEAD}`);
		(focusedGroup !== undefined ? toggle ?? lead : lead ?? toggle)?.focus({ preventScroll: true });
	}
	$("count").textContent = `${list.length} of ${store.agents.length} agents`;

	const teams = ["All", ...store.teams, "Unassigned"];
	$("teamchips").innerHTML = teams
		.map((t) => `<span class="fchip tchip${store.filters.team === t ? " on" : ""}" data-team="${esc(t)}">${esc(t)}</span>`)
		.join("");
	const needs = store.agents.filter((a) => a.flags > 0).length;
	const unread = store.agents.filter((a) => a.unread > 0).length;
	$("statuschips").innerHTML =
		`<span class="fchip${store.filters.needs ? " on" : ""}" data-f="needs">⚑ Needs you · ${needs}</span>` +
		`<span class="fchip tchip${store.filters.unread ? " on" : ""}" data-f="unread">● Unread · ${unread}</span>`;
	afterRender(store.agents);
}

// New selections auto-expand on render. A programmatic re-selection of the current
// agent should also reveal it, even when selectAgent() can skip its usual render.
export function revealSidebarSelection(render) {
	if (store.teamLayout === undefined) return;
	groupExpansion.revealSelection();
	if (render) renderSidebar();
}

export function initSidebar() {
	const agentlist = $("agentlist");
	const refit = () => fitChips(agentlist);
	if (typeof ResizeObserver === "function") new ResizeObserver(refit).observe(agentlist);
	else window.addEventListener("resize", refit);
	document.fonts?.addEventListener("loadingdone", refit);
	$("q").addEventListener("input", (e) => {
		store.filters.q = e.target.value;
		renderSidebar();
	});
	$("sidebar").addEventListener("keydown", (e) => {
		const toggle = e.target.closest(`${OTHER_TOGGLE}, ${LEAD_CARD}`);
		if (toggle && (e.key === "Enter" || e.key === " ")) {
			e.preventDefault();
			toggle.click();
		}
	});
	$("sidebar").addEventListener("click", (e) => {
		const group = e.target.closest(GROUP_TOGGLE);
		if (group) {
			groupExpansion.toggle(group.dataset.groupToggle);
			return renderSidebar();
		}
		const toggle = e.target.closest(OTHER_TOGGLE);
		if (toggle) {
			if (toggle.getAttribute("aria-disabled") === "true") return;
			otherOpen = !otherOpen;
			return renderSidebar();
		}
		const pinnedLead = e.target.closest(PINNED_LEAD);
		if (pinnedLead) return selectAgent(pinnedLead.dataset.leadKey);
		const team = e.target.closest("[data-team]");
		if (team) {
			store.filters.team = team.dataset.team;
			return renderSidebar();
		}
		if (e.target.closest("[data-muted-toggle]")) {
			store.mutedOpen = !store.mutedOpen;
			return renderSidebar();
		}
		const flag = e.target.closest("[data-f]");
		if (flag) {
			store.filters[flag.dataset.f] = !store.filters[flag.dataset.f];
			return renderSidebar();
		}
		const row = e.target.closest(".agent");
		if (!row) return;
		const key = row.dataset.key;
		if (e.target.closest(".mute")) {
			const agent = store.agents.find((a) => a.key === key);
			if (agent) send({ type: "mute", agentKey: key, on: !agent.muted });
			return;
		}
		if (e.target.closest(".pin")) {
			const agent = store.agents.find((a) => a.key === key);
			if (agent) send({ type: "pin", agentKey: key, on: !agent.pinned });
			return;
		}
		selectAgent(key);
	});
}
