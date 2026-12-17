import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import { hashPassword } from "../src/auth.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import type { HubToBridge, HubToBrowser } from "../src/protocol.ts";
import { KEY, KEY2, fixture, login, openBridge, openBrowser } from "./helpers.ts";

const update = (m: HubToBrowser): m is Extract<HubToBrowser, { type: "reloadAgents" }> => m.type === "reloadAgents";
const offer = (m: HubToBridge): m is Extract<HubToBridge, { type: "reloadAgent" }> => m.type === "reloadAgent";

function entry(sessionId: string, teams: string[] = []) {
	return { sessionId, registryId: `${sessionId}-registry`, name: "Fixture", cwd: "/work/fixture", teams, status: "active" as const };
}

test("reload preview is operator-only, connection-bound, and excludes view-only, offline, legacy and unregistered sessions", async (t) => {
	const ready = KEY;
	const busy = KEY2;
	const viewOnly = "fixture-view-session";
	const legacy = "fixture-legacy-session";
	const offline = "fixture-offline-session";
	const config = {
		...DEFAULT_CONFIG,
		server: { ...DEFAULT_CONFIG.server, port: 0 },
		users: {
			arnab: { displayName: "Operator", passwordHash: await hashPassword("arnab-password") },
			johnny: { displayName: "Chat user", passwordHash: await hashPassword("johnny-password") },
		},
		access: parseAccess({ users: { arnab: { teams: { restricted: "view" } } } }, ["arnab", "johnny"]),
		reloadOperators: ["arnab"],
	};
	const fx = await fixture(undefined, { agents: [entry(ready), entry(busy), entry(viewOnly, ["restricted"]), entry(legacy), entry(offline)] }, { config });
	t.after(fx.cleanup);
	const first = await openBridge(fx, ready, { reloadReady: true });
	const second = await openBridge(fx, busy, { reloadReady: false, busy: true });
	await openBridge(fx, viewOnly, { reloadReady: true });
	await openBridge(fx, legacy);
	await openBridge(fx, "fixture-other-session", { reloadReady: true }, { ephemeral: true });
	const operatorCookie = (await login(fx)).cookie!;
	const browser = await openBrowser(fx, operatorCookie);
	const unrelated = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
	const otherTab = await openBrowser(fx, operatorCookie);
	assert.equal((await browser.waitFor(update)).enabled, true);
	assert.equal((await unrelated.waitFor(update)).enabled, false);

	unrelated.send({ type: "reloadAgents", action: "preview" });
	const denied = await unrelated.next(update) as Extract<HubToBrowser, { type: "reloadAgents" }>;
	assert.equal(denied.enabled, false);
	assert.equal(denied.preview, undefined);
	browser.send({ type: "reloadAgents", action: "preview" });
	const preview = (await browser.waitFor((m): m is Extract<HubToBrowser, { type: "reloadAgents" }> => update(m) && !!m.preview)).preview!;
	assert.equal(preview.total, 2);
	assert.equal(preview.busy, 1);
	otherTab.send({ type: "reloadAgents", action: "confirm", id: preview.id });
	await otherTab.waitFor((m) => update(m) && !!m.error);
	assert.equal(first.messages.some(offer), false, "preview and foreign tab confirmation cannot send the offer");

	browser.send({ type: "reloadAgents", action: "confirm", id: preview.id });
	const request = await first.waitFor(offer);
	assert.equal(second.messages.some(offer), false);
	first.send({ type: "reloadAgentResult", requestId: request.requestId, status: "reloaded" }); // Cannot ack without runtime reconnect.
	const snapshot = await browser.waitFor((m): m is Extract<HubToBrowser, { type: "reloadAgents" }> => update(m) && m.batch?.reloading === 1);
	assert.equal(snapshot.batch?.waiting, 1);
	assert.deepEqual(snapshot.waitingAgents, [{ label: "Fixture", reason: "idle-check" }]); // An older bridge has no specific blocker.
	second.send({ type: "status", status: { reloadReady: false, busy: true, reloadBlocker: "compaction" } });
	await browser.waitFor((m) => update(m) && m.waitingAgents?.[0]?.reason === "compaction" && m.batch?.waiting === 1);
	const after = await openBridge(fx, ready, { reloadReady: true });
	after.send({ type: "reloadAgentResult", requestId: request.requestId, status: "reloaded" });
	await browser.waitFor((m) => update(m) && m.batch?.reloaded === 1);
	assert.equal(second.messages.some(offer), false, "busy bridge still has no offer");
	second.send({ type: "status", status: { reloadReady: true, busy: false } });
	const next = await second.waitFor(offer);
	const returned = await openBridge(fx, busy, { reloadReady: true });
	returned.send({ type: "reloadAgentResult", requestId: next.requestId, status: "reloaded" });
	await browser.waitFor((m) => update(m) && m.batch?.reloaded === 2 && !!m.batch.finished);
	const reconnect = await openBrowser(fx, operatorCookie);
	assert.equal((await reconnect.waitFor(update)).batch?.reloaded, 2);
});

test("the last agent is rechecked when its cached idle verdict is false but no activity is reported", async (t) => {
	const config = {
		...DEFAULT_CONFIG, server: { ...DEFAULT_CONFIG.server, port: 0 },
		users: { arnab: { displayName: "Operator", passwordHash: await hashPassword("arnab-password") } },
		reloadOperators: ["arnab"],
	};
	const fx = await fixture(undefined, { agents: [entry(KEY), entry(KEY2)] }, { config });
	t.after(fx.cleanup);
	const first = await openBridge(fx, KEY, { reloadReady: true });
	const last = await openBridge(fx, KEY2, { reloadReady: false, busy: false, reloadBlocker: "idle-check" });
	const browser = await openBrowser(fx, (await login(fx)).cookie!);
	browser.send({ type: "reloadAgents", action: "preview" });
	const preview = (await browser.waitFor((m): m is Extract<HubToBrowser, { type: "reloadAgents" }> => update(m) && !!m.preview)).preview!;
	assert.equal(preview.busy, 1, "preview still reflects the uncertain readiness");
	browser.send({ type: "reloadAgents", action: "confirm", id: preview.id });
	const request = await first.waitFor(offer);
	assert.equal(last.messages.some(offer), false, "a recheck cannot bypass the in-flight limit");
	const returned = await openBridge(fx, KEY, { reloadReady: true });
	returned.send({ type: "reloadAgentResult", requestId: request.requestId, status: "reloaded" });
	const recheck = await last.waitFor(offer, "last target gets a local idle check without a new status event");
	const final = await openBridge(fx, KEY2, { reloadReady: true });
	final.send({ type: "reloadAgentResult", requestId: recheck.requestId, status: "reloaded" });
	await browser.waitFor((m) => update(m) && m.batch?.finished === true && m.batch.reloaded === 2);
});

test("removing an operator grant skips their waiting work instead of releasing it later", async (t) => {
	const config = {
		...DEFAULT_CONFIG, server: { ...DEFAULT_CONFIG.server, port: 0 },
		users: { arnab: { displayName: "Operator", passwordHash: await hashPassword("arnab-password") } },
		reloadOperators: ["arnab"],
	};
	const fx = await fixture(undefined, { agents: [entry(KEY)] }, { config });
	t.after(fx.cleanup);
	const bridge = await openBridge(fx, KEY, { reloadReady: false, busy: true });
	const browser = await openBrowser(fx, (await login(fx)).cookie!);
	browser.send({ type: "reloadAgents", action: "preview" });
	const preview = (await browser.waitFor((m): m is Extract<HubToBrowser, { type: "reloadAgents" }> => update(m) && !!m.preview)).preview!;
	browser.send({ type: "reloadAgents", action: "confirm", id: preview.id });
	await browser.waitFor((m) => update(m) && m.batch?.waiting === 1 && m.waitingAgents?.length === 1);
	await fx.hub.reloadConfig({ ...config, reloadOperators: [] });
	await browser.waitFor((m) => update(m) && !m.enabled);
	bridge.send({ type: "status", status: { reloadReady: true, busy: false } });
	await fx.hub.reloadConfig(config);
	await browser.waitFor((m) => update(m) && m.batch?.skipped === 1);
	await delay(150);
	assert.equal(bridge.messages.some(offer), false);
});

test("a newly hidden agent is dropped from waiting details even while the operator grant remains", async (t) => {
	const config = {
		...DEFAULT_CONFIG, server: { ...DEFAULT_CONFIG.server, port: 0 },
		users: { arnab: { displayName: "Operator", passwordHash: await hashPassword("arnab-password") } },
		reloadOperators: ["arnab"],
	};
	const fx = await fixture(undefined, { agents: [entry(KEY)] }, { config });
	t.after(fx.cleanup);
	await openBridge(fx, KEY, { reloadReady: false, waitingForInput: true });
	const browser = await openBrowser(fx, (await login(fx)).cookie!);
	browser.send({ type: "reloadAgents", action: "preview" });
	const preview = (await browser.waitFor((m): m is Extract<HubToBrowser, { type: "reloadAgents" }> => update(m) && !!m.preview)).preview!;
	browser.send({ type: "reloadAgents", action: "confirm", id: preview.id });
	await browser.waitFor((m) => update(m) && m.waitingAgents?.[0]?.reason === "prompt");
	await fx.hub.reloadConfig({ ...config, access: parseAccess({ users: { arnab: { agents: "none" } } }, ["arnab"]) });
	const state = await browser.waitFor((m): m is Extract<HubToBrowser, { type: "reloadAgents" }> => update(m) && m.enabled && m.batch?.skipped === 1);
	assert.equal(state.waitingAgents, undefined);
});
