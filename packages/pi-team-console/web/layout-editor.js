import { layoutLabel, MAX_LAYOUT_GROUPS, MAX_LAYOUT_LABEL, newLayoutGroup, placeLayoutAgent, projectLayoutDraft, reorderLayoutGroup, setLayoutLead } from "./layout-draft.js";

function node(tag, text, className) {
	const el = document.createElement(tag);
	if (text !== undefined) el.textContent = text;
	if (className) el.className = className;
	return el;
}

export function createLayoutEditor(send, toast, actions) {
	const $ = (id) => document.getElementById(`layout-edit-${id}`);
	const item = $("open");
	const dialog = $("dialog");
	const workspace = $("workspace");
	const preview = $("preview");
	const feedback = $("feedback");
	const validation = $("validation");
	const newName = $("new-name");
	const add = $("add-button");
	const cancel = $("cancel");
	const save = $("save");
	const retry = $("retry");
	const focusPoints = new Map();
	let enabled = null;
	let draft = null;
	let detached = false; // A hub revision belongs to the socket that opened it.
	let pending = null;
	let rename = null;
	let notice = "";
	let dragging = null;
	let dropTarget = null;

	const canEdit = () => enabled === true && dialog.open && draft && !detached && !pending;
	const hasRoom = () => draft.groups.length < MAX_LAYOUT_GROUPS;

	function render() {
		const showDraft = enabled === true && !!draft;
		const saving = pending?.action === "save";
		const empty = showDraft && draft.groups.find((group) => !group.includeTeam && group.members.length === 0);
		const problem = empty ? `“${empty.label}” needs an agent. Add one or delete the empty group before saving.` : "";
		const message = notice || (saving ? "Saving shared layout…" : pending?.abandoned ? "Waiting for the previous request to finish…" : pending ? "Loading layout draft…" : "");
		if (feedback.textContent !== message) feedback.textContent = message;
		if (validation.textContent !== problem) validation.textContent = problem;
		validation.hidden = !problem;
		workspace.hidden = !showDraft;
		workspace.disabled = saving || detached;
		add.disabled = newName.disabled = showDraft && !hasRoom();
		save.hidden = !showDraft;
		save.disabled = saving || detached || !!empty || !!rename;
		cancel.disabled = saving;
		retry.hidden = enabled !== true || !!draft || !!pending;
	}

	function tracked(key, element) {
		focusPoints.set(key, element);
		return element;
	}

	function focusFirst(...keys) {
		for (const key of keys) {
			const el = focusPoints.get(key);
			if (el && !el.disabled) { el.focus(); return; }
		}
		(add.disabled ? cancel : newName).focus();
	}

	function button(label, click, description) {
		const el = node("button", label, "session-action");
		el.type = "button";
		if (description) {
			el.setAttribute("aria-label", description);
			el.title = description;
		}
		el.addEventListener("click", click);
		return el;
	}

	function setDropTarget(card, kind) {
		if (dropTarget && dropTarget !== card) delete dropTarget.dataset.drop;
		dropTarget = card;
		if (card) card.dataset.drop = kind;
	}

	function endDrag() {
		dragging = null;
		setDropTarget(null);
	}

	function handle(kind, id) {
		const el = node("span", "⠿", "layout-edit-handle");
		el.draggable = true;
		el.setAttribute("aria-hidden", "true");
		el.title = kind === "group" ? "Drag to reorder group" : "Drag to move agent";
		el.addEventListener("dragstart", (e) => {
			if (!canEdit()) { e.preventDefault(); return; }
			dragging = { kind, id };
			e.dataTransfer.effectAllowed = "move";
			// Supply a native drag payload without exposing a registry UUID or label to other applications.
			e.dataTransfer.setData("application/x-team-console-layout", kind);
		});
		el.addEventListener("dragend", endDrag);
		return el;
	}

	function moveAgent(id, targetId) {
		if (!canEdit()) return;
		const agent = draft.agents.find((entry) => entry.id === id);
		if (!agent) return;
		draft.groups = placeLayoutAgent(draft.groups, id, targetId);
		const { sections } = projectLayoutDraft(draft.groups, draft.agents);
		const destination = sections.find(({ rows }) => rows.some((row) => row.agent.id === id));
		notice = `${agent.label} is in ${destination?.group.label ?? "Other agents"}${targetId === null && destination ? " (team rule)" : ""}.`;
		redraw(`move:${id}`);
	}

	function moveGroup(id, targetId, after, preferred = "up") {
		if (!canEdit()) return;
		draft.groups = reorderLayoutGroup(draft.groups, id, targetId, after);
		const index = draft.groups.findIndex((group) => group.id === id);
		notice = `“${draft.groups[index].label}” is group ${index + 1} of ${draft.groups.length}.`;
		redraw(`${preferred}:${id}`, `${preferred === "up" ? "down" : "up"}:${id}`, `rename:${id}`);
	}

	function registerDrop(card, heading, group) {
		const target = (e) => {
			if (!dragging || !canEdit()) return null;
			if (dragging.kind === "agent") return "agent";
			if (!group || group.id === dragging.id) return null;
			const rect = heading.getBoundingClientRect();
			return e.clientY > rect.top + rect.height / 2 ? "after" : "before";
		};
		card.addEventListener("dragover", (e) => {
			const kind = target(e);
			if (!kind) { setDropTarget(null); return; }
			e.preventDefault();
			e.dataTransfer.dropEffect = "move";
			setDropTarget(card, kind);
		});
		card.addEventListener("dragleave", (e) => {
			if (dropTarget === card && (!e.relatedTarget || !card.contains(e.relatedTarget))) setDropTarget(null);
		});
		card.addEventListener("drop", (e) => {
			const kind = target(e);
			if (!kind) return;
			e.preventDefault();
			const { id } = dragging;
			if (kind === "agent") moveAgent(id, group?.id ?? null);
			else moveGroup(id, group.id, kind === "after");
		});
	}

	function agentRow({ agent, explicit }, group) {
		const row = node("li", undefined, "layout-edit-row");
		const detail = node("div");
		const isLead = group?.lead === agent.id;
		detail.append(node("strong", agent.label), node("div", isLead ? "Lead" : explicit ? "Explicit member" : group ? "Team rule" : "Unassigned", "layout-edit-context"));
		const controls = node("div", undefined, "layout-edit-controls");
		const select = tracked(`move:${agent.id}`, node("select"));
		select.setAttribute("aria-label", `Move ${agent.label} to a group`);
		function option(text, value, disabled = false) {
			const el = node("option", text);
			el.value = value;
			el.disabled = disabled;
			select.append(el);
		}
		option("Move to…", "", true);
		option("Use team rule / unassign", "@rule", !explicit);
		for (const dest of draft.groups) {
			if (dest.id === group?.id && explicit) continue;
			option(dest.id === group?.id ? `${dest.label} (make explicit)` : dest.label, dest.id);
		}
		select.value = "";
		// A native select can change as the user arrows through it. Commit only on Move.
		const move = button("Move", () => {
			if (select.value) moveAgent(agent.id, select.value === "@rule" ? null : select.value);
		}, `Move ${agent.label} to the selected destination`);
		move.disabled = true;
		select.addEventListener("change", () => { move.disabled = !select.value; });
		const placement = node("div", undefined, "layout-edit-placement");
		placement.append(select, move);
		controls.append(placement);
		if (group) {
			const label = isLead ? "Remove lead" : "Set as lead";
			controls.append(tracked(`lead:${agent.id}`, button(label, () => {
				if (!canEdit()) return;
				draft.groups = setLayoutLead(draft.groups, group.id, isLead ? null : agent.id);
				notice = isLead ? `${agent.label} remains an ordinary member of ${group.label}.` : `${agent.label} is now lead of ${group.label}.`;
				redraw(`lead:${agent.id}`);
			}, `${label}: ${agent.label}`)));
		}
		row.append(handle("agent", agent.id), detail, controls);
		return row;
	}

	function renameForm(group) {
		const form = node("form", undefined, "layout-edit-name-form");
		const label = node("label", "Group name");
		const input = tracked(`name:${group.id}`, node("input"));
		input.id = "layout-edit-rename-name";
		input.type = "text";
		input.maxLength = MAX_LAYOUT_LABEL;
		input.required = true;
		input.value = rename.value;
		label.htmlFor = input.id;
		input.addEventListener("input", () => { rename.value = input.value; });
		const apply = node("button", "Apply name", "session-action");
		apply.type = "submit";
		const back = button("Cancel rename", () => {
			rename = null;
			redraw(`rename:${group.id}`);
		});
		const controls = node("div", undefined, "layout-edit-controls");
		controls.append(input, apply, back);
		form.append(label, controls);
		form.addEventListener("submit", (e) => {
			e.preventDefault();
			if (!canEdit()) return;
			const name = layoutLabel(input.value);
			if (!name) { invalidName(input); return; }
			draft.groups = draft.groups.map((entry) => entry.id === group.id ? { ...entry, label: name } : entry);
			rename = null;
			notice = `Group renamed to “${name}” in the draft.`;
			redraw(`rename:${group.id}`);
		});
		return form;
	}

	function groupCard(group, rows, index) {
		const card = node("section", undefined, "layout-edit-group");
		const head = node("div", undefined, "layout-edit-group-head");
		const title = node("h3", group?.label ?? "Other agents");
		title.id = `layout-edit-group-${index}`;
		card.setAttribute("aria-labelledby", title.id);
		if (group) head.append(handle("group", group.id));
		head.append(title);
		card.append(head);
		if (group) {
			const controls = node("div", undefined, "layout-edit-controls");
			for (const [direction, offset, arrow] of [["up", -1, "↑"], ["down", 1, "↓"]]) {
				const neighbor = draft.groups[index + offset];
				const move = tracked(`${direction}:${group.id}`, button(arrow, () => {
					if (neighbor) moveGroup(group.id, neighbor.id, offset > 0, direction);
				}, `Move ${group.label} ${direction}`));
				move.disabled = !neighbor;
				controls.append(move);
			}
			const renameButton = tracked(`rename:${group.id}`, button("Rename", () => {
				if (!canEdit()) return;
				rename = { id: group.id, value: group.label };
				redraw(`name:${group.id}`);
			}, `Rename ${group.label}`));
			renameButton.disabled = !!rename;
			controls.append(renameButton, button("Delete", () => {
				if (!canEdit()) return;
				draft.groups = draft.groups.filter((entry) => entry.id !== group.id);
				if (rename?.id === group.id) rename = null;
				notice = `“${group.label}” was deleted from the draft only. Its agents now follow the remaining team rules or go to Other agents.`;
				const next = draft.groups[index] ?? draft.groups[index - 1];
				redraw(rename ? `name:${rename.id}` : `rename:${next?.id}`);
			}, `Delete ${group.label} from the draft`));
			head.append(controls);
			if (group.includeTeam) card.append(node("p", `Team rule: ${group.includeTeam}`, "layout-edit-context"));
			if (rename?.id === group.id) card.append(renameForm(group));
		} else card.append(node("p", "Dropping an agent here clears explicit placement; matching team rules still apply.", "layout-edit-context"));
		if (rows.length) {
			const list = node("ul");
			list.append(...rows.map((row) => agentRow(row, group)));
			card.append(list);
		} else card.append(node("p", group ? "No agents in this draft group." : "All agents are placed in groups.", "layout-edit-context"));
		registerDrop(card, head, group);
		return card;
	}

	function redraw(...focus) {
		endDrag();
		focusPoints.clear();
		if (enabled === true && draft) {
			const { sections, other } = projectLayoutDraft(draft.groups, draft.agents);
			preview.replaceChildren(...sections.map(({ group, rows }, index) => groupCard(group, rows, index)), groupCard(null, other, sections.length));
		} else preview.replaceChildren();
		render();
		if (focus.length) focusFirst(...focus);
	}

	function invalidName(input) {
		notice = `Enter a name of 1–${MAX_LAYOUT_LABEL} characters without control characters.`;
		render();
		input.focus();
	}

	$("add").addEventListener("submit", (e) => {
		e.preventDefault();
		if (!canEdit() || !hasRoom()) return;
		const name = layoutLabel(newName.value);
		if (!name) { invalidName(newName); return; }
		const group = newLayoutGroup(draft.groups, name);
		draft.groups = [...draft.groups, group];
		newName.value = "";
		notice = `“${group.label}” was added to the draft. Move an agent into it before saving.`;
		redraw(`rename:${group.id}`);
	});

	function requestOpen() {
		if (enabled !== true || !dialog.open || pending || draft) return;
		notice = "";
		if (send({ type: "layoutEdit", action: "open" })) pending = { action: "open" };
		else notice = "Not connected. Try again after reconnecting.";
		if (document.activeElement === retry && pending) cancel.focus();
		render();
	}

	function closeDialog() {
		if (pending?.action === "open") pending.abandoned = true;
		draft = rename = null;
		detached = false;
		newName.value = "";
		notice = "";
		if (dialog.open) {
			dialog.close();
			actions.focusTrigger();
		}
		redraw();
	}

	item.addEventListener("click", () => {
		if (enabled !== true || dialog.open) return;
		dialog.showModal();
		cancel.focus();
		render();
		requestOpen();
	});
	retry.addEventListener("click", requestOpen);
	function cancelEdit() {
		if (pending?.action !== "save") closeDialog();
	}
	cancel.addEventListener("click", cancelEdit);
	dialog.addEventListener("cancel", (e) => { e.preventDefault(); cancelEdit(); });
	save.addEventListener("click", () => {
		if (!canEdit() || save.disabled) return;
		const { revision, groups } = draft;
		notice = "";
		if (send({ type: "layoutEdit", action: "save", revision, groups })) {
			pending = { action: "save" };
			feedback.focus();
		} else notice = "Not connected. Your draft has not been sent.";
		render();
	});

	return {
		receive(snapshot) {
			if (typeof snapshot.enabled !== "boolean") return;
			const first = enabled !== true;
			enabled = snapshot.enabled;
			actions.setEnabled(item.id, enabled);
			if (!enabled) {
				const wasOpen = dialog.open;
				pending = null;
				closeDialog();
				if (wasOpen) toast(snapshot.error || "Layout editing permission is no longer available. The draft was discarded.");
				return;
			}
			if (pending?.abandoned && (snapshot.draft || snapshot.error)) {
				pending = null;
				notice = dialog.open ? "The previous request was discarded. Try again to open a fresh draft." : "";
			} else if (pending && snapshot.error) {
				const wasSaving = pending.action === "save";
				pending = null;
				notice = snapshot.error;
				render();
				if (wasSaving && !save.disabled) save.focus();
			} else if (pending?.action === "save" && snapshot.saved) {
				pending = null;
				closeDialog();
				toast("Shared layout saved.");
				return;
			} else if (pending?.action === "open" && dialog.open && snapshot.draft) {
				pending = null;
				draft = structuredClone(snapshot.draft);
				// Preview order is for browsing only; the sidebar still owns the actual peer sort.
				draft.agents.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
				notice = "";
				redraw();
				return;
			} else if (first && dialog.open) {
				if (!draft) notice = "Connected. Try again to open a fresh draft.";
				redraw();
				return;
			}
			render();
		},
		disconnected() {
			const wasSaving = pending?.action === "save";
			detached = !!draft;
			enabled = pending = null;
			actions.setEnabled(item.id, false);
			notice = wasSaving ? "Connection lost before the hub confirmed the save. Nothing was resent. Cancel and reopen to check the saved layout." :
				draft ? "Connection lost. This draft can’t be saved on a new connection. Cancel and reopen for a fresh draft." :
				"Connection lost. Waiting for the hub to confirm editing permission.";
			redraw();
			if (dialog.open) cancel.focus();
		},
		reset() {
			enabled = pending = null;
			actions.setEnabled(item.id, false);
			closeDialog();
		},
	};
}
