// The Tasks page: every Worklist task, whatever its status, whoever owns it. It is a page of its own at #/tasks, not a
// view of the selected agent. While it shows, the sidebar holds the Tasks navigation instead of the agent list.
// It has two views: the list (#/tasks, #/tasks/ID) and a chart of open tasks by status (#/tasks/chart).
// Elements are built with textContent, so nothing a task says can inject markup.
import { appUrl } from "./paths.js";
import { LAYERS, dataTable, drawChart, totalOf } from "./tasks-chart.js";
import { DEFAULT_RANGE, MEMORY_KEY, RANGES, STATUS_GLYPHS, STATUS_LABELS, STATUSES, chartHash, chipCount, chipLabel, emptyFilters, idText, listParams, memoryHash, parseRoute, readMemory, routeHash, statsParams, stateOf, summaryText } from "./tasks-route.js";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const SEARCH_DELAY_MS = 250;
const REFRESH_AFTER_HIDDEN_MS = 10_000;
const RANGE_LABELS = { 14: "14 d", 21: "21 d", 90: "90 d", all: "All" };
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayName = (day) => dayFormat.format(new Date(`${day}T12:00:00`));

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

/** The assignee as the lists show it: a retired agent says so, because it has no entry to click. */
const ownerText = (item) => (item.assignee ? `${item.assignee}${item.assigneeRetired ? " (retired)" : ""}` : "");

/** A person named on a task: a button that selects their entry in the sidebar when there is one. */
function personNode(name, key, retired) {
	if (!name) return null;
	const node = key ? h("button", { type: "button", class: "tp-agent", "data-agent": key, text: name }) : h("span", { text: name });
	return retired ? h("span", {}, node, " ", h("span", { class: "tp-retired", text: "(retired)" })) : node;
}

function when(value) {
	return typeof value === "string" && Number.isFinite(Date.parse(value)) ? h("time", { datetime: value, text: dateFormat.format(new Date(value)) }) : null;
}

export function createTasksPage({ onShow = () => {}, onHide = () => {}, onAgent = () => {} } = {}) {
	const $ = (id) => document.getElementById(id);
	const root = $("tasks-page");
	const refs = {
		list: $("tp-list"), chips: $("tp-chips"), search: $("tp-search"), owner: $("tp-owner"), note: $("tp-note"), more: $("tp-more"), detail: $("tp-detail"), title: $("tp-title"),
		listView: $("tp-listview"), chartView: $("tp-chartview"), navList: $("tn-list"), navChart: $("tn-chart"), listTools: $("tn-listtools"), hint: $("tn-hint"),
		range: $("tc-range"), readout: $("tc-readout"), legend: $("tc-legend"), plot: $("tc-plot"), chartNote: $("tc-note"), table: $("tc-table"), burger: $("burger"),
	};
	const burgerOriginal = { label: refs.burger?.getAttribute("aria-label"), title: refs.burger?.getAttribute("title"), text: refs.burger?.querySelector(".lbl")?.textContent };
	const timeZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ""; } })();
	let view = "list";
	let range = DEFAULT_RANGE;
	let stats = { data: null, error: "", loading: false, key: "" };
	let statsCall, pickedDay = -1, resizeObserver, redrawFrame = 0;
	let filters = emptyFilters();
	let selected;
	let missing = false;
	let shown = false;
	let list = { tasks: [], next: 0, counts: null, owners: [], error: "", loading: false, loaded: false };
	let listKey = "";
	let loadingKey = "";
	let detail = { id: 0, data: null, error: "", loading: false };
	let listCall, detailCall, searchTimer, hiddenAt = 0;

	// Remember what was last looked at, so the next visit starts there. Storage can be unavailable; then every visit starts on the default.
	const remember = () => {
		try { localStorage.setItem(MEMORY_KEY, JSON.stringify({ view, status: filters.status, range })); } catch { /* not kept */ }
	};
	const remembered = () => {
		try { return readMemory(localStorage.getItem(MEMORY_KEY)); } catch { return readMemory(null); }
	};

	const hashFor = (id) => routeHash(id, filters);
	const currentHash = () => (view === "chart" ? chartHash(filters, range) : hashFor(selected));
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
		const meta = [STATUS_LABELS[state], ownerText(task)].filter(Boolean).join(" · ");
		return h("li", {}, h("a", { class: `tp-row st-${state}`, href: hashFor(task.id), "data-task": task.id, "aria-current": task.id === selected ? "page" : false },
			h("span", { class: "tp-glyph", "aria-hidden": "true", text: STATUS_GLYPHS[state] }),
			h("span", { class: "tp-line" }, h("span", { class: "tp-id", text: idText(task.id) }), " ", h("span", { class: "tp-subject", text: task.subject })),
			h("span", { class: "tp-meta", text: meta })));
	}

	function renderChips() {
		const buttons = STATUSES.map((status) => {
			const count = chipCount(status, list.counts);
			return h("button", { type: "button", class: "tn-stat", "data-status": status, "aria-pressed": String(filters.status === status) },
				h("span", { text: chipLabel(status) }), count === null ? null : h("span", { class: "tn-n", text: String(count) }));
		});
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
		$("tp-total").textContent = list.counts ? String(list.counts.all) : "";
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
		const meta = [STATUS_LABELS[state], ownerText(link)].filter(Boolean).join(" · ");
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
		fact("Assigned to", personNode(task.assignee, task.assigneeKey, task.assigneeRetired));
		fact("Created by", personNode(task.createdBy, task.createdByKey, task.createdByRetired));
		fact("Created", when(task.createdAt));
		fact("Started", when(task.startedAt));
		fact(task.status === "cancelled" ? "Cancelled" : "Closed", when(task.closedAt));
		fact(task.status === "cancelled" ? "Cancelled by" : "Closed by", personNode(task.closedBy, task.closedByKey, task.closedByRetired));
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

	// ─── the chart ─────────────────────────────────────────────────────────

	const statsKey = () => `${range}|${filters.owner}`;

	async function loadStats() {
		statsCall?.abort();
		const call = (statsCall = new AbortController());
		const key = statsKey();
		stats = { ...stats, loading: true, error: "", key };
		renderChart();
		try {
			const result = await fetchJson("api/worklist/stats", statsParams(filters, range, timeZone), call.signal);
			if (call.signal.aborted) return;
			if (!result.ok) throw new Error(result.message);
			stats = { data: result.body, error: "", loading: false, key };
			pickedDay = -1;
		} catch (error) {
			if (call.signal.aborted) return;
			stats = { ...stats, loading: false, error: error instanceof Error && error.message ? error.message : "The chart is unavailable right now." };
		}
		renderChart();
	}

	function renderReadout() {
		const days = stats.data?.days ?? [];
		if (!days.length) { refs.readout.textContent = ""; refs.legend.replaceChildren(); return; }
		const index = pickedDay >= 0 && pickedDay < days.length ? pickedDay : days.length - 1;
		const point = days[index];
		refs.readout.textContent = `${index === days.length - 1 ? "Now" : dayName(point.d)} · ${totalOf(point)} open`;
		const used = LAYERS.filter((layer) => days.some((day) => day[layer.key] > 0));
		refs.legend.replaceChildren(...used.map((layer) => {
			const swatch = h("i");
			swatch.style.background = layer.key === "unknown" ? "repeating-linear-gradient(45deg,#2a3140 0 3px,#4a5468 3px 5px)" : layer.colour;
			return h("span", {}, swatch, layer.label, point[layer.key] ? h("b", { text: String(point[layer.key]) }) : null);
		}));
	}

	function drawPlot() {
		const days = stats.data?.days ?? [];
		if (!days.length || refs.chartView.hidden) { refs.plot.replaceChildren(); return; }
		drawChart(refs.plot, stats.data, {
			selected: pickedDay >= 0 && pickedDay < days.length ? pickedDay : days.length - 1,
			onSelect: (index) => { pickedDay = index; renderReadout(); },
		});
	}

	function renderChart() {
		const buttons = RANGES.map((value) => h("button", { type: "button", "data-range": value, "aria-pressed": String(range === value), text: RANGE_LABELS[value] }));
		refs.range.replaceChildren(...buttons);
		refs.plot.setAttribute("aria-busy", String(stats.loading));
		const data = stats.data;
		refs.chartNote.classList.toggle("error", Boolean(stats.error));
		if (stats.error) refs.chartNote.textContent = stats.error;
		else if (stats.loading && !data) refs.chartNote.textContent = "Loading chart…";
		else if (data && !data.days.length) refs.chartNote.textContent = "There are no tasks to chart.";
		else if (data) {
			const parts = [];
			if (data.recordedFrom) parts.push(`Before ${dayName(data.recordedFrom)} the old tracker did not record when work started, so those days show open tasks without a status split.`);
			parts.push("Blocked is worked out from the tasks' current links.");
			refs.chartNote.textContent = parts.join(" ");
		} else refs.chartNote.textContent = "";
		renderReadout();
		drawPlot();
		refs.table.replaceChildren(...(data?.days.length ? [dataTable(data)] : []));
	}

	function scheduleRedraw() {
		if (redrawFrame) return;
		redrawFrame = requestAnimationFrame(() => { redrawFrame = 0; drawPlot(); });
	}

	// ─── address and visibility ────────────────────────────────────────────

	const closeDrawer = () => document.body.classList.remove("show-agents");

	function setBurger(on) {
		if (!refs.burger) return;
		refs.burger.setAttribute("aria-label", on ? "Tasks menu" : burgerOriginal.label ?? "Agents");
		refs.burger.setAttribute("title", on ? "Tasks menu" : burgerOriginal.title ?? "Agents");
		const label = refs.burger.querySelector(".lbl");
		if (label && burgerOriginal.text !== undefined) label.textContent = on ? " Tasks" : burgerOriginal.text;
	}

	function showView() {
		const chart = view === "chart";
		refs.listView.hidden = chart;
		refs.chartView.hidden = !chart;
		refs.listTools.inert = chart;
		refs.hint.hidden = !chart;
		refs.navList.href = routeHash(null, filters);
		refs.navChart.href = chartHash(filters, range);
		if (chart) { refs.navChart.setAttribute("aria-current", "page"); refs.navList.removeAttribute("aria-current"); }
		else { refs.navList.setAttribute("aria-current", "page"); refs.navChart.removeAttribute("aria-current"); }
	}

	function sync() {
		// Signed out, the whole app is hidden; an address typed then must not start requests.
		if ($("app")?.hidden) return;
		const route = parseRoute(location.hash);
		if (!route) return hide();
		const first = !shown;
		shown = true;
		document.body.classList.add("show-tasks");
		root.hidden = false;
		if (first) { setBurger(true); onShow(); }
		filters = route.filters;
		view = route.view === "chart" ? "chart" : "list";
		if (route.range) range = route.range;
		remember();
		selected = view === "list" ? route.id ?? undefined : undefined;
		missing = view === "list" && route.id === null;
		root.classList.toggle("has-task", view === "list" && route.id !== undefined);
		if (refs.search.value !== filters.q && document.activeElement !== refs.search) refs.search.value = filters.q;
		showView();
		if ((listKey !== filterKey() || !list.loaded) && !(list.loading && loadingKey === filterKey())) void loadList();
		else renderList();
		markSelected();
		if (view === "chart") {
			detailCall?.abort();
			if (stats.key !== statsKey() || !stats.data) { if (!(stats.loading && stats.key === statsKey())) void loadStats(); else renderChart(); }
			else renderChart();
			resizeObserver ??= new ResizeObserver(scheduleRedraw);
			resizeObserver.observe(refs.plot);
		} else {
			statsCall?.abort();
			resizeObserver?.disconnect();
			if (selected !== undefined && !missing) void loadDetail(selected);
			else { detailCall?.abort(); renderDetail(); }
		}
		if (first) refs.title.focus({ preventScroll: true });
	}

	function hide() {
		if (!shown) return;
		shown = false;
		listCall?.abort();
		detailCall?.abort();
		statsCall?.abort();
		resizeObserver?.disconnect();
		clearTimeout(searchTimer);
		document.body.classList.remove("show-tasks");
		setBurger(false);
		root.hidden = true;
		onHide();
	}

	function close() {
		history.replaceState(null, "", location.pathname + location.search);
		closeDrawer();
		hide();
	}

	/** Signing out: the next person must not see this one's tasks, filters or address. */
	function reset() {
		close();
		list = { tasks: [], next: 0, counts: null, owners: [], error: "", loading: false, loaded: false };
		listKey = "";
		detail = { id: 0, data: null, error: "", loading: false };
		stats = { data: null, error: "", loading: false, key: "" };
		filters = emptyFilters();
		range = DEFAULT_RANGE;
		view = "list";
		selected = undefined;
		pickedDay = -1;
		refs.search.value = "";
		refs.list.replaceChildren();
		refs.detail.replaceChildren();
		refs.plot.replaceChildren();
		refs.legend.replaceChildren();
		refs.table.replaceChildren();
		refs.readout.textContent = "";
	}

	function open() {
		location.hash = shown ? routeHash(null, filters) : memoryHash(remembered());
	}

	/** Filters change the address in place, so Back still leaves the page and does not step through every keystroke. */
	function changeFilters(change) {
		const ownerChanged = change.owner !== undefined && change.owner !== filters.owner;
		filters = { ...filters, ...change };
		remember();
		history.replaceState(null, "", currentHash());
		showView();
		void loadList();
		if (view === "chart" && ownerChanged) void loadStats();
		markSelected();
	}

	function changeRange(next) {
		if (!RANGES.includes(next) || next === range) return;
		range = next;
		remember();
		history.replaceState(null, "", currentHash());
		showView();
		void loadStats();
	}

	function refresh() {
		if (!shown) return;
		void loadList();
		if (view === "chart") void loadStats();
		else if (selected !== undefined && !missing) void loadDetail(selected);
	}

	function init() {
		window.addEventListener("hashchange", sync);
		document.addEventListener("visibilitychange", () => {
			if (document.hidden) hiddenAt = Date.now();
			else if (shown && hiddenAt && Date.now() - hiddenAt > REFRESH_AFTER_HIDDEN_MS) refresh();
		});
		$("tp-close").addEventListener("click", close);
		// A name on a task selects that agent: the page closes and the chat shows them, as if picked from the sidebar.
		refs.detail.addEventListener("click", (event) => {
			const button = event.target.closest("button[data-agent]");
			if (!button) return;
			const key = button.dataset.agent;
			close();
			onAgent(key);
		});
		$("tp-refresh").addEventListener("click", refresh);
		// On a phone the sidebar is a drawer: choosing a view or a status shows the result, so the drawer gets out of the way.
		for (const link of [refs.navList, refs.navChart]) link.addEventListener("click", closeDrawer);
		refs.range.addEventListener("click", (event) => {
			const button = event.target.closest("[data-range]");
			if (button) changeRange(button.dataset.range);
		});
		refs.chips.addEventListener("click", (event) => {
			const button = event.target.closest("[data-status]");
			if (!button) return;
			changeFilters({ status: button.dataset.status });
			closeDrawer();
		});
		refs.owner.addEventListener("change", () => { changeFilters({ owner: refs.owner.value }); closeDrawer(); });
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
				closeDrawer();
				// A task number opens that task once the list has narrowed to it.
				if (q !== filters.q) changeFilters({ q });
				const wanted = /^(?:t\s*)?#?\s*([1-9][0-9]*)$/i.exec(q);
				if (wanted) void openWhenListed(Number(wanted[1]));
			}
		});
		refs.more.addEventListener("click", () => void loadList(true));
		sync();
	}

	async function openWhenListed(id) {
		for (let i = 0; i < 40 && (list.loading || listKey !== filterKey()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
		if (list.tasks.length === 1 && list.tasks[0].id === id) location.hash = hashFor(id);
	}

	return { init, open, close, reset, sync, refresh, get shown() { return shown; } };
}
