import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SyntheticUsageCollector, cleanSyntheticQuotas, localDay, sessionsRoot } from "../src/hub/synthetic-usage.ts";

const at = (year: number, month: number, day: number, hour: number) => new Date(year, month - 1, day, hour, 0, 0);
const usageLine = (timestamp: string, model: string, usage: Record<string, number>, extra: Record<string, unknown> = {}) =>
	JSON.stringify({ type: "message", timestamp, message: { role: "assistant", provider: "synthetic", model, usage, ...extra } });

test("quota cleaning keeps known windows, clips percentages and rejects unusable payloads", () => {
	const cleaned = cleanSyntheticQuotas({
		planWeeklyLimit: { nextRegenAt: "2026-12-22T00:11:58Z", percentRemaining: 75.13, nextRegenPercent: 2, extraneous: "x".repeat(500) },
		weeklyTokenLimit: { nextRegenAt: "bad", percentRemaining: 120, maxCredits: "  $24 ", remainingCredits: "$12", nextRegenCredits: "$0.48" },
		rollingFiveHourLimit: { nextTickAt: "2026-12-21T22:00:00Z", remaining: -5, max: 0 },
		subscription: { limit: 500, requests: 3, renewsAt: "2026-12-22T02:32:49Z", extra: true },
		search: { hourly: { limit: 1 } },
	});
	assert.deepEqual(cleaned, {
		planWeeklyLimit: { percentRemaining: 75.13, nextRegenAt: "2026-12-22T00:11:58.000Z", nextRegenPercent: 2 },
		weeklyTokenLimit: { percentRemaining: 100, maxCredits: "$24", remainingCredits: "$12", nextRegenCredits: "$0.48" },
		subscription: { limit: 500, requests: 3, renewsAt: "2026-12-22T02:32:49.000Z" },
	});
	assert.equal(cleanSyntheticQuotas({ weeklyTokenLimit: { percentRemaining: "50" } }), undefined);
	assert.equal(cleanSyntheticQuotas({ rollingFiveHourLimit: { remaining: 1, max: 0 } }), undefined);
	assert.equal(cleanSyntheticQuotas(null), undefined);
	assert.equal(cleanSyntheticQuotas([]), undefined);
	assert.deepEqual(cleanSyntheticQuotas({ rollingFiveHourLimit: { remaining: 1, max: 2, limited: true } }), {
		rollingFiveHourLimit: { remaining: 1, max: 2, limited: true },
	});
});

test("sessions root follows PI_CODING_AGENT_DIR and falls back to ~/.pi/agent", () => {
	assert.equal(sessionsRoot({ PI_CODING_AGENT_DIR: "/srv/agent" }), "/srv/agent/sessions");
	assert.equal(sessionsRoot({}), join(homedir(), ".pi", "agent", "sessions"));
});

test("the collector sums today's Synthetic messages per model and reads appended lines incrementally", async () => {
	const root = await mkdtemp(join(tmpdir(), "pwu-synth-"));
	try {
		const dir = join(root, "project");
		await mkdir(dir, { recursive: true });
		const file = join(dir, "session.jsonl");
		const today = at(2026, 12, 21, 12).getTime();
		const morning = at(2026, 12, 21, 9).toISOString();
		const yesterday = at(2026, 12, 20, 23).toISOString();
		const first = [
			usageLine(morning, "syn:large:text", { input: 100, output: 20, cacheRead: 1000, cacheWrite: 5 }),
			usageLine(morning, "hf:zai-org/GLM-5.3-Flash", { input: 50, output: 10, cacheRead: 0 }),
			usageLine(morning, "syn:large:text", { input: 999, output: 999, cacheRead: 999 }, { provider: "other" }),
			usageLine(yesterday, "syn:large:text", { input: 500, output: 500, cacheRead: 500 }),
			JSON.stringify({ type: "message", timestamp: morning, message: { role: "user", content: "hi" } }),
			"not json",
		].join("\n");
		await writeFile(file, first + "\n");
		const collector = new SyntheticUsageCollector({ sessionsDir: root, now: () => today });
		const snap = await collector.snapshot();
		assert.equal(snap.day, "2026-12-21");
		assert.deepEqual(snap.models, [
			{ model: "syn:large:text", requests: 1, input: 105, cached: 1000, output: 20 },
			{ model: "hf:zai-org/GLM-5.3-Flash", requests: 1, input: 50, cached: 0, output: 10 },
		]);
		assert.deepEqual(snap.totals, { requests: 2, input: 155, cached: 1000, output: 30 });

		const second = usageLine(morning, "syn:large:text", { input: 10, output: 5, cacheRead: 200 });
		const trailing = usageLine(morning, "syn:large:text", { input: 7, output: 3, cacheRead: 0 });
		const split = Math.floor(trailing.length / 2);
		await appendFile(file, second + "\n" + trailing.slice(0, split));
		const partial = await collector.snapshot();
		assert.equal(partial.models[0]?.requests, 2, "a trailing partial line is not counted yet");
		assert.equal(partial.models[0]?.input, 115);
		await appendFile(file, trailing.slice(split) + "\n");
		const complete = await collector.snapshot();
		assert.equal(complete.models[0]?.requests, 3);
		assert.equal(complete.models[0]?.input, 122);
		assert.equal(complete.models[0]?.cached, 1200);

		// A file rewritten shorter starts over rather than keeping the old counts.
		await writeFile(file, usageLine(morning, "syn:small:text", { input: 1, output: 2, cacheRead: 3 }) + "\n");
		const rewritten = await collector.snapshot();
		assert.deepEqual(rewritten.models, [{ model: "syn:small:text", requests: 1, input: 1, cached: 3, output: 2 }]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a new local day drops yesterday's totals and a missing sessions directory is empty, not an error", async () => {
	const root = await mkdtemp(join(tmpdir(), "pwu-synth-day-"));
	try {
		const dir = join(root, "p");
		await mkdir(dir, { recursive: true });
		const file = join(dir, "s.jsonl");
		const dayOne = at(2026, 12, 21, 23).getTime();
		const dayTwo = at(2026, 12, 22, 8).getTime();
		await writeFile(file, usageLine(at(2026, 12, 21, 20).toISOString(), "syn:large:text", { input: 100, output: 10 }) + "\n");
		await utimes(file, dayOne / 1000, dayOne / 1000);
		let now = dayOne;
		const collector = new SyntheticUsageCollector({ sessionsDir: root, now: () => now });
		const first = await collector.snapshot();
		assert.equal(first.day, localDay(dayOne).day);
		assert.equal(first.totals.input, 100);
		// Move the clock: the previous day's totals no longer count.
		now = dayTwo;
		const after = await collector.snapshot();
		assert.equal(after.day, localDay(dayTwo).day);
		assert.deepEqual(after.models, []);
		assert.deepEqual(after.totals, { requests: 0, input: 0, cached: 0, output: 0 });
		const missing = new SyntheticUsageCollector({ sessionsDir: join(root, "nope"), now: () => dayTwo });
		assert.deepEqual((await missing.snapshot()).models, []);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
