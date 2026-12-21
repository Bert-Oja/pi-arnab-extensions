// The Tasks page: every Worklist task, whatever its status, whoever owns it. It is a page of its own at #/tasks, not a
// view of the selected agent. Elements are built with textContent, so nothing a task says can inject markup.
import { appUrl } from "./paths.js";
import { STATUS_GLYPHS, STATUS_LABELS, STATUSES, chipText, emptyFilters, idText, listParams, parseRoute, routeHash, stateOf, summaryText } from "./tasks-route.js";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const SEARCH_DELAY_MS = 250;
const REFRESH_AFTER_HIDDEN_MS = 10_000;

function h(tag, props = {}, ...children) {
	const el = document.createElement(tag);
	for (const [name, value] of Object.entries(props)) {
		if (value === undefined || value === false) continue;
		if (name === "class") el.className = value;
		else if (name === "text") el.textContent = value;
		else el.setAttribute(name, value === true ? "" : String(value));
	}
	for (const child of children) if (child) el.append(child);
	return el;
}

function when(value) {
	return typeof value === "string" && Number.isFinite(Date.parse(value)) ? h("time", { datetime: value, text: dateFormat.format(new Date(value)) }) : null;
}

export function createTasksPage({ onShow = () => {}, onHide = () => {} } = {}) {
	const $ = (id) => document.getElementById(id);
	const root = $("tasks-page");
	const refs = { list: $("tp-list"), chips: $("tp-chips"), search: $("tp-search"), owner: $("tp-owner"), note: $("tp-note"), more: $("tp-more"), detail: $("tp-detail"), title: $("tp-title") };
	let filters = emptyFilters();
	let selected;
	let missing = false;
	let shown = false;
	let list = { tasks: [], next: 0, counts: null, owners: [], error: "", loading: false, loaded: false };
	let listKey = "";
	let loadingKey = "";
	let detail = { id: 0, data: null, error: "", loading: false };
	let listCall, detailCall, searchTimer, hiddenAt = 0;

	const hashFor = (id) => routeHash(id, filters);
	const filterKey = () => JSON.stringify(filters);

	function fail(response) {
		if (response.status === 401) return "Your session has ended. Reload the page to sign in again.";
		if (response.status === 503) return null; // the hub's own words are shown
		return "Tasks are unavailable right now.";
	}

	async function fetchJson(path, params, signal) {
		const url = appUrl(path);
		if (params) url.search = params.toString();
		const response = await fetch(url, { signal, cache: "no-store" });
		if (response.ok) return { ok: true, body: await response.json() };
		const body = await response.json().catch(() => ({}));
		return { ok: false, status: response.status, message: fail(response) ?? (typeof body.error === "string" ? body.error : "Tasks are unavailable right now.") };
	}

	// ─── list ──────────────────────────────────────────────────────────────

	async function loadList(more = false) {
		listCall?.abort();
		const call = (listCall = new AbortController());
		const key = filterKey();
		if (!more) loadingKey = key;
		if (!more) list = { ...list, loading: true, error: "" };
		else list.loading = true;
		renderList();
		try {
			const result = await fetchJson("api/worklist/tasks", listParams(filters, more ? list.next : 0), call.signal);
			if (call.signal.aborted) return;
			if (!result.ok) throw new Error(result.message);
			const body = result.body;
			const tasks = more ? [...list.tasks, ...body.tasks] : body.tasks;
			list = { tasks, next: body.next ?? 0, counts: body.counts, owners: body.owners, error: "", loading: false, loaded: true };
			listKey = key;
		} catch (error) {
			if (call.signal.aborted) return;
			list = { ...list, loading: false, error: error instanceof Error && error.message ? error.message : "Tasks are unavailable right now." };
		}
		renderList();
	}

	function rowFor(task) {
		const state = stateOf(task);
		const meta = [STATUS_LABELS[state], task.assignee].filter(Boolean).join(" · ");
		return h("li", {}, h("a", { class: `tp-row st-${state}`, href: hashFor(task.id), "data-task": task.id, "aria-current": task.id === selected ? "page" : false },
			h("span", { class: "tp-glyph", "aria-hidden": "true", text: STATUS_GLYPHS[state] }),
			h("span", { class: "tp-line" }, h("span", { class: "tp-id", text: idText(task.id) }), " ", h("span", { class: "tp-subject", text: task.subject })),
			h("span", { class: "tp-meta", text: meta })));
	}

	function renderChips() {
		const buttons = STATUSES.map((status) => h("button", { type: "button", class: "tp-chip", "data-status": status, "aria-pressed": filters.status === status, text: chipText(status, list.counts) }));
		refs.chips.replaceChildren(...buttons);
	}

	function renderOwners() {
		const options = [h("option", { value: "", text: "All agents" })];
		for (const owner of list.owners) options.push(h("option", { value: owner.id, text: `${owner.name} · ${owner.count}` }));
		if (filters.owner && !list.owners.some((owner) => owner.id === filters.owner)) options.push(h("option", { value: filters.owner, text: "Selected agent" }));
		refs.owner.replaceChildren(...options);
		refs.owner.value = filters.owner;
	}

	function renderList() {
		const top = refs.list.scrollTop;
		renderChips();
		renderOwners();
		refs.list.replaceChildren(...list.tasks.map(rowFor));
		refs.list.scrollTop = top;
		refs.list.setAttribute("aria-busy", String(list.loading));
		refs.note.textContent = list.error || (list.loading && !list.loaded ? "Loading tasks…" : list.loaded ? summaryText(list.tasks.length, list.counts, filters) : "");
		refs.note.classList.toggle("error", Boolean(list.error));
		refs.more.hidden = !list.next || Boolean(list.error);
		refs.more.disabled = list.loading;
		refs.more.textContent = list.loading ? "Loading…" : "Load more";
		$("tp-total").textContent = list.counts ? `${list.counts.all} ${list.counts.all === 1 ? "task" : "tasks"}` : "";
	}

	function markSelected() {
		for (const row of refs.list.querySelectorAll(".tp-row")) {
			if (Number(row.dataset.task) === selected) row.setAttribute("aria-current", "page");
			else row.removeAttribute("aria-current");
		}
	}

	// ─── one task ──────────────────────────────────────────────────────────

	async function loadDetail(id) {
		detailCall?.abort();
		const call = (detailCall = new AbortController());
		detail = { id, data: detail.id === id ? detail.data : null, error: "", loading: true };
		renderDetail();
		try {
			const result = await fetchJson(`api/worklist/tasks/${id}`, null, call.signal);
			if (call.signal.aborted) return;
			if (result.ok) detail = { id, data: result.body, error: "", loading: false };
			else detail = { id, data: null, error: result.status === 404 ? "This task does not exist, or it is not available to you." : result.message, loading: false, notFound: result.status === 404 };
		} catch {
			if (call.signal.aborted) return;
			detail = { id, data: null, error: "Task details are unavailable right now.", loading: false };
		}
		renderDetail();
	}

	function linkItem(link) {
		if (!link.subject) return h("li", { class: "tp-link hidden" }, h("span", { class: "tp-id", text: idText(link.id) }), h("span", { class: "tp-meta", text: "Not available to you" }));
		const state = stateOf(link);
		const meta = [STATUS_LABELS[state], link.assignee].filter(Boolean).join(" · ");
		return h("li", { class: `tp-link st-${state}` }, h("a", { href: hashFor(link.id) }, h("span", { class: "tp-glyph", "aria-hidden": "true", text: STATUS_GLYPHS[state] }), " ",
			h("span", { class: "tp-id", text: idText(link.id) }), " ", h("span", { text: link.subject })), h("span", { class: "tp-meta", text: meta }));
	}

	function section(heading, content) {
		return h("section", { class: "tp-section" }, h("h4", { text: heading }), content);
	}

	function renderDetail() {
		const back = h("a", { class: "tp-dback", href: routeHash(null, filters), text: "← Tasks" });
		if (missing) {
			refs.detail.replaceChildren(back, h("p", { class: "tp-empty", role: "status", text: "That is not a task number." }));
			return;
		}
		if (selected === undefined) {
			refs.detail.replaceChildren(h("p", { class: "tp-empty", text: "Select a task to read it, or search by its number." }));
			return;
		}
		if (detail.error) {
			refs.detail.replaceChildren(back, h("p", { class: "tp-empty", role: "status", text: detail.error }));
			return;
		}
		const task = detail.data;
		if (!task || task.id !== selected) {
			refs.detail.replaceChildren(back, h("p", { class: "tp-empty", role: "status", text: "Loading task…" }));
			return;
		}
		const state = stateOf(task);
		const facts = h("dl", { class: "tp-facts" });
		const fact = (label, value) => { if (value) facts.append(h("dt", { text: label }), h("dd", {}, value)); };
		fact("Assigned to", task.assignee);
		fact("Created by", task.createdBy);
		fact("Created", when(task.createdAt));
		fact("Started", when(task.startedAt));
		fact(task.status === "cancelled" ? "Cancelled" : "Closed", when(task.closedAt));
		fact(task.status === "cancelled" ? "Cancelled by" : "Closed by", task.closedBy);
		const parts = [
			back,
			h("h3", { class: "tp-title" }, h("span", { class: "tp-id", text: idText(task.id) }), " ", h("span", { text: task.subject })),
			h("p", { class: `tp-state st-${state}` }, h("span", { class: "tp-glyph", "aria-hidden": "true", text: STATUS_GLYPHS[state] }), " ", STATUS_LABELS[state]),
			facts,
		];
		if (task.description) parts.push(section("Description", h("p", { class: "tp-text", text: task.description })));
		if (task.result) parts.push(section("Result", h("p", { class: "tp-text", text: task.result })));
		if (task.truncated) parts.push(h("p", { class: "tp-meta", text: "Long text is shortened here." }));
		if (task.blockedBy.length) parts.push(section("Blocked by", h("ul", { class: "tp-links" }, ...task.blockedBy.map(linkItem))), task.moreBlockedBy ? h("p", { class: "tp-meta", text: "More prerequisites are not shown." }) : null);
		if (task.blocks.length) parts.push(section("Blocks", h("ul", { class: "tp-links" }, ...task.blocks.map(linkItem))), task.moreBlocks ? h("p", { class: "tp-meta", text: "More dependent tasks are not shown." }) : null);
		refs.detail.replaceChildren(...parts.filter(Boolean));
		refs.detail.scrollTop = 0;
	}

	// ─── address and visibility ────────────────────────────────────────────

	function sync() {
		// Signed out, the whole app is hidden; an address typed then must not start requests.
		if ($("app")?.hidden) return;
		const route = parseRoute(location.hash);
		if (!route) return hide();
		const first = !shown;
		shown = true;
		document.body.classList.add("show-tasks");
		root.hidden = false;
		if (first) onShow();
		filters = route.filters;
		selected = route.id ?? undefined;
		missing = route.id === null;
		root.classList.toggle("has-task", route.id !== undefined);
		if (refs.search.value !== filters.q && document.activeElement !== refs.search) refs.search.value = filters.q;
		if ((listKey !== filterKey() || !list.loaded) && !(list.loading && loadingKey === filterKey())) void loadList();
		else renderList();
		markSelected();
		if (selected !== undefined && !missing) void loadDetail(selected);
		else { detailCall?.abort(); renderDetail(); }
		if (first) refs.title.focus({ preventScroll: true });
	}

	function hide() {
		if (!shown) return;
		shown = false;
		listCall?.abort();
		detailCall?.abort();
		clearTimeout(searchTimer);
		document.body.classList.remove("show-tasks");
		root.hidden = true;
		onHide();
	}

	function close() {
		history.replaceState(null, "", location.pathname + location.search);
		hide();
	}

	/** Signing out: the next person must not see this one's tasks, filters or address. */
	function reset() {
		close();
		list = { tasks: [], next: 0, counts: null, owners: [], error: "", loading: false, loaded: false };
		listKey = "";
		detail = { id: 0, data: null, error: "", loading: false };
		filters = emptyFilters();
		selected = undefined;
		refs.search.value = "";
		refs.list.replaceChildren();
		refs.detail.replaceChildren();
	}

	function open() {
		location.hash = routeHash(null, shown ? filters : emptyFilters());
	}

	/** Filters change the address in place, so Back still leaves the page and does not step through every keystroke. */
	function changeFilters(change) {
		filters = { ...filters, ...change };
		history.replaceState(null, "", hashFor(selected));
		void loadList();
		markSelected();
	}

	function refresh() {
		if (!shown) return;
		void loadList();
		if (selected !== undefined && !missing) void loadDetail(selected);
	}

	function init() {
		window.addEventListener("hashchange", sync);
		document.addEventListener("visibilitychange", () => {
			if (document.hidden) hiddenAt = Date.now();
			else if (shown && hiddenAt && Date.now() - hiddenAt > REFRESH_AFTER_HIDDEN_MS) refresh();
		});
		$("tp-close").addEventListener("click", close);
		$("tp-refresh").addEventListener("click", refresh);
		refs.chips.addEventListener("click", (event) => {
			const button = event.target.closest("[data-status]");
			if (button) changeFilters({ status: button.dataset.status });
		});
		refs.owner.addEventListener("change", () => changeFilters({ owner: refs.owner.value }));
		refs.search.addEventListener("input", () => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => changeFilters({ q: refs.search.value.trim() }), SEARCH_DELAY_MS);
		});
		refs.search.addEventListener("keydown", (event) => {
			if (event.key === "Escape" && refs.search.value) {
				refs.search.value = "";
				clearTimeout(searchTimer);
				changeFilters({ q: "" });
			} else if (event.key === "Enter") {
				clearTimeout(searchTimer);
				const q = refs.search.value.trim();
				event.preventDefault();
				// A task number opens that task once the list has narrowed to it.
				if (q !== filters.q) changeFilters({ q });
				const wanted = /^(?:t\s*)?#?\s*([1-9][0-9]*)$/i.exec(q);
				if (wanted) void openWhenListed(Number(wanted[1]));
			}
		});
		refs.more.addEventListener("click", () => void loadList(true));
		// Choosing an agent in the sidebar leaves the page for that agent's chat.
		document.getElementById("sidebar")?.addEventListener("click", (event) => {
			if (shown && event.target.closest(".agent[data-key]") && !event.target.closest("button")) close();
		}, true);
		sync();
	}

	async function openWhenListed(id) {
		for (let i = 0; i < 40 && (list.loading || listKey !== filterKey()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
		if (list.tasks.length === 1 && list.tasks[0].id === id) location.hash = hashFor(id);
	}

	return { init, open, close, reset, sync, refresh, get shown() { return shown; } };
}
