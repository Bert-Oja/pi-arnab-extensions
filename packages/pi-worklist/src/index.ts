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

const taskNames = new Set(["TaskCreate", "TaskList", "TaskGet", "TaskUpdate"]);

/** Inspect registrations, not installed packages or just the tools currently active for the model.
 * At session_start all extension factories have run, regardless of the order in settings. */
function conflictWarning(pi: ExtensionAPI): string | undefined {
	const conflicts = [
		...pi.getAllTools().filter((tool) => taskNames.has(tool.name)),
		...pi.getCommands().filter((command) => /^tasks(?::\d+)?$/.test(command.name)),
	];
	if (!conflicts.length) return;
	const legacy = conflicts.some(({ sourceInfo }) =>
		/^npm:@tintinweb\/pi-tasks(?:@|$)/.test(sourceInfo?.source ?? "") ||
		/(?:^|[/\\])pi-tasks[/\\]/.test(sourceInfo?.path ?? ""));
	const names = [...new Set(conflicts.map(({ name }) => taskNames.has(name) ? name : "/tasks"))].join(", ");
	const provider = legacy ? "@tintinweb/pi-tasks" : "another extension";
	return `pi-worklist did not start: ${provider} already provides ${names}. ` +
		"Your existing tasks are unchanged. In pi config, disable pi-worklist to keep your current provider, " +
		`or disable ${legacy ? "@tintinweb/pi-tasks" : "the conflicting extension"} to switch. Then run /reload.`;
}

export default function worklistExtension(pi: ExtensionAPI): void {
	let active: Runtime | undefined;
	let registered = false;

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
		// /new and /resume may reuse this extension's registrations. /reload creates a new
		// factory, so a provider enabled or disabled in pi config gets a fresh decision.
		if (!registered) {
			const warning = conflictWarning(pi);
			if (warning) {
				if (ctx.hasUI) ctx.ui.notify(warning, "warning");
				else console.error(warning);
				return;
			}
			registerWorklistTools(pi, (caller) => {
				if (!active || active.sessionId !== caller.sessionManager.getSessionId()) throw new Error("Worklist is not ready in this session.");
				return active.tools;
			});
			registered = true;
		}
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
