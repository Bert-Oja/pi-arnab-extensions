// The header's view switcher: the Console's name, then a menu that moves between its global views (Agents, Tasks).
// While another view hides the agent list, a dot says an agent needs you or has something new.

const VIEWS = { agents: "Agents", tasks: "Tasks" };

/** The wording for the Agents entry and whether anything needs attention. Muted agents stay quiet about unread messages, as in the sidebar. */
export function attentionOf(agents) {
	let needs = 0, unread = 0;
	for (const agent of agents) {
		if (agent.flags > 0) needs += 1;
		else if (agent.unread > 0 && !agent.muted) unread += 1;
	}
	if (needs) return { level: "needs", count: needs, text: needs === 1 ? "1 needs you" : `${needs} need you` };
	if (unread) return { level: "unread", count: unread, text: `${unread} unread` };
	return { level: "none", count: 0, text: "" };
}

export function createViewSwitcher({ onPick = () => {} } = {}) {
	const $ = (id) => document.getElementById(id);
	const refs = { root: $("viewsw"), button: $("viewsw-btn"), label: $("viewsw-label"), dot: $("viewsw-dot"), menu: $("viewsw-menu"), note: $("viewsw-note") };
	let view = "agents";
	let attention = attentionOf([]);

	const items = () => [...refs.menu.querySelectorAll("button[data-view]")];

	function paint() {
		refs.label.textContent = VIEWS[view];
		for (const item of items()) item.setAttribute("aria-checked", String(item.dataset.view === view));
		// Away from the agent list nobody can see who needs you, so say it here; on the list itself it would only repeat the sidebar.
		const show = view !== "agents" && attention.level !== "none";
		refs.dot.hidden = !show;
		refs.dot.dataset.level = attention.level;
		refs.note.textContent = view !== "agents" && attention.text ? attention.text : "";
		refs.note.dataset.level = attention.level;
		refs.button.setAttribute("aria-label", show ? `View: ${VIEWS[view]}. ${attention.text} in Agents` : `View: ${VIEWS[view]}`);
	}

	function setOpen(open, focus) {
		refs.menu.hidden = !open;
		refs.button.setAttribute("aria-expanded", String(open));
		refs.button.classList.toggle("open", open);
		if (open) (items().find((item) => item.dataset.view === view) ?? items()[0]).focus();
		else if (focus) refs.button.focus();
	}

	return {
		init() {
			refs.button.addEventListener("click", () => setOpen(refs.menu.hidden));
			refs.menu.addEventListener("click", (event) => {
				const item = event.target.closest("button[data-view]");
				if (!item) return;
				setOpen(false, true);
				if (item.dataset.view !== view) onPick(item.dataset.view);
			});
			document.addEventListener("click", (event) => {
				if (!refs.menu.hidden && !event.target.closest("#viewsw")) setOpen(false);
			});
			refs.root.addEventListener("keydown", (event) => {
				if (event.key === "Escape" && !refs.menu.hidden) { event.preventDefault(); setOpen(false, true); return; }
				if (refs.menu.hidden || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
				event.preventDefault();
				const all = items();
				const at = all.indexOf(document.activeElement);
				all[(at + (event.key === "ArrowDown" ? 1 : all.length - 1)) % all.length].focus();
			});
			paint();
		},
		/** Which view is showing: "agents" or "tasks". */
		setView(next) {
			if (!VIEWS[next]) return;
			view = next;
			paint();
		},
		setAgents(agents) {
			attention = attentionOf(agents);
			paint();
		},
		get view() { return view; },
	};
}
