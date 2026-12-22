// Pure helpers for the Synthetic usage widget (no DOM, so they are unit tested).

const clamp = (value) => Math.min(100, Math.max(0, value));
const round2 = (value) => Math.round(value * 100) / 100;
const pct = (value) => {
	const rounded = Math.round(value * 10) / 10;
	return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

/** Compact token counts for narrow columns: 950, 45.3k, 5.5M, 171M. */
export function tokenText(value) {
	const n = Number(value);
	if (!Number.isFinite(n) || n <= 0) return "0";
	const scaled = (v, unit) => `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")}${unit}`;
	if (n < 1000) return String(Math.round(n));
	if (n < 1e6) return scaled(n / 1e3, "k");
	if (n < 1e9) return scaled(n / 1e6, "M");
	return scaled(n / 1e9, "B");
}

/** Model name without the `hf:` transport prefix; the full id stays in the row's tooltip. */
export function modelLabel(model) {
	const text = String(model ?? "");
	return text.startsWith("hf:") ? text.slice(3) : text;
}

export function quotaLevel(usedPercent) {
	return usedPercent >= 95 ? "crit" : usedPercent >= 80 ? "warn" : "ok";
}

/** "2026-12-21" -> "Dec 21". */
export function dayText(day) {
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day ?? ""));
	if (!match) return String(day ?? "");
	return `${months[Number(match[2]) - 1] ?? match[2]} ${Number(match[3])}`;
}

/** "in 2h 42m", "in 15m", "in 3d 4h" or "" when missing or already past. */
export function timeUntil(iso, now = Date.now()) {
	const s = (Date.parse(iso) - now) / 1000;
	if (!Number.isFinite(s) || s <= 0) return "";
	if (s < 90) return "soon";
	if (s < 3600) return `in ${Math.round(s / 60)}m`;
	if (s < 86400) {
		const hours = Math.floor(s / 3600);
		const minutes = Math.round((s % 3600) / 60);
		return minutes > 0 ? `in ${hours}h ${minutes}m` : `in ${hours}h`;
	}
	const days = Math.floor(s / 86400);
	const hours = Math.round((s % 86400) / 3600);
	return hours > 0 ? `in ${days}d ${hours}h` : `in ${days}d`;
}

function regenLine(resetsAt, now, prefix) {
	if (!resetsAt) return "";
	const when = timeUntil(resetsAt, now);
	return when ? `${prefix} ${when}` : `${prefix} due`;
}

/**
 * The one plan bar the widget draws, from Synthetic's quota windows. Weekly plan credit wins, then weekly token
 * credits, then the rolling window, then the legacy request window. Returns undefined when none is usable.
 */
export function quotaView(quotas, now = Date.now()) {
	if (!quotas || typeof quotas !== "object") return undefined;
	const plan = quotas.planWeeklyLimit;
	if (plan && typeof plan.percentRemaining === "number" && Number.isFinite(plan.percentRemaining)) {
		const remaining = clamp(plan.percentRemaining);
		const used = round2(clamp(100 - remaining));
		const plus = typeof plan.nextRegenPercent === "number" && Number.isFinite(plan.nextRegenPercent) ? `+${pct(plan.nextRegenPercent)}%` : "";
		return {
			label: "Weekly plan",
			usedPercent: used,
			remainingText: `${pct(remaining)}% left`,
			...(plan.nextRegenAt ? { resetsAt: plan.nextRegenAt } : {}),
			regenText: regenLine(plan.nextRegenAt, now, plus ? `next ${plus}` : "regenerates"),
			level: quotaLevel(used),
		};
	}
	const weekly = quotas.weeklyTokenLimit;
	if (weekly && typeof weekly.percentRemaining === "number" && Number.isFinite(weekly.percentRemaining)) {
		const remaining = clamp(weekly.percentRemaining);
		const used = round2(clamp(100 - remaining));
		const credits = weekly.remainingCredits && weekly.maxCredits ? `${weekly.remainingCredits} of ${weekly.maxCredits} left` : `${pct(remaining)}% left`;
		const plus = weekly.nextRegenCredits ? `+${weekly.nextRegenCredits}` : "";
		return {
			label: "Weekly credits",
			usedPercent: used,
			remainingText: credits,
			...(weekly.nextRegenAt ? { resetsAt: weekly.nextRegenAt } : {}),
			regenText: regenLine(weekly.nextRegenAt, now, plus ? `next ${plus}` : "regenerates"),
			level: quotaLevel(used),
		};
	}
	const rolling = quotas.rollingFiveHourLimit;
	if (rolling && typeof rolling.remaining === "number" && typeof rolling.max === "number" && rolling.max > 0) {
		const used = round2(clamp(100 * ((rolling.max - rolling.remaining) / rolling.max)));
		return {
			label: "5-hour window",
			usedPercent: used,
			remainingText: `${pct(rolling.remaining)} of ${pct(rolling.max)} requests left`,
			...(rolling.nextTickAt ? { resetsAt: rolling.nextTickAt } : {}),
			regenText: regenLine(rolling.nextTickAt, now, rolling.limited ? "limited · next tick" : "next tick"),
			level: rolling.limited ? "crit" : quotaLevel(used),
		};
	}
	const subscription = quotas.subscription;
	if (subscription && typeof subscription.requests === "number" && typeof subscription.limit === "number" && subscription.limit > 0) {
		const used = round2(clamp(100 * (subscription.requests / subscription.limit)));
		return {
			label: "Requests",
			usedPercent: used,
			remainingText: `${pct(Math.max(0, subscription.limit - subscription.requests))} of ${pct(subscription.limit)} left`,
			...(subscription.renewsAt ? { resetsAt: subscription.renewsAt } : {}),
			regenText: regenLine(subscription.renewsAt, now, "resets"),
			level: quotaLevel(used),
		};
	}
	return undefined;
}
