import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createContext, runInContext } from "node:vm";

function renderer() {
	const vendor = readFileSync(createRequire(import.meta.url).resolve("mermaid/dist/mermaid.min.js"), "utf8");
	const worker = readFileSync(new URL("../web/mermaid-worker.js", import.meta.url), "utf8");
	type Event = { data: unknown };
	let posted: unknown;
	const self = { postMessage: (value: unknown) => { posted = value; }, onmessage: async (_event: Event) => {} };
	const ctx = createContext({ self, URL, TextEncoder, setTimeout, clearTimeout, importScripts(path: string) {
		assert.equal(path, "./vendor/mermaid.min.js");
		runInContext(vendor, ctx);
	} });
	runInContext(worker, ctx);
	assert.equal((posted as { ready?: unknown } | undefined)?.ready, true, "the worker says when the library has loaded, so a diagram's time limit starts after it");
	return async (source: unknown) => {
		await self.onmessage({ data: source });
		return posted;
	};
}

test("the exact browser artifact renders Mermaid in a worker without a DOM", async () => {
	const render = renderer();
	for (const [source, label] of [
		["flowchart LR\n A[Build] --> B[Release]", "Release"],
		["sequenceDiagram\n Alice->>Bob: Hello", "Hello"],
		["pie title Contributions\n \"Docs\": 10\n \"Code\": 30", "Contributions"],
	]) {
		const svg = await render(source);
		assert.equal(typeof svg, "string");
		assert.match(svg as string, /^<svg[\s>]/);
		assert.ok((svg as string).includes(label!));
	}
});

test("malformed, oversized and configured diagrams fall back to source", async () => {
	const render = renderer();
	for (const source of [null, "not a chart", "flowchart LR\n" + "A".repeat(8_000),
		'%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\n A-->B',
		"---\nconfig:\n  theme: base\n---\nflowchart LR\n A-->B",
		"flowchart LR\n" + Array.from({ length: 180 }, (_, i) => `A-->B${i}`).join("\n"),
	]) assert.equal(await render(source), null);
});
