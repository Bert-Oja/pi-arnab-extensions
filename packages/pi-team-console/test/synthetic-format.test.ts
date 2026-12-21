import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { dayText, modelLabel, quotaLevel, quotaView, timeUntil, tokenText } from "../web/synthetic-format.js";

test("token counts print compactly for narrow columns", () => {
	assert.equal(tokenText(0), "0");
	assert.equal(tokenText(950), "950");
	assert.equal(tokenText(999), "999");
	assert.equal(tokenText(1000), "1k");
	assert.equal(tokenText(1240), "1.2k");
	assert.equal(tokenText(45_300), "45.3k");
	assert.equal(tokenText(884_336), "884k");
	assert.equal(tokenText(5_523_691), "5.5M");
	assert.equal(tokenText(106_195_072), "106M");
	assert.equal(tokenText(170_885_696), "171M");
	assert.equal(tokenText(2_500_000_000), "2.5B");
	assert.equal(tokenText(-4), "0");
	assert.equal(tokenText("nope"), "0");
});

test("model labels drop the hf: prefix but keep aliases and unknown names", () => {
	assert.equal(modelLabel("syn:large:text"), "syn:large:text");
	assert.equal(modelLabel("hf:zai-org/GLM-5.3-Flash"), "zai-org/GLM-5.3-Flash");
	assert.equal(modelLabel("hf:thinkingmachines/Inkling-2-Mini"), "thinkingmachines/Inkling-2-Mini");
	assert.equal(modelLabel("hf:Amazon-FMR/Ergo"), "Amazon-FMR/Ergo");
	assert.equal(modelLabel(""), "");
});

test("plan quota views prefer weekly plan credit and include the next regeneration", () => {
	const now = Date.parse("2026-12-21T21:30:00Z");
	const view = quotaView({ planWeeklyLimit: { percentRemaining: 75.13, nextRegenAt: "2026-12-22T00:11:58Z", nextRegenPercent: 2 } }, now);
	assert.deepEqual(view, {
		label: "Weekly plan",
		usedPercent: 24.87,
		remainingText: "75.1% left",
		resetsAt: "2026-12-22T00:11:58Z",
		regenText: "next +2% in 2h 42m",
		level: "ok",
	});
	assert.equal(quotaView({ planWeeklyLimit: { percentRemaining: 10, nextRegenAt: "2026-12-21T21:00:00Z", nextRegenPercent: 2 } }, now)?.level, "warn");
	assert.equal(quotaView({ planWeeklyLimit: { percentRemaining: 3 } }, now)?.level, "crit");
	assert.equal(quotaView({ planWeeklyLimit: { percentRemaining: 95, nextRegenAt: "2026-12-21T21:00:00Z" } }, now)?.regenText, "regenerates due");
});

test("quota views fall back through weekly credits, rolling window and legacy requests", () => {
	const now = Date.parse("2026-12-21T21:30:00Z");
	assert.deepEqual(quotaView({ weeklyTokenLimit: { percentRemaining: 50, nextRegenAt: "2026-12-22T09:30:00Z", maxCredits: "$24", remainingCredits: "$12", nextRegenCredits: "$0.48" } }, now), {
		label: "Weekly credits",
		usedPercent: 50,
		remainingText: "$12 of $24 left",
		resetsAt: "2026-12-22T09:30:00Z",
		regenText: "next +$0.48 in 12h",
		level: "ok",
	});
	assert.deepEqual(quotaView({ rollingFiveHourLimit: { remaining: 75, max: 100, nextTickAt: "2026-12-21T21:45:00Z" } }, now), {
		label: "5-hour window",
		usedPercent: 25,
		remainingText: "75 of 100 requests left",
		resetsAt: "2026-12-21T21:45:00Z",
		regenText: "next tick in 15m",
		level: "ok",
	});
	assert.equal(quotaView({ rollingFiveHourLimit: { remaining: 0, max: 100, limited: true } }, now)?.level, "crit");
	assert.deepEqual(quotaView({ subscription: { limit: 500, requests: 125, renewsAt: "2026-12-22T02:32:49Z" } }, now), {
		label: "Requests",
		usedPercent: 25,
		remainingText: "375 of 500 left",
		resetsAt: "2026-12-22T02:32:49Z",
		regenText: "resets in 5h 3m",
		level: "ok",
	});
	assert.equal(quotaView(undefined, now), undefined);
	assert.equal(quotaView({ nope: true }, now), undefined);
});

test("relative times stay precise for regeneration countdowns", () => {
	const now = Date.parse("2026-12-21T21:30:00Z");
	assert.equal(timeUntil("2026-12-21T21:30:30Z", now), "soon");
	assert.equal(timeUntil("2026-12-21T21:45:00Z", now), "in 15m");
	assert.equal(timeUntil("2026-12-22T00:11:58Z", now), "in 2h 42m");
	assert.equal(timeUntil("2026-12-22T09:30:00Z", now), "in 12h");
	assert.equal(timeUntil("2026-12-24T12:00:00Z", now), "in 2d 15h");
	assert.equal(timeUntil("2026-12-21T21:00:00Z", now), "");
	assert.equal(timeUntil("junk", now), "");
});

test("day labels and levels", () => {
	assert.equal(dayText("2026-12-21"), "Dec 21");
	assert.equal(dayText("2026-01-05"), "Jan 5");
	assert.equal(dayText("bad"), "bad");
	assert.equal(quotaLevel(0), "ok");
	assert.equal(quotaLevel(80), "warn");
	assert.equal(quotaLevel(95), "crit");
});
