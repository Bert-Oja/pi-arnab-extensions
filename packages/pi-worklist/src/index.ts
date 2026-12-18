import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sendNativeNotification } from "pi-durable-inbox";
import type { Worklist } from "./api.ts";
import { worklistPath } from "./database.ts";
import type { Resolution, Resolver } from "./identity.ts";
import { registerWorklistTools } from "./tools.ts";
import { LocalWorklist } from "./worklist.ts";

function teamResolver(pi: ExtensionAPI, sessionId: string): Resolver {
	return async (agentIds) => {
		let answer: Promise<Resolution> | undefined;
		// The in-process event bus dispatches synchronously. No listener means solo operation,
		// not a timeout on every tool call. A registered listener may need asynchronous I/O.
		pi.events.emit("pi-agentic-team:resolve:v1", {
			sessionId, agentIds, respond: (result: Promise<Resolution>) => { answer = result; },
		});
		return answer;
	};
}

interface Runtime {
	sessionId: string;
	store: LocalWorklist;
	tools: Worklist;
	version?: string;
	timer?: NodeJS.Timeout;
	lastError?: string;
	identityRevision: number;
	retryIdentity?: boolean;
}

/** Opt in separately: never load alongside another provider of the four Task tools. */
export default function worklistExtension(pi: ExtensionAPI): void {
	let active: Runtime | undefined;

	function publish(runtime: Runtime): void {
		if (active !== runtime) return;
		const version = runtime.store.version();
		if (runtime.version !== version) {
			runtime.version = version;
			pi.events.emit("pi-worklist:changed:v1", { sessionId: runtime.sessionId });
		}
	}
	function report(runtime: Runtime, error: unknown): void {
		if (active !== runtime) return;
		const text = error instanceof Error ? error.message : "Could not refresh tasks";
		if (text !== runtime.lastError) console.error(`[pi-worklist] ${text}`);
		runtime.lastError = text;
	}
	function notifyChange(runtime: Runtime): void {
		// A failed UI refresh must not turn a committed mutation into a failed tool call.
		try { publish(runtime); } catch (error) { report(runtime, error); }
	}
	async function syncIdentity(runtime: Runtime): Promise<void> {
		const revision = ++runtime.identityRevision;
		delete runtime.retryIdentity;
		try {
			await runtime.store.refreshIdentity();
			if (runtime.identityRevision === revision) notifyChange(runtime);
		} catch (error) {
			// A transient lookup failure on startup must not strand mail until the next tool call.
			if (runtime.identityRevision !== revision) return;
			runtime.retryIdentity = true;
			report(runtime, error);
		}
	}
	function stop(): void {
		const previous = active;
		active = undefined;
		if (!previous) return;
		clearInterval(previous.timer);
		previous.store.close();
	}

	registerWorklistTools(pi, (ctx) => {
		if (!active || active.sessionId !== ctx.sessionManager.getSessionId()) throw new Error("Worklist is not ready in this session.");
		return active.tools;
	});
	pi.events.on("pi-worklist:request:v1", (data) => {
		const request = data as { sessionId: string; respond: (summary: unknown) => void } | undefined;
		if (!active || request?.sessionId !== active.sessionId || typeof request.respond !== "function") return;
		request.respond(active.store.summary());
	});
	pi.events.on("pi-agentic-team:identity-changed:v1", (data) => {
		const runtime = active;
		if (!runtime || (data as { sessionId?: string } | undefined)?.sessionId !== runtime.sessionId) return;
		void syncIdentity(runtime);
	});
	pi.on("session_start", async (_event, ctx) => {
		stop();
		const sessionId = ctx.sessionManager.getSessionId();
		const store = new LocalWorklist(worklistPath(), sessionId, teamResolver(pi, sessionId));
		const runtime: Runtime = {
			sessionId, store, identityRevision: 0,
			tools: {
				async create(options) { const change = await store.create(options); notifyChange(runtime); return change; },
				async update(options) { const change = await store.update(options); notifyChange(runtime); return change; },
				get: (id, history) => store.get(id, history),
				list: (options) => store.list(options),
			},
		};
		active = runtime;
		await syncIdentity(runtime);
		if (active !== runtime) return;
		// Other sessions may write while this Pi is idle. A cheap data_version read skips list
		// rendering when unchanged. Check for expired notice leases even without a new write.
		runtime.timer = setInterval(async () => {
			if (active !== runtime) return;
			try {
				if (runtime.retryIdentity) await syncIdentity(runtime);
				if (active !== runtime || runtime.retryIdentity) return;
				publish(runtime);
				await store.drain((id, body) => sendNativeNotification(pi, {
					customType: "worklist-notification",
					content: `Worklist update: ${body}`, details: { noticeId: id },
				}));
				delete runtime.lastError;
			} catch (error) { report(runtime, error); }
		}, 1500).unref();
	});
	pi.on("session_shutdown", stop);
}
