import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { createReloadAgents } from "../web/reload-agents.js";
import type { ReloadAgentsRequest, ReloadAgentsUpdate } from "../src/protocol.ts";

const page = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const packet = (action: "preview" | "confirm" | "cancel", id?: string) => ({ type: "reloadAgents", action, ...(id ? { id } : {}) });
const makePreview = (id = "preview-1", extra = {}) => ({ id, total: 5, busy: 2, expiresAt: Date.now() + 10_000, ...extra });
const makeBatch = (extra = {}) => ({ id: "preview-1", expiresAt: Date.now() + 60_000, waiting: 2, reloading: 1, reloaded: 1, skipped: 0, unconfirmed: 1, finished: false, ...extra });

// Run the controller against the page's actual element IDs/initial visibility, with a fake socket.
function setup(t: TestContext) {
	let activeElement: Element | null = null;
	class Element extends EventTarget {
		attributes = new Map<string, string>();
		open = false;
		disabled = false;
		textContent = "";
		children: Element[] = [];
		id: string;
		hidden: boolean;
		constructor(id: string, hidden = false) { super(); this.id = id; this.hidden = hidden; }
		setAttribute(name: string, value: string) { this.attributes.set(name, value); }
		replaceChildren(...children: Element[]) { this.children = children; }
		focus() { activeElement = this; }
		getClientRects() { return this.hidden ? [] : [{}]; }
		showModal() { this.open = true; }
		close() { this.open = false; }
		contains(target: Element) { return target === this || ["reload-toggle", "reload-menu", "reload-open"].includes(target.id); }
		set innerHTML(_value: string) { assert.fail("reload results must not be interpreted as markup"); }
	}
	const elements = new Map([...page.matchAll(/<[^<>]*\bid="([\w-]+)"[^<>]*>/g)]
		.map(([markup, id]) => [id!, new Element(id!, /\shidden\b/.test(markup))]));
	const el = (id: string) => {
		const node = elements.get(id);
		assert.ok(node, `page lacks #${id}`);
		return node;
	};
	const doc = Object.assign(new EventTarget(), { getElementById: el, createElement: (tag: string) => new Element(tag) });
	Object.defineProperty(doc, "activeElement", { get: () => activeElement });
	Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
	Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: () => ({ visibility: "visible" }) });
	const sent: ReloadAgentsRequest[] = [];
	const toasts: string[] = [];
	let connected = true;
	const ui = createReloadAgents((msg: ReloadAgentsRequest) => connected && (sent.push(msg), true), (message: string) => toasts.push(message));
	t.after(() => {
		ui.reset();
		Reflect.deleteProperty(globalThis, "document");
		Reflect.deleteProperty(globalThis, "getComputedStyle");
	});
	const click = (id: string) => el(id).dispatchEvent(new Event("click"));
	const key = (id: string, key: string) => el(id).dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key }));
	const open = () => { click("reload-toggle"); click("reload-open"); };
	const receive = (m: Omit<ReloadAgentsUpdate, "type">) => ui.receive({ type: "reloadAgents", ...m });
	return { ...ui, el, click, key, open, receive, sent, toasts, focused: () => activeElement, socket: (open: boolean) => { connected = open; } };
}

test("the capability gates a separate keyboard-accessible sidebar menu and opening only previews", (t) => {
	const ui = setup(t);
	const toggle = ui.el("reload-toggle");
	const dialog = ui.el("reload-dialog");
	assert.ok(page.indexOf('id="session-new"') < page.indexOf('id="reload-toggle"'));
	assert.match(page, /id="reload-dismiss"[^>]*>Hide<\/button>/);
	assert.equal(ui.el("reload-actions").hidden, true, "an older hub leaves the menu hidden");
	ui.receive({ enabled: true });
	assert.equal(ui.el("reload-actions").hidden, false);
	ui.key("reload-toggle", "ArrowDown");
	assert.equal(toggle.attributes.get("aria-expanded"), "true");
	assert.equal(ui.focused(), ui.el("reload-open"));
	ui.key("reload-open", "Escape");
	assert.equal(toggle.attributes.get("aria-expanded"), "false");
	assert.equal(ui.focused(), toggle);
	assert.deepEqual(ui.sent, []);
	ui.open();
	assert.equal(dialog.open, true);
	assert.equal(ui.focused(), ui.el("reload-dismiss"));
	assert.equal(ui.el("reload-confirm").hidden, true);
	ui.receive({ enabled: true }); // Unsolicited status must not complete the pending preview.
	ui.receive({ enabled: true, preview: makePreview() });
	assert.match(ui.el("reload-preview").textContent, /5 targets · 2 busy/);
	assert.deepEqual(ui.sent, [packet("preview")]);
	ui.click("reload-confirm");
	ui.click("reload-confirm");
	assert.deepEqual(ui.sent, [packet("preview"), packet("confirm", "preview-1")]);
	dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
	assert.equal(dialog.open, false);
	assert.equal(ui.focused(), toggle);
});

test("server progress remains accessible while closed, and cancellation targets waiting agents only", (t) => {
	const ui = setup(t);
	ui.receive({ enabled: true, batch: makeBatch() });
	assert.equal(ui.el("reload-dialog").open, false);
	assert.equal(ui.el("reload-actions").hidden, false);
	assert.deepEqual(ui.sent, []);
	ui.open();
	assert.match(ui.el("reload-progress").textContent, /2 waiting, 1 reloading, 1 reloaded, 0 skipped, 1 unconfirmed/);
	assert.equal(ui.el("reload-cancel").hidden, false);
	assert.deepEqual(ui.sent, [], "opening active progress does not send a new preview or queue work");
	ui.click("reload-dismiss");
	assert.equal(ui.el("reload-dialog").open, false);
	assert.deepEqual(ui.sent, [], "Hide does not cancel an active batch");
	ui.open();
	assert.match(ui.el("reload-progress").textContent, /2 waiting/);
	ui.click("reload-cancel");
	ui.receive({ enabled: true, batch: makeBatch() });
	ui.click("reload-cancel");
	assert.deepEqual(ui.sent, [packet("cancel", "preview-1")]);
	ui.receive({ enabled: true, batch: makeBatch({ waiting: 0, skipped: 2 }) });
	assert.match(ui.el("reload-progress").textContent, /0 waiting, 1 reloading, 1 reloaded, 2 skipped, 1 unconfirmed/);
	assert.equal(ui.el("reload-cancel").hidden, true);
	ui.click("reload-cancel");
	assert.equal(ui.sent.length, 1);
	ui.click("reload-dismiss");
	ui.receive({ enabled: true, batch: makeBatch({ waiting: 0, reloading: 0, reloaded: 2, skipped: 2, finished: true }) });
	ui.open();
	assert.match(ui.el("reload-progress").textContent, /Reload finished/);
	assert.equal(ui.el("reload-preview-again").hidden, false);
	assert.equal(ui.sent.length, 1);
	ui.click("reload-preview-again");
	assert.deepEqual(ui.sent.at(-1), packet("preview"));
});

test("waiting details show names and reasons as text and clear on permission loss", (t) => {
	const ui = setup(t);
	ui.receive({ enabled: true, batch: makeBatch(), waitingAgents: [{ label: "Fixture <b>name</b>", reason: "draft" }, { label: "Second", reason: "batch-order" }] });
	const list = ui.el("reload-waiting");
	assert.equal(list.hidden, false);
	assert.deepEqual(list.children.map((el: { textContent: string }) => el.textContent), ["Fixture <b>name</b> — There is unsent text in Pi’s editor", "Second — Queued behind another agent"]);
	ui.receive({ enabled: false });
	assert.equal(list.hidden, true);
	assert.deepEqual(list.children, []);
});

test("permission loss and late or expired previews never leave a confirmable token", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
	const ui = setup(t);
	ui.receive({ enabled: false });
	assert.equal(ui.el("reload-actions").hidden, true);
	ui.open();
	assert.equal(ui.el("reload-dialog").open, false);
	assert.deepEqual(ui.sent, []);
	ui.receive({ enabled: true });
	assert.deepEqual(ui.sent, [], "permission changes do not send requests on their own");
	ui.open();
	ui.click("reload-dismiss");
	ui.open();
	ui.receive({ enabled: true, preview: makePreview("abandoned") });
	assert.equal(ui.el("reload-confirm").hidden, true);
	assert.deepEqual(ui.sent, [packet("preview")]);
	ui.click("reload-preview-again");
	ui.receive({ enabled: true, preview: makePreview("short-lived", { expiresAt: Date.now() + 1 }) });
	assert.equal(ui.el("reload-confirm").hidden, false);
	ui.el("reload-confirm").focus();
	t.mock.timers.tick(1);
	assert.equal(ui.focused(), ui.el("reload-dismiss"));
	assert.match(ui.el("reload-feedback").textContent, /expired/);
	ui.click("reload-confirm");
	ui.click("reload-preview-again");
	ui.receive({ enabled: true, preview: makePreview("no-targets", { total: 0, busy: 0 }) });
	assert.match(ui.el("reload-preview").textContent, /0 targets · 0 busy/);
	assert.equal(ui.el("reload-confirm").disabled, true);
	ui.click("reload-confirm");
	ui.click("reload-dismiss");
	ui.open();
	ui.receive({ enabled: true, preview: makePreview("revoked") });
	ui.el("reload-confirm").focus();
	ui.receive({ enabled: false });
	assert.equal(ui.el("reload-actions").hidden, true);
	assert.equal(ui.el("reload-dialog").open, true);
	assert.equal(ui.focused(), ui.el("reload-dismiss"));
	assert.match(ui.el("reload-feedback").textContent, /permission/);
	ui.click("reload-dismiss");
	assert.equal(ui.focused(), ui.el("q"), "do not return focus to a hidden trigger");
	ui.receive({ enabled: true, preview: makePreview("unsolicited") });
	ui.click("reload-confirm");
	assert.deepEqual(ui.sent, [packet("preview"), packet("preview"), packet("preview"), packet("preview")]);
});

test("failed sends, server errors, reconnect and sign-out do not replay a request", (t) => {
	const ui = setup(t);
	ui.receive({ enabled: true });
	ui.socket(false);
	ui.open();
	assert.match(ui.el("reload-feedback").textContent, /Not connected/);
	assert.deepEqual(ui.sent, []);
	ui.socket(true);
	ui.click("reload-preview-again");
	ui.receive({ enabled: true, error: "Preview unavailable <em>now</em>" });
	assert.equal(ui.el("reload-feedback").textContent, "Preview unavailable <em>now</em>");
	ui.click("reload-preview-again");
	ui.receive({ enabled: true, preview: makePreview() });
	ui.click("reload-confirm");
	ui.disconnected();
	assert.equal(ui.el("reload-actions").hidden, true);
	assert.match(ui.el("reload-feedback").textContent, /Nothing was resent/);
	ui.receive({ enabled: true, batch: makeBatch() });
	assert.match(ui.el("reload-progress").textContent, /2 waiting/);
	assert.deepEqual(ui.sent, [packet("preview"), packet("preview"), packet("confirm", "preview-1")]);
	ui.click("reload-cancel");
	ui.click("reload-dismiss");
	ui.receive({ enabled: true, batch: makeBatch(), error: "No matching reload batch." });
	assert.deepEqual(ui.toasts, ["No matching reload batch."]);
	ui.open();
	assert.match(ui.el("reload-feedback").textContent, /No matching reload batch/);
	ui.reset();
	assert.equal(ui.el("reload-dialog").open, false);
	assert.equal(ui.el("reload-actions").hidden, true);
	assert.equal(ui.el("reload-progress").hidden, true);
});
