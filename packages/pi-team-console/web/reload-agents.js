// Previews belong to this tab and socket; only hub snapshots describe batch progress.
const $ = (id) => document.getElementById(id);
const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };
const waitReasons = {
	turn: "Pi is running a turn",
	prompt: "Pi is waiting for input",
	compaction: "Pi is compacting context",
	subagents: "Subagent or workflow work is active or queued",
	"queued-messages": "Pi has pending messages",
	draft: "There is unsent text in Pi’s editor",
	"session-change": "A session change is in progress",
	"model-change": "A model change is in progress",
	"another-reload": "Another reload is in progress",
	"idle-check": "Pi has not reported that it is safe to reload",
	"batch-order": "Queued behind another agent",
};

export function createReloadAgents(send, toast) {
	const actions = $("reload-actions");
	const toggle = $("reload-toggle");
	const menu = $("reload-menu");
	const item = $("reload-open");
	const dialog = $("reload-dialog");
	const counts = $("reload-preview");
	const progress = $("reload-progress");
	const waitingList = $("reload-waiting");
	let waitingAgents = [];
	let renderedWaiting = "[]";
	const status = $("reload-feedback");
	const dismiss = $("reload-dismiss");
	const refresh = $("reload-preview-again");
	const confirm = $("reload-confirm");
	const cancel = $("reload-cancel");
	// null means no capability snapshot on this socket (including an older hub).
	let enabled = null;
	let preview = null;
	let batch = null;
	let pending = null;
	let expiry;
	let feedback = "";
	const activeBatch = () => batch && !batch.finished;

	function showMenu(open, focus = false) {
		menu.hidden = !open;
		toggle.setAttribute("aria-expanded", String(open));
		if (focus) (open ? item : toggle).focus();
	}

	function clearPreview() {
		clearTimeout(expiry);
		preview = null;
	}

	function expirePreview() {
		clearPreview();
		feedback = "This preview expired. Get a new preview before confirming.";
		render();
	}

	function render() {
		const focused = document.activeElement;
		actions.hidden = enabled !== true;
		if (actions.hidden) {
			showMenu(false);
			if (focused === toggle || focused === item) $("q").focus({ preventScroll: true });
		}
		counts.hidden = !preview;
		text(counts, preview ? `${preview.total} target${preview.total === 1 ? "" : "s"} · ${preview.busy} busy${preview.total ? "" : " · No agents to reload"}` : "");
		progress.hidden = !batch;
		text(progress, batch ? `${batch.finished ? "Reload finished" : "Reload progress"}: ${batch.waiting} waiting, ${batch.reloading} reloading, ${batch.reloaded} reloaded, ${batch.skipped} skipped, ${batch.unconfirmed} unconfirmed.` : "");
		waitingList.hidden = waitingAgents.length === 0;
		const signature = JSON.stringify(waitingAgents);
		if (signature !== renderedWaiting) {
			renderedWaiting = signature;
			waitingList.replaceChildren(...waitingAgents.map(({ label, reason }) => {
				const li = document.createElement("li");
				const message = Object.hasOwn(waitReasons, reason) ? waitReasons[reason] : waitReasons["idle-check"];
				li.textContent = `${label} — ${message}`;
				return li;
			}));
		}
		const working = pending?.action === "preview" ? "Getting preview…" : pending?.action === "confirm" ? "Queueing reloads…" : pending?.action === "cancel" ? "Cancelling waiting reloads…" : "";
		text(status, enabled === false ? "Reload permission is not enabled for this account." : feedback || working || (enabled === null ? "Reload controls are unavailable until the hub sends an update." : ""));
		refresh.hidden = enabled !== true || !!preview || !!activeBatch() || !!pending;
		text(refresh, batch ? "Preview another reload" : "Get preview");
		confirm.hidden = enabled !== true || !preview || !!activeBatch();
		confirm.disabled = !!pending || !preview?.total;
		cancel.hidden = enabled !== true || !activeBatch() || batch.waiting === 0;
		cancel.disabled = !!pending;
		if (dialog.open && [refresh, confirm, cancel].includes(focused) && (focused.hidden || focused.disabled)) dismiss.focus();
	}

	function request(action, id) {
		if (enabled !== true || pending || !dialog.open) return;
		feedback = "";
		if (!send({ type: "reloadAgents", action, ...(id === undefined ? {} : { id }) })) {
			clearPreview();
			feedback = "Not connected. Try again after reconnecting.";
			render();
			return;
		}
		pending = { action, id, skipped: batch?.skipped };
		if (action === "confirm") clearPreview();
		render();
	}

	function closeDialog() {
		if (!dialog.open) return;
		clearPreview();
		// The next open must not bind a reply to an abandoned preview request.
		if (pending?.action === "preview") pending.abandoned = true;
		dialog.close();
		const back = !actions.hidden && toggle.getClientRects().length && getComputedStyle(toggle).visibility === "visible" ? toggle : $("q");
		back.focus({ preventScroll: true });
	}

	toggle.addEventListener("click", () => showMenu(menu.hidden, true));
	toggle.addEventListener("keydown", (e) => {
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
		e.preventDefault();
		showMenu(true, true);
	});
	item.addEventListener("keydown", (e) => {
		if (e.key === "Tab") {
			showMenu(false, true); // Let the browser tab forward or backward from the trigger.
		} else if (e.key === "Escape" || e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
			e.preventDefault();
			if (e.key === "Escape") showMenu(false, true);
		}
	});
	for (const event of ["click", "focusin"]) {
		document.addEventListener(event, (e) => {
			if (!menu.hidden && !actions.contains(e.target)) showMenu(false, document.activeElement === item);
		});
	}
	item.addEventListener("click", () => {
		if (enabled !== true || dialog.open) return;
		showMenu(false, true);
		dialog.showModal();
		dismiss.focus();
		if (!batch && !pending) request("preview");
		else render();
	});
	dismiss.addEventListener("click", closeDialog);
	dialog.addEventListener("cancel", (e) => { e.preventDefault(); closeDialog(); });
	refresh.addEventListener("click", () => { if (!preview && !activeBatch()) request("preview"); });
	confirm.addEventListener("click", () => {
		if (!preview?.total || activeBatch()) return;
		if (preview.expiresAt <= Date.now()) { expirePreview(); return; }
		request("confirm", preview.id);
	});
	cancel.addEventListener("click", () => { if (activeBatch() && batch.waiting > 0) request("cancel", batch.id); });

	function clearSocket() {
		enabled = batch = pending = null;
		waitingAgents = [];
		clearPreview();
	}

	return {
		receive(snapshot) {
			if (typeof snapshot.enabled !== "boolean") return;
			const first = enabled === null;
			const lostPermission = !snapshot.enabled && !!pending;
			enabled = snapshot.enabled;
			batch = enabled ? snapshot.batch ?? null : null;
			waitingAgents = batch?.waiting && Array.isArray(snapshot.waitingAgents) ? snapshot.waitingAgents : [];
			if (!enabled) {
				pending = null;
				clearPreview();
				feedback = "";
			} else if (first && !feedback && dialog.open && !batch) {
				feedback = "Connected. Get a fresh preview to continue.";
			}
			if (typeof snapshot.error === "string" && snapshot.error) {
				pending = null;
				clearPreview();
				feedback = snapshot.error;
				if (!dialog.open) toast(feedback);
			} else if (pending?.action === "preview" && snapshot.preview) {
				if (!pending.abandoned && dialog.open && !activeBatch()) {
					preview = snapshot.preview;
					const delay = preview.expiresAt - Date.now();
					if (delay > 0) expiry = setTimeout(expirePreview, delay);
					else expirePreview();
				}
				pending = null;
			} else if (pending?.action === "confirm" && batch?.id === pending.id) {
				pending = null;
			} else if (pending?.action === "cancel" && (!activeBatch() || batch.id !== pending.id || batch.waiting === 0 || batch.skipped > pending.skipped)) {
				pending = null;
			}
			if (activeBatch()) clearPreview();
			if (lostPermission && !snapshot.error && !dialog.open) toast("Reload permission is no longer enabled.");
			render();
		},
		disconnected() {
			const uncertain = pending?.action === "confirm" || pending?.action === "cancel";
			clearSocket();
			feedback = uncertain ? "Connection lost before the hub confirmed your request. Check the latest progress after reconnecting. Nothing was resent." : "";
			if (uncertain && !dialog.open) toast(feedback);
			render();
		},
		reset() {
			clearSocket();
			feedback = "";
			render();
			closeDialog();
		},
	};
}
