import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as Sdk from "@earendil-works/pi-coding-agent";

/** Enough that a cap on the lists would drop some. Our sessions reached several hundred. */
const PATHS = Array.from({ length: 2_000 }, (_, i) => `old-${i}.ts`);

/**
 * Whether the running Pi still copies every path from the last summary into the next one, which is the behaviour this
 * extension exists to undo. Compacts a small in-memory session with a stand-in for the model: no network, a few
 * milliseconds. Any change to the rule (a cap, an age limit, dropping missing files, no lists) makes this false.
 */
export async function carriesOldPaths(sdk: typeof Sdk): Promise<boolean> {
	const dir = mkdtempSync(join(tmpdir(), "pi-compact-probe-"));
	try {
		const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: true, reserveTokens: 1_000, keepRecentTokens: 1 } });
		const resourceLoader = new sdk.DefaultResourceLoader({
			cwd: dir, agentDir: dir, settingsManager,
			noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		});
		await resourceLoader.reload();
		const sessionManager = sdk.SessionManager.inMemory(dir);
		const say = (content: string) => sessionManager.appendMessage({ role: "user", content, timestamp: 1 });
		const first = say("start");
		sessionManager.appendCompaction("Earlier work.", first, 100, { readFiles: PATHS, modifiedFiles: [] }, false);
		say("continue");
		say("and again");
		const model = {
			id: "probe", name: "probe", provider: "probe", api: "anthropic-messages", baseUrl: "http://127.0.0.1:1", reasoning: false,
			input: ["text"], contextWindow: 100_000, maxTokens: 1_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		};
		const { session } = await sdk.createAgentSession({ cwd: dir, agentDir: dir, model: model as never, settingsManager, resourceLoader, sessionManager });
		try {
			session.agent.streamFunction = (() => ({
				result: async () => ({ role: "assistant", content: [{ type: "text", text: "Summary." }], stopReason: "stop" }),
			})) as never;
			const { summary } = await session.compact();
			const lines = new Set(summary.split("\n"));
			return PATHS.every((path) => lines.has(path));
		} finally {
			session.dispose();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
