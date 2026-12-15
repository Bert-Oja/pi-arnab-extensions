import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, rmdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { consolePaths } from "../src/config.ts";
import { WEB_SEND_TTL_MS } from "../src/hub/store.ts";
import type { BrowserToHub, HubToBrowser } from "../src/protocol.ts";
import { KEY, KEY2, fixture, login, openBridge, openBrowser, type Client } from "./helpers.ts";

const request = (at = Date.now()) => `${at}-${randomBytes(16).toString("hex")}`;
const status = async (browser: Client<HubToBrowser>, requestId: string) => {
	const waiting = browser.next((m) => m.type === "sendResult" && m.requestId === requestId, "send status");
	browser.send({ type: "sendStatus", agentKey: KEY, requestId });
	const result = await waiting;
	assert.equal(result.type, "sendResult");
	return result;
};

test("an accepted prompt is saved and forwarded only once across tabs and reconnect", async () => {
	const fx = await fixture();
	try {
		const bridge = await openBridge(fx);
		const { cookie = "" } = await login(fx);
		const first = await openBrowser(fx, cookie);
		const second = await openBrowser(fx, cookie);
		const requestId = request();
		const message = { type: "send", agentKey: KEY, text: "Retry test", requestId } satisfies BrowserToHub;
		assert.equal((await status(first, requestId)).status, "missing");
		const a = first.next((m) => m.type === "sendResult" && m.status === "saved");
		const b = second.next((m) => m.type === "sendResult" && m.status === "saved");
		first.send(message);
		second.send(message);
		await Promise.all([a, b]);
		const prompt = await bridge.waitFor((m) => m.type === "prompt");
		assert.equal(prompt.type, "prompt");
		assert.equal(prompt.text, message.text);
		first.close();
		const reconnected = await openBrowser(fx, cookie);
		assert.equal((await status(reconnected, requestId)).status, "saved");
		assert.equal((await fx.hub.store.tail(KEY)).messages.length, 1);
		assert.equal(bridge.messages.filter((m) => m.type === "prompt").length, 1);

		// Another authenticated author, or another agent, cannot replay this sender's receipt.
		const other = await login(fx, "johnny");
		const otherTab = await openBrowser(fx, other.cookie ?? "");
		assert.equal((await status(otherTab, requestId)).status, "missing");
		const otherAgent = second.next((m) => m.type === "sendResult" && m.agentKey === KEY2);
		second.send({ type: "sendStatus", agentKey: KEY2, requestId });
		assert.deepEqual(await otherAgent, { type: "sendResult", agentKey: KEY2, requestId, status: "missing" });
	} finally {
		await fx.cleanup();
	}
});

test("a body-free receipt survives history trimming and restart; expired sends cannot replay", async () => {
	let fx = await fixture();
	try {
		await openBridge(fx);
		const { cookie = "" } = await login(fx);
		const browser = await openBrowser(fx, cookie);
		const requestId = request();
		const send = { type: "send", agentKey: KEY, text: "Saved before restart", requestId } satisfies BrowserToHub;
		browser.send(send);
		await browser.waitFor((m) => m.type === "sendResult" && m.status === "saved");
		fx.hub.store.setMaxMessages(2);
		for (let i = 0; i < 5; i++) await fx.hub.store.appendMessage(KEY, { role: "assistant", text: `Result ${i}` });
		assert.ok(!(await fx.hub.store.tail(KEY)).messages.some((m) => m.text === send.text));
		fx = await fx.restart();
		const reconnected = await openBrowser(fx, cookie);
		assert.equal((await status(reconnected, requestId)).status, "saved", "lookup works even while Pi is offline");
		const bridge = await openBridge(fx);
		const replay = reconnected.next((m) => m.type === "sendResult" && m.status === "saved");
		reconnected.send(send);
		await replay;
		const expired = request(Date.now() - WEB_SEND_TTL_MS - 1000);
		const waiting = reconnected.next((m) => m.type === "sendResult" && m.requestId === expired);
		reconnected.send({ ...send, requestId: expired });
		const outcome = await waiting;
		assert.equal(outcome.type, "sendResult");
		assert.equal(outcome.status, "unknown");
		assert.match(outcome.error ?? "", /expired/);
		assert.equal(bridge.messages.filter((m) => m.type === "prompt").length, 0);
		assert.ok(!(await fx.hub.store.tail(KEY)).messages.some((m) => m.text === send.text));
	} finally {
		await fx.cleanup();
	}
});

test("status waits for a previous socket's admitted send instead of reporting it missing", { timeout: 8000 }, async () => {
	const fx = await fixture();
	let release: () => void = () => {};
	try {
		const bridge = await openBridge(fx);
		const { cookie = "" } = await login(fx);
		const browser = await openBrowser(fx, cookie);
		const append = fx.hub.store.appendWebMessageOnce.bind(fx.hub.store);
		const gate = new Promise<void>((resolve) => { release = resolve; });
		let writing: () => void = () => {};
		const started = new Promise<void>((resolve) => { writing = resolve; });
		fx.hub.store.appendWebMessageOnce = async (...args) => {
			writing();
			await gate;
			return append(...args);
		};
		const requestId = request();
		browser.send({ type: "send", agentKey: KEY, requestId, text: "Still saving" });
		await started;
		browser.close();
		const other = await openBrowser(fx, cookie);
		const checking = status(other, requestId);
		other.send({ type: "open", agentKey: KEY });
		await other.waitFor((m) => m.type === "history");
		release();
		assert.equal((await checking).status, "saved");
		await bridge.waitFor((m) => m.type === "prompt");
	} finally {
		release();
		await fx.cleanup();
	}
});

test("compaction prevents retrying a forgotten receipt even after a hub clock rollback", async (t) => {
	let fx = await fixture();
	try {
		await openBridge(fx);
		const { cookie = "" } = await login(fx);
		const browser = await openBrowser(fx, cookie);
		const requestId = request();
		const message = { type: "send", agentKey: KEY, requestId, text: "Already accepted" };
		browser.send(message);
		await browser.waitFor((m) => m.type === "sendResult" && m.status === "saved");
		fx.hub.store.setMaxMessages(2);
		for (let i = 0; i < 5; i++) await fx.hub.store.appendMessage(KEY, { role: "assistant", text: `Before expiry ${i}` });
		assert.equal((await status(browser, requestId)).status, "saved");
		const later = Date.now() + WEB_SEND_TTL_MS + 1000;
		const clock = t.mock.method(Date, "now", () => later);
		try {
			for (let i = 0; i < 5; i++) await fx.hub.store.appendMessage(KEY, { role: "assistant", text: `After expiry ${i}` });
		} finally {
			clock.mock.restore();
		}
		fx = await fx.restart();
		const bridge = await openBridge(fx);
		const reconnected = await openBrowser(fx, cookie);
		assert.equal((await status(reconnected, requestId)).status, "unknown");
		const retry = reconnected.next((m) => m.type === "sendResult" && m.requestId === requestId);
		reconnected.send(message);
		const result = await retry;
		assert.equal(result.type, "sendResult");
		assert.equal(result.status, "unknown");
		assert.equal(bridge.messages.filter((m) => m.type === "prompt").length, 0);
	} finally {
		await fx.cleanup();
	}
});

test("a browser disconnect after the write does not revoke the send, but loss of Pi does not replay it", { timeout: 8000 }, async () => {
	const fx = await fixture();
	try {
		const bridge = await openBridge(fx);
		const { cookie = "" } = await login(fx);
		const browser = await openBrowser(fx, cookie);
		const append = fx.hub.store.appendWebMessageOnce.bind(fx.hub.store);
		let release: () => void = () => {};
		let saved: () => void = () => {};
		fx.hub.store.appendWebMessageOnce = async (...args) => {
			const result = await append(...args);
			if (result && typeof result === "object") {
				const gate = new Promise<void>((resolve) => { release = resolve; });
				saved();
				await gate;
			}
			return result;
		};
		try {
			const firstSaved = new Promise<void>((resolve) => { saved = resolve; });
			const first = { type: "send", agentKey: KEY, requestId: request(), text: "Browser connection lost" };
			browser.send(first);
			await firstSaved;
			const browserClosed = once(browser.ws, "close");
			browser.close();
			await browserClosed;
			release();
			const prompt = await bridge.waitFor((m) => m.type === "prompt");
			assert.equal(prompt.type, "prompt");
			assert.equal(prompt.text, first.text);

			const reconnected = await openBrowser(fx, cookie);
			assert.equal((await status(reconnected, first.requestId)).status, "saved");
			const secondSaved = new Promise<void>((resolve) => { saved = resolve; });
			const second = { ...first, requestId: request(), text: "Pi connection lost" };
			reconnected.send(second);
			await secondSaved;
			const bridgeClosed = once(bridge.ws, "close");
			bridge.close();
			await bridgeClosed;
			const result = reconnected.next((m) => m.type === "sendResult" && m.requestId === second.requestId);
			release();
			assert.deepEqual(await result, { type: "sendResult", agentKey: KEY, requestId: second.requestId, status: "saved", notForwarded: true });
			const nextBridge = await openBridge(fx);
			const duplicate = reconnected.next((m) => m.type === "sendResult" && m.requestId === second.requestId);
			reconnected.send(second);
			assert.equal((await duplicate).type, "sendResult");
			assert.equal(nextBridge.messages.filter((m) => m.type === "prompt").length, 0);
			assert.equal((await fx.hub.store.tail(KEY)).messages.length, 2);
		} finally {
			release();
		}
	} finally {
		await fx.cleanup();
	}
});

test("an unsuccessful history write does not acknowledge a send or forward it", async () => {
	const fx = await fixture();
	try {
		const bridge = await openBridge(fx);
		const { cookie = "" } = await login(fx);
		const browser = await openBrowser(fx, cookie);
		const requestId = request();
		const message = { type: "send", agentKey: KEY, requestId, text: "Retry after write failure" };
		const path = join(consolePaths(fx.dir).history, `${KEY}.jsonl`);
		assert.equal((await status(browser, requestId)).status, "missing"); // prime the cache so the failure is on append
		await mkdir(path);
		browser.send(message);
		const result = await browser.waitFor((m) => m.type === "sendResult" && m.status === "unknown");
		assert.equal(result.type, "sendResult");
		assert.equal(result.requestId, requestId);
		assert.equal(bridge.messages.filter((m) => m.type === "prompt").length, 0);
		await rmdir(path);
		assert.equal((await status(browser, requestId)).status, "missing");
		browser.send(message);
		await browser.waitFor((m) => m.type === "sendResult" && m.status === "saved");
		await bridge.waitFor((m) => m.type === "prompt");
		assert.equal((await fx.hub.store.tail(KEY)).messages.length, 1);
	} finally {
		await fx.cleanup();
	}
});
