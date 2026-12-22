import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { BridgeToHub, HubToBridge, HubToBrowser } from "../src/protocol.ts";
import { KEY, KEY2, fixture, login, openBridge, openBrowser } from "./helpers.ts";

const usageLine = (timestamp: string, model: string, usage: Record<string, number>) =>
	JSON.stringify({ type: "message", timestamp, message: { role: "assistant", provider: "synthetic", model, usage } });

const usageOf = (m: HubToBrowser): m is Extract<HubToBrowser, { type: "syntheticUsage" }> => m.type === "syntheticUsage";
const quotaRequestOf = (m: HubToBridge): m is Extract<HubToBridge, { type: "requestSyntheticQuotas" }> => m.type === "requestSyntheticQuotas";

test("browsers get the Synthetic plan quota and today's model totals, updated from bridges and transcripts", async () => {
	const sessions = await mkdtemp(join(tmpdir(), "pwu-synth-hub-"));
	const now = Date.now();
	try {
		const dir = join(sessions, "project");
		await mkdir(dir, { recursive: true });
		const file = join(dir, "session.jsonl");
		const timestamp = new Date(now).toISOString();
		await writeFile(file, usageLine(timestamp, "syn:large:text", { input: 1000, output: 200, cacheRead: 10_000, cacheWrite: 0 }) + "\n");

		let clock = now;
		const advance = (ms = 10_000) => void (clock += ms);
		const fx = await fixture(undefined, undefined, { syntheticSessionsDir: sessions, now: () => clock });
		try {
			const bridge = await openBridge(fx, KEY);
			const { cookie } = await login(fx);
			const browser = await openBrowser(fx, cookie as string);

			const first = await browser.waitFor((m) => usageOf(m) && m.usage?.models.length === 1, "first usage snapshot");
			assert.ok(usageOf(first));
			assert.deepEqual(first.usage?.models, [{ model: "syn:large:text", requests: 1, input: 1000, cached: 10_000, output: 200 }]);
			assert.deepEqual(first.usage?.totals, { requests: 1, input: 1000, cached: 10_000, output: 200 });
			assert.equal(first.usage?.quota, undefined);
			assert.ok(first.usage?.day);
			await bridge.waitFor((m) => quotaRequestOf(m), "quota refresh request");

			const quota = { planWeeklyLimit: { percentRemaining: 75.13, nextRegenAt: new Date(now + 3600_000).toISOString(), nextRegenPercent: 2 }, ignored: "x" };
			const withQuota = browser.next((m) => usageOf(m) && m.usage?.quota?.planWeeklyLimit?.percentRemaining === 75.13, "quota update");
			bridge.send({ type: "syntheticQuotas", quotas: quota, updatedAt: now } satisfies BridgeToHub);
			const updated = await withQuota;
			assert.ok(usageOf(updated));
			assert.equal(updated.usage?.quotaUpdatedAt, now);
			assert.equal(updated.usage?.models[0]?.requests, 1, "a quota update does not drop the daily totals");

			// An older or malformed snapshot must not replace the good one.
			advance();
			const nextRequest = bridge.next((m) => quotaRequestOf(m), "next quota refresh request");
			browser.send({ type: "refreshSyntheticUsage" });
			await nextRequest;
			bridge.send({ type: "syntheticQuotas", quotas: { planWeeklyLimit: { percentRemaining: 10 } }, updatedAt: now - 1000 } satisfies BridgeToHub);
			bridge.send({ type: "syntheticQuotas", quotas: { planWeeklyLimit: { percentRemaining: "bad" } }, updatedAt: now + 1000 } satisfies BridgeToHub);
			advance();
			const afterOld = bridge.next((m) => quotaRequestOf(m), "quota refresh after ignored snapshots");
			browser.send({ type: "refreshSyntheticUsage" });
			await afterOld;
			const latest = browser.messages.filter(usageOf).at(-1);
			assert.equal(latest?.usage?.quota?.planWeeklyLimit?.percentRemaining, 75.13);

			// New transcript lines show up on the next refresh.
			const second = usageLine(timestamp, "syn:large:text", { input: 50, output: 25, cacheRead: 500, cacheWrite: 5 });
			await appendFile(file, second + "\n" + usageLine(timestamp, "hf:zai-org/GLM-5.3-Flash", { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }) + "\n");
			advance();
			const nextUsage = browser.next((m) => usageOf(m) && m.usage?.models.length === 2, "usage after transcript append");
			browser.send({ type: "refreshSyntheticUsage" });
			const afterAppend = await nextUsage;
			assert.ok(usageOf(afterAppend));
			assert.deepEqual(afterAppend.usage?.totals, { requests: 3, input: 1065, cached: 10_500, output: 230 });
			assert.deepEqual(afterAppend.usage?.models.map((m) => m.model), ["syn:large:text", "hf:zai-org/GLM-5.3-Flash"]);

			// Once one bridge has reported, quota requests go only to it, not to every connected agent.
			const secondBridge = await openBridge(fx, KEY2);
			assert.equal(secondBridge.messages.some(quotaRequestOf), false);
			advance();
			const targeted = bridge.next((m) => quotaRequestOf(m), "targeted quota refresh");
			browser.send({ type: "refreshSyntheticUsage" });
			await targeted;
			await new Promise((resolve) => setTimeout(resolve, 50));
			assert.equal(secondBridge.messages.some(quotaRequestOf), false);
		} finally {
			await fx.cleanup();
		}
	} finally {
		await rm(sessions, { recursive: true, force: true });
	}
});
