import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { parseAccess } from "../src/access.ts";
import type { HubToBridge, HubToBrowser } from "../src/protocol.ts";
import { agentsMsg, agentOf, fixture, KEY, KEY2, login, openBridge, openBrowser } from "./helpers.ts";

const preset = { ref: "test/vendor/model", thinking: "high" as const };
const options = [{ ref: preset.ref, provider: "test", id: "vendor/model", thinkingLevels: ["high"] }];
const catalogResult = (requestId: string) => (m: HubToBrowser) => m.type === "modelCatalogResult" && m.requestId === requestId;
const catalogRequest = (m: HubToBridge): m is Extract<HubToBridge, { type: "modelCatalog" }> => m.type === "modelCatalog";

async function openAs(fx: Awaited<ReturnType<typeof fixture>>, id = "arnab") {
	return openBrowser(fx, (await login(fx, id)).cookie ?? "");
}

test("model requests require chat access, correlate by bridge, and reply only to the requesting tab", async () => {
	const access = parseAccess({ users: { johnny: { agents: "none", teams: { ml: "view" } } } }, ["arnab", "johnny"]);
	const fx = await fixture(undefined, undefined, { access });
	try {
		const [primary, wrong] = await Promise.all([openBridge(fx, KEY, { modelPicker: true }), openBridge(fx, KEY2, { modelPicker: true })]);
		const chatCookie = (await login(fx)).cookie ?? "";
		const chat = await openBrowser(fx, chatCookie);
		const secondTab = await openBrowser(fx, chatCookie);
		const view = await openAs(fx, "johnny");
		await chat.waitFor((m) => agentsMsg(m) && agentOf(m)?.modelPicker === true);

		for (const type of ["modelCatalog", "modelApply"] as const) {
			view.send({ type, agentKey: KEY, requestId: type, preset });
			const reply = await view.waitFor((m) => (m.type === "modelCatalogResult" || m.type === "modelApplyResult") && m.type === `${type}Result` && m.requestId === type);
			assert.deepEqual(reply, { type: `${type}Result`, agentKey: KEY, requestId: type, ok: false, error: "This agent is read-only for you." });
		}
		view.send({ type: "modelCatalog", agentKey: KEY2, requestId: "hidden" });
		assert.deepEqual(await view.waitFor(catalogResult("hidden")), { type: "modelCatalogResult", agentKey: KEY2, requestId: "hidden", ok: false, error: "Unknown agent" });
		assert.equal(primary.messages.some(catalogRequest), false);

		chat.send({ type: "modelCatalog", agentKey: KEY, requestId: "same-id" });
		const first = await primary.waitFor(catalogRequest);
		secondTab.send({ type: "modelCatalog", agentKey: KEY, requestId: "same-id" });
		const second = await primary.waitFor((m): m is ReturnTypeOfRequest => catalogRequest(m) && m.requestId !== first.requestId);
		assert.notEqual(first.requestId, "same-id");
		assert.notEqual(second.requestId, first.requestId);
		wrong.send({ type: "modelCatalogResult", requestId: first.requestId, ok: true, models: [], stale: true });
		// Order a fence on the wrong bridge to ensure the mismatched reply has been processed.
		wrong.send({ type: "listUsers", requestId: "fence" });
		await wrong.waitFor((m) => m.type === "usersResult" && m.requestId === "fence");
		primary.send({ type: "modelCatalogResult", requestId: first.requestId, ok: true, models: options, current: preset, stale: false });
		primary.send({ type: "modelCatalogResult", requestId: second.requestId, ok: true, models: [], stale: true });
		assert.deepEqual(await chat.waitFor(catalogResult("same-id")), {
			type: "modelCatalogResult", agentKey: KEY, requestId: "same-id", ok: true, models: options, current: preset, stale: false,
		});
		assert.deepEqual(await secondTab.waitFor(catalogResult("same-id")), {
			type: "modelCatalogResult", agentKey: KEY, requestId: "same-id", ok: true, models: [], stale: true,
		});
		assert.equal(view.messages.some(catalogResult("same-id")), false);

		chat.send({ type: "modelApply", agentKey: KEY, requestId: "bad", preset: { ...preset, thinking: "fast" } });
		assert.deepEqual(await chat.waitFor((m) => m.type === "modelApplyResult" && m.requestId === "bad"), {
			type: "modelApplyResult", agentKey: KEY, requestId: "bad", ok: false, error: "Invalid model preset.",
		});
		assert.equal(primary.messages.some((m) => m.type === "modelApply"), false);
	} finally {
		await fx.cleanup();
	}
});

type ReturnTypeOfRequest = Extract<HubToBridge, { type: "modelCatalog" }>;

const applyRequest = (m: HubToBridge): m is Extract<HubToBridge, { type: "modelApply" }> => m.type === "modelApply";
type ApplyResult = Extract<HubToBrowser, { type: "modelApplyResult" | "modelCatalogResult" }> & { type: "modelApplyResult" };
const applyResult = (id: string) => (m: HubToBrowser): m is ApplyResult => m.type === "modelApplyResult" && m.requestId === id;
const prompt = (m: HubToBridge): m is Extract<HubToBridge, { type: "prompt" }> => m.type === "prompt";
const restrictedAccess = (modelSwitch: string[]) => parseAccess({ users: { johnny: { modelSwitch } } }, ["arnab", "johnny"]);

test("the hub enforces per-user model targets independently of chat, including across config reload", async () => {
	const fx = await fixture(undefined, undefined, { access: restrictedAccess(["test/vendor/*"]) });
	try {
		const bridge = await openBridge(fx, KEY, { modelPicker: true }); // The picker predates restricted slash support.
		const otherModel = { ref: "test/other", provider: "test", id: "other", thinkingLevels: ["high"] };
		const models = [...options, otherModel];
		const current = { ref: otherModel.ref };
		const limited = await openAs(fx, "johnny");
		const unlimited = await openAs(fx);
		const allFor = async (tab: typeof limited, id: string) => {
			const pending = bridge.next(catalogRequest);
			tab.send({ type: "modelCatalog", agentKey: KEY, requestId: id });
			const req = await pending;
			assert.equal(req.type, "modelCatalog");
			bridge.send({ type: "modelCatalogResult", requestId: req.requestId, ok: true, models, current });
			return tab.waitFor(catalogResult(id));
		};
		assert.deepEqual(await allFor(limited, "limited"), { type: "modelCatalogResult", agentKey: KEY, requestId: "limited", ok: true, models: options, stale: false, current });
		assert.deepEqual(await allFor(unlimited, "unlimited"), { type: "modelCatalogResult", agentKey: KEY, requestId: "unlimited", ok: true, models, stale: false, current });
		const apply = (tab: typeof limited, id: string, ref: string) => tab.send({ type: "modelApply", agentKey: KEY, requestId: id, preset: { ref } });
		apply(limited, "forbidden", otherModel.ref);
		const denied = await limited.waitFor(applyResult("forbidden"));
		assert.ok(!denied.ok);
		assert.match(denied.error ?? "", /not allowed/);
		assert.equal(bridge.messages.some(applyRequest), false);
		apply(limited, "permitted", preset.ref);
		const first = await bridge.waitFor(applyRequest);
		assert.equal(first.preset.ref, preset.ref);
		bridge.send({ type: "modelApplyResult", requestId: first.requestId, ok: true, current: { ref: preset.ref } });
		assert.equal((await limited.waitFor(applyResult("permitted"))).ok, true);
		apply(unlimited, "other-user", otherModel.ref);
		const unrestricted = await bridge.waitFor((m): m is Extract<HubToBridge, { type: "modelApply" }> => applyRequest(m) && m.requestId !== first.requestId);
		assert.equal(unrestricted.preset.ref, otherModel.ref);
		bridge.send({ type: "modelApplyResult", requestId: unrestricted.requestId, ok: true, current });
		assert.equal((await unlimited.waitFor(applyResult("other-user"))).ok, true);

		const pending = bridge.next(catalogRequest);
		limited.send({ type: "modelCatalog", agentKey: KEY, requestId: "racing-reload" });
		const req = await pending;
		assert.equal(req.type, "modelCatalog");
		const config = fx.hub["options"].config;
		await fx.hub.reloadConfig({ ...config, access: restrictedAccess([]) });
		await limited.waitFor((m) => m.type === "modelSwitchPolicy" && typeof m.revision === "string");
		assert.equal(unlimited.messages.some((m) => m.type === "modelSwitchPolicy"), false);
		bridge.send({ type: "modelCatalogResult", requestId: req.requestId, ok: true, models, current });
		assert.deepEqual(await limited.waitFor(catalogResult("racing-reload")), { type: "modelCatalogResult", agentKey: KEY, requestId: "racing-reload", ok: true, models: [], stale: false, current });
		apply(limited, "empty", preset.ref);
		assert.equal((await limited.waitFor(applyResult("empty"))).ok, false);
		assert.equal(bridge.messages.filter(applyRequest).length, 2);
		await fx.hub.reloadConfig({ ...config, access: parseAccess(undefined, ["arnab", "johnny"]) });
		await limited.waitFor((m) => m.type === "modelSwitchPolicy" && m.revision === undefined);
		assert.deepEqual(await allFor(limited, "lifted"), { type: "modelCatalogResult", agentKey: KEY, requestId: "lifted", ok: true, models, stale: false, current });
	} finally {
		await fx.cleanup();
	}
});

test("older bridges never see restricted slash model arguments, while chat and bare status still work", async () => {
	const fx = await fixture(undefined, undefined, { access: restrictedAccess(["test/vendor/*"]) });
	try {
		const bridge = await openBridge(fx, KEY, { modelPicker: true });
		const browser = await openAs(fx, "johnny");
		const requestId = `${Date.now()}-${"1".repeat(32)}`;
		browser.send({ type: "send", agentKey: KEY, text: "  /MoDEL\t test/vendor/model", requestId });
		const rejected = await browser.waitFor((m) => m.type === "sendResult" && m.requestId === requestId);
		assert.equal(rejected.type, "sendResult");
		assert.equal(rejected.status, "rejected");
		assert.match(rejected.error ?? "", /Use the model picker/);
		browser.send({ type: "send", agentKey: KEY, text: "/model list" });
		assert.equal((await browser.waitFor((m) => m.type === "error")).type, "error");
		for (const text of ["Ordinary chat", "/model", "/model/config.json is a path", "/thinking high"]) {
			browser.send({ type: "send", agentKey: KEY, text });
			const forwarded = await bridge.waitFor((m): m is Extract<HubToBridge, { type: "prompt" }> => prompt(m) && m.text === text);
			assert.equal(forwarded.modelSwitch, undefined);
		}
		assert.equal(bridge.messages.filter(prompt).length, 4);
		assert.equal((await fx.hub.store.tail(KEY)).messages.filter((m) => m.role === "user").length, 4);
	} finally {
		await fx.cleanup();
	}
});

test("adding restrictions during history save cannot forward an unrestricted slash switch to an older bridge", { timeout: 8000 }, async () => {
	const fx = await fixture();
	let resume = () => {};
	try {
		const bridge = await openBridge(fx, KEY, { modelPicker: true });
		const browser = await openAs(fx, "johnny");
		const append = fx.hub.store.appendWebMessageOnce.bind(fx.hub.store);
		const gate = new Promise<void>((resolve) => { resume = resolve; });
		let saved = () => {};
		const saving = new Promise<void>((resolve) => { saved = resolve; });
		fx.hub.store.appendWebMessageOnce = async (...args) => {
			const value = await append(...args);
			saved();
			await gate;
			return value;
		};
		const requestId = `${Date.now()}-${"2".repeat(32)}`;
		browser.send({ type: "send", agentKey: KEY, text: "/model test/other", requestId });
		await saving;
		await fx.hub.reloadConfig({ ...fx.hub["options"].config, access: restrictedAccess(["test/vendor/*"]) });
		resume();
		const result = await browser.waitFor((m) => m.type === "sendResult" && m.requestId === requestId);
		assert.deepEqual(result, { type: "sendResult", agentKey: KEY, requestId, status: "saved", notForwarded: true });
		assert.equal(bridge.messages.some(prompt), false);
	} finally {
		resume();
		await fx.cleanup();
	}
});

test("logout closes tabs sharing that login and drops in-flight replies without signing out another login", { timeout: 5_000 }, async () => {
	const fx = await fixture();
	try {
		const bridge = await openBridge(fx, KEY, { modelPicker: true });
		const cookie = (await login(fx)).cookie ?? "";
		const requester = await openBrowser(fx, cookie);
		const shared = await openBrowser(fx, cookie);
		const separateCookie = (await login(fx)).cookie ?? "";
		const separate = await openBrowser(fx, separateCookie);
		requester.send({ type: "modelCatalog", agentKey: KEY, requestId: "pending" });
		const request = await bridge.waitFor(catalogRequest);
		const closed = Promise.all([once(requester.ws, "close"), once(shared.ws, "close")]);
		const result = await fetch(`${fx.base}/api/logout`, { method: "POST", headers: { cookie } });
		assert.equal(result.status, 200);
		assert.deepEqual((await closed).map(([code]) => code), [4003, 4003]);
		bridge.send({ type: "modelCatalogResult", requestId: request.requestId, ok: true, models: options, stale: false });
		assert.equal(requester.messages.some(catalogResult("pending")), false);
		separate.send({ type: "modelCatalog", agentKey: KEY, requestId: "separate" });
		const stillSignedIn = await bridge.waitFor((m): m is ReturnTypeOfRequest => catalogRequest(m) && m.requestId !== request.requestId);
		bridge.send({ type: "modelCatalogResult", requestId: stillSignedIn.requestId, ok: true, models: options, stale: false });
		assert.deepEqual(await separate.waitFor(catalogResult("separate")), { type: "modelCatalogResult", ok: true, agentKey: KEY, requestId: "separate", models: options, stale: false });

		// Simulate a stale socket whose login was revoked independently of the HTTP logout handler.
		await fx.hub.sessions.destroy(separateCookie.split("=")[1]);
		const staleClosed = once(separate.ws, "close");
		separate.send({ type: "modelFavorite", preset, on: true });
		assert.equal((await staleClosed)[0], 4003);
		assert.deepEqual(fx.hub.store.modelFavorites("arnab"), []);
	} finally {
		await fx.cleanup();
	}
});

test("favorites synchronize the same user’s tabs, stay private, and persist across a hub restart", async () => {
	let fx = await fixture();
	try {
		const ownerCookie = (await login(fx)).cookie ?? "";
		const viewer = await openBrowser(fx, ownerCookie);
		const secondTab = await openBrowser(fx, ownerCookie);
		const other = await openAs(fx, "johnny");
		viewer.send({ type: "modelFavorite", preset, on: true });
		for (const tab of [viewer, secondTab]) {
			assert.deepEqual(await tab.waitFor((m) => m.type === "modelFavorites"), { type: "modelFavorites", favorites: [preset] });
		}
		other.send({ type: "open", agentKey: KEY });
		await other.waitFor((m) => m.type === "history" && m.agentKey === KEY);
		const otherNewTab = await openAs(fx, "johnny");
		const otherHello = await otherNewTab.waitFor((m): m is Extract<HubToBrowser, { type: "hello" }> => m.type === "hello");
		assert.deepEqual(otherHello.modelFavorites, []);
		assert.equal(other.messages.some((m) => m.type === "modelFavorites"), false);

		fx = await fx.restart();
		const reopened = await openAs(fx);
		const hello = await reopened.waitFor((m): m is Extract<HubToBrowser, { type: "hello" }> => m.type === "hello");
		assert.deepEqual(hello.modelFavorites, [preset]);
		reopened.send({ type: "modelFavorite", preset, on: false });
		assert.deepEqual(await reopened.waitFor((m) => m.type === "modelFavorites"), { type: "modelFavorites", favorites: [] });
	} finally {
		await fx.cleanup();
	}
});
