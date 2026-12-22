// Run from the repository root after npm install: node --test recipes/session-trim/trim-session.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { after, test } from "node:test";
import { trim } from "./trim-session.mjs";

const piDir = process.env.PI_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "../../node_modules/@earendil-works/pi-coding-agent");
const root = mkdtempSync(join(tmpdir(), "trim-session-"));
after(() => rmSync(root, { recursive: true, force: true }));

let made = 0;
function session({ compacted = true } = {}) {
	const cwd = join(root, `project-${++made}`);
	mkdirSync(cwd);
	const lines = [{ type: "session", version: 3, id: `session-${made}`, timestamp: "2026-01-01T00:00:00.000Z", cwd }];
	let parentId = null;
	const add = (id, entry) => {
		lines.push({ id, parentId, timestamp: "2026-01-01T00:00:00.000Z", ...entry });
		parentId = id;
	};
	const image = { type: "image", data: "QUJD".repeat(50_000), mimeType: "image/png" };
	add("model", { type: "model_change", provider: "p", modelId: "m" });
	add("system", { type: "message", message: { role: "system", content: "", toolsAdded: [{ name: "read" }] } });
	add("registration", { type: "custom", customType: "team-registration", data: { agent_id: "a" } });
	add("old-user", { type: "message", message: { role: "user", content: "old question" } });
	add("old-call", { type: "message", message: { role: "assistant", provider: "p", model: "m", content: [{ type: "toolCall", id: "call", name: "read", arguments: { path: "/pictures/one.png" } }] } });
	add("old-image", { type: "message", message: { role: "toolResult", toolCallId: "call", toolName: "read", content: [image] } });
	add("edit", { type: "context_edit", targetId: "old-user", replacement: null });
	add("kept", { type: "message", message: { role: "user", content: "recent question — ü" } });
	if (compacted) add("compaction", { type: "compaction", summary: "what happened", firstKeptEntryId: "kept", tokensBefore: 10 });
	add("new", { type: "message", message: { role: "user", content: [{ type: "text", text: "newest" }, image] } });
	const file = join(root, `2026_session-${made}.jsonl`);
	writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
	return { file, cwd, out: join(root, `out-${made}`) };
}
const read = (text) => text.trim().split("\n").map((line) => JSON.parse(line));

test("keeps what Pi and extensions need, and archives the rest without images", async () => {
	const { file, out } = session();
	const original = readFileSync(file, "utf8");
	const result = await trim(file, { out, piDir });
	assert.equal(readFileSync(file, "utf8"), original);
	const kept = read(readFileSync(result.files.trimmed, "utf8"));
	assert.deepEqual(kept.map((entry) => entry.id), ["session-1", "model", "system", "registration", "kept", "compaction", "new"]);
	assert.deepEqual(kept.slice(1).map((entry) => entry.parentId), [null, "model", "system", "registration", "kept", "compaction"]);
	assert.equal(kept.at(-1).message.content[1].type, "image");
	const archive = gunzipSync(readFileSync(result.files.archive)).toString();
	assert.equal(read(archive).length, read(original).length);
	assert.match(archive, /\[image removed: \/pictures\/one\.png, saved as /);
	assert.doesNotMatch(archive, /QUJDQUJD/);
});

test("saves an image only if its file is missing or changed", async () => {
	const { file, cwd, out } = session();
	const bytes = Buffer.from("QUJD".repeat(50_000), "base64");
	const withPath = (path) => writeFileSync(file, readFileSync(file, "utf8").replace(/"path":"[^"]*"/, `"path":"${path}"`));
	// The newest image in the test session has no source file, so it is always saved.
	withPath("one.png");
	writeFileSync(join(cwd, "one.png"), bytes);
	const same = await trim(file, { out, piDir });
	assert.match(gunzipSync(readFileSync(same.files.archive)).toString(), /\[image removed: one\.png\]/);
	writeFileSync(join(cwd, "one.png"), "overwritten");
	const changed = await trim(file, { out: `${out}-changed`, piDir });
	assert.match(gunzipSync(readFileSync(changed.files.archive)).toString(), /\[image removed: one\.png, saved as [^\]]*\.images\/\w{16}\.png\]/);
	const [name] = readdirSync(changed.files.images);
	assert.deepEqual(readFileSync(join(changed.files.images, name)), bytes);
});

test("--replace swaps the file and keeps the original; trimming again changes nothing more", async () => {
	const { file, out } = session();
	const original = readFileSync(file, "utf8");
	const result = await trim(file, { out, replace: true, piDir });
	assert.equal(readFileSync(result.files.original, "utf8"), original);
	const trimmed = readFileSync(file, "utf8");
	assert.ok(trimmed.length < original.length);
	const again = await trim(file, { out: `${out}-again`, piDir });
	assert.equal(readFileSync(again.files.trimmed, "utf8"), trimmed);
});

test("--replace refuses while Pi runs in the session's directory", { skip: process.platform !== "linux" }, async () => {
	const { file, cwd, out } = session();
	const original = readFileSync(file, "utf8");
	const fake = spawn("bash", ["-c", "exec -a pi sleep 30"], { cwd });
	try {
		await new Promise((resolve) => setTimeout(resolve, 200));
		await assert.rejects(trim(file, { out, replace: true, piDir }), /Pi is running/);
	} finally {
		fake.kill();
	}
	assert.equal(readFileSync(file, "utf8"), original);
});

test("refuses a session that was never compacted, and never overwrites its own output", async () => {
	const plain = session({ compacted: false });
	await assert.rejects(trim(plain.file, { out: plain.out, piDir }), /never compacted/);
	const { file, out } = session();
	await trim(file, { out, piDir });
	const files = readdirSync(out);
	await assert.rejects(trim(file, { out, piDir }), /already exists/);
	assert.deepEqual(readdirSync(out), files);
});
