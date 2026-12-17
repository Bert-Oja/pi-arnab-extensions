import { randomUUID } from "node:crypto";

import { isReloadBlocker, type ReloadAgent, type ReloadAgentReply, type ReloadBatchStatus, type ReloadWaitReason } from "../protocol.ts";

export const RELOAD_PREVIEW_MS = 60_000;
export const RELOAD_MAX_AGENTS = 128;
const BATCH_MS = 15 * 60_000;
const OFFER_MS = 5_000;
const ACK_MS = 30_000;
const RETRY_MS = 2_000;
const UNCERTAIN_RECHECK_MS = 10_000;

export interface ReloadTarget {
	key: string;
	registryId: string;
	pid: number;
}

type State = "waiting" | "reloading" | "reloaded" | "skipped" | "unconfirmed";
type Entry = ReloadTarget & { state: State; retryAt: number; reason: ReloadWaitReason };
type Batch = { id: string; owner: string; entries: Entry[]; expiresAt: number; cancelled: boolean };
type Attempt = { entry: Entry; bridge: object; id: string; deadline: number; offeredUntil: number; uncertain: boolean };

interface Options {
	inspect: (owner: string, target: ReloadTarget) => "skip" | { wait: ReloadWaitReason } | { bridge: object; uncertain?: boolean; dispatch: (message: ReloadAgent) => void };
	onChange: (owner: string) => void;
	now?: () => number;
}

/** One live attempt across the hub. Waiting requests never leave the hub; an offer expires at the bridge. */
export class ReloadQueue {
	private batch: Batch | undefined;
	private attempt: Attempt | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private readonly now: () => number;

	private readonly options: Options;

	constructor(options: Options) {
		this.options = options;
		this.now = options.now ?? Date.now;
	}

	status(owner: string): ReloadBatchStatus | undefined {
		const batch = this.batch;
		if (!batch || batch.owner !== owner) return undefined;
		const counts = { waiting: 0, reloading: 0, reloaded: 0, skipped: 0, unconfirmed: 0 };
		for (const entry of batch.entries) counts[entry.state]++;
		return { id: batch.id, expiresAt: batch.expiresAt, ...counts, finished: !counts.waiting && !counts.reloading };
	}

	waiting(owner: string): readonly (ReloadTarget & { reason: ReloadWaitReason })[] {
		return this.batch?.owner === owner ? this.batch.entries.filter((entry) => entry.state === "waiting") : [];
	}

	get active(): boolean {
		return !!this.batch && this.status(this.batch.owner)?.finished === false;
	}

	isReloading(key: string): boolean {
		return this.attempt?.entry.key === key;
	}

	start(id: string, owner: string, targets: readonly ReloadTarget[]): boolean {
		if (this.active || !targets.length || targets.length > RELOAD_MAX_AGENTS) return false;
		this.batch = {
			id, owner, expiresAt: this.now() + BATCH_MS, cancelled: false,
			entries: targets.map((target) => ({ ...target, state: "waiting", retryAt: 0, reason: "batch-order" })),
		};
		this.step(true);
		return true;
	}

	cancel(id: string, owner: string): boolean {
		if (this.batch?.id !== id || this.batch.owner !== owner) return false;
		this.batch.cancelled = true;
		for (const entry of this.batch.entries) if (entry.state === "waiting") entry.state = "skipped";
		this.step(true);
		return true;
	}

	reply(target: ReloadTarget, bridge: object, reply: ReloadAgentReply): void {
		const attempt = this.attempt;
		if (!attempt || reply.requestId !== attempt.id || attempt.deadline <= this.now() ||
			attempt.entry.key !== target.key || attempt.entry.pid !== target.pid || attempt.entry.registryId !== target.registryId) return;
		if (reply.status === "reloaded" && bridge !== attempt.bridge) attempt.entry.state = "reloaded";
		else if (reply.status === "busy" && bridge === attempt.bridge && this.now() < attempt.offeredUntil) {
			attempt.entry.state = this.batch?.cancelled ? "skipped" : "waiting";
			const reason = isReloadBlocker(reply.blocker) ? reply.blocker : "idle-check";
			attempt.entry.reason = reason;
			attempt.entry.retryAt = this.now() + (attempt.uncertain || reason === "idle-check" || reason === "draft" ? UNCERTAIN_RECHECK_MS : RETRY_MS);
		} else if (reply.status === "unavailable" && bridge === attempt.bridge && this.now() < attempt.offeredUntil) attempt.entry.state = "skipped";
		else return;
		this.attempt = undefined;
		this.step(true);
	}

	step(changed = false): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = undefined;
		const batch = this.batch;
		if (!batch) return;
		const now = this.now();
		if (this.attempt && this.attempt.deadline <= now) {
			this.attempt.entry.state = "unconfirmed";
			this.attempt = undefined;
			changed = true;
		}
		let next = this.attempt?.deadline ?? Infinity;
		for (const entry of batch.entries) {
			if (entry.state !== "waiting") continue;
			const target = now >= batch.expiresAt ? "skip" : this.options.inspect(batch.owner, entry);
			if (target === "skip") {
				entry.state = "skipped";
				changed = true;
				continue;
			}
			next = Math.min(next, batch.expiresAt);
			const reason = "wait" in target ? target.wait : entry.retryAt > now ? entry.reason : target.uncertain ? "idle-check" : "batch-order";
			if (reason !== entry.reason) {
				entry.reason = reason;
				changed = true;
			}
			if ("wait" in target || this.attempt) continue;
			if (entry.retryAt > now) {
				next = Math.min(next, entry.retryAt);
				continue;
			}
			const id = randomUUID();
			const offeredUntil = Math.min(now + OFFER_MS, batch.expiresAt);
			this.attempt = { entry, bridge: target.bridge, id, deadline: now + ACK_MS, offeredUntil, uncertain: target.uncertain === true };
			entry.state = "reloading";
			changed = true;
			next = Math.min(next, this.attempt.deadline);
			try { target.dispatch({ type: "reloadAgent", requestId: id, expiresAt: offeredUntil }); }
			catch { /* Delivery is uncertain; never reoffer this attempt. */ }
		}
		if (changed) this.options.onChange(batch.owner);
		if (Number.isFinite(next)) this.timer = setTimeout(() => this.step(), Math.max(1, next - now)).unref();
	}

	close(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = undefined;
		this.attempt = undefined;
		this.batch = undefined;
	}
}
