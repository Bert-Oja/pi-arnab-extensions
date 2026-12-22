#!/usr/bin/env node
// Trim a Pi session file to what the agent needs to continue. See README.md.
import { createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync, writeSync, closeSync, fsyncSync, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip, createGzip } from "node:zlib";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { basename, join, resolve } from "node:path";
import { homedir } from "node:os";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const USAGE = `Usage: trim-session.mjs <session.jsonl> --out <dir> [--replace] [--pi-dir <dir>]

Writes to <dir>, never changing the session file:
  <name>.jsonl            the trimmed session
  <name>.archive.jsonl.gz the whole session as text, with images replaced by their paths
  <name>.images/          images whose file is missing or no longer the same

--replace  also puts the trimmed session in place of the original, and moves the
           original to <dir>/<name>.original.jsonl. Close the session first.
--pi-dir   the pi-coding-agent package to check the result with (or set PI_DIR)`;

/** Conversation entries. In the part Pi has already summarized, these are dropped. */
const CONVERSATION = new Set(["message", "custom_message", "compaction", "branch_summary", "context_edit", "label"]);

function fail(message) {
	throw new Error(message);
}

async function* linesOf(path) {
	const input = createReadStream(path);
	for await (const line of createInterface({ input, crlfDelay: Infinity })) if (line.trim()) yield line;
}

/** Which entries to keep, as id -> new parent id, in file order. */
export function plan(entries) {
	const branch = branchOf(entries);
	const compaction = branch.findLast((entry) => entry.type === "compaction");
	if (!compaction) fail("This session was never compacted, so there is nothing to trim. Run /compact first.");
	const firstKept = branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId);
	if (firstKept < 0) fail("The latest compaction points to a message that is not in this session.");
	const keep = new Map();
	let parentId = null;
	branch.forEach((entry, index) => {
		// Pi replays old system messages to restore the agent's tools. Extensions
		// read their own old entries, such as a team registration.
		if (index < firstKept && entry.role !== "system" && CONVERSATION.has(entry.type)) return;
		keep.set(entry.id, parentId);
		parentId = entry.id;
	});
	return keep;
}

function withoutImages(value, describe) {
	if (Array.isArray(value)) return value.map((item) => withoutImages(item, describe));
	if (!value || typeof value !== "object") return value;
	const data = value.type === "image" ? (value.data ?? value.source?.data) : undefined;
	if (typeof data === "string") return { type: "text", text: `[image removed: ${describe(Buffer.from(data, "base64"), value.mimeType ?? value.source?.media_type)}]` };
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutImages(item, describe)]));
}

/** Saves an image unless the file it was read from still holds the same bytes. */
function imageKeeper(cwd, dir) {
	const count = { images: 0, saved: 0 };
	const describe = (path) => (bytes, mimeType) => {
		count.images++;
		const file = path && resolve(cwd, path.replace(/^@/, "").replace(/^~(?=\/)/, homedir()));
		try {
			if (file && readFileSync(file).equals(bytes)) return path;
		} catch {
			// Missing or unreadable: save the copy.
		}
		const name = `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${/^image\/(\w+)/.exec(mimeType ?? "")?.[1] ?? "bin"}`;
		if (!existsSync(join(dir, name))) {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			writeFileSync(join(dir, name), bytes, { mode: 0o600 });
			count.saved++;
		}
		return `${path ?? "source unknown"}, saved as ${basename(dir)}/${name}`;
	};
	return { count, describe };
}

async function loadPi(dir) {
	const candidates = [dir, process.env.PI_DIR];
	for (const bin of (process.env.PATH ?? "").split(":")) {
		if (!existsSync(join(bin, "pi"))) continue;
		const target = realpathSync(join(bin, "pi"));
		// An npm install links bin/pi to <package>/dist/cli.js; Pi's own installer keeps releases beside bin.
		candidates.push(resolve(target, "../.."));
		const install = resolve(target, "../../install");
		if (existsSync(join(install, "current-version"))) candidates.push(join(install, "releases", readFileSync(join(install, "current-version"), "utf8").trim(), "node_modules/@earendil-works/pi-coding-agent"));
	}
	const found = candidates.find((path) => path && existsSync(join(path, "dist/core/session-manager.js")));
	if (!found) fail("Could not find Pi. Pass --pi-dir <path to the pi-coding-agent package>.");
	return import(pathToFileURL(join(resolve(found), "dist/core/session-manager.js")).href);
}

async function parse(path) {
	const all = [];
	for await (const line of linesOf(path)) all.push(JSON.parse(line));
	return { header: all[0], entries: all.slice(1) };
}

/** Compares what Pi and its extensions would read from each file. */
export function differences(pi, before, after) {
	const view = ({ header, entries }) => {
		const branch = branchOf(entries);
		return {
			header,
			"model context": pi.buildSessionContext(entries),
			"system messages": branch.filter((entry) => entry.message?.role === "system").map((entry) => entry.message),
			"other records": branch.filter((entry) => !CONVERSATION.has(entry.type)).map(({ parentId, ...rest }) => rest),
		};
	};
	const a = view(before);
	const b = view(after);
	return Object.keys(a).filter((key) => !isDeepStrictEqual(a[key], b[key]));
}

function branchOf(entries) {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const branch = [];
	for (let entry = entries.at(-1); entry; entry = byId.get(entry.parentId)) branch.push(entry);
	return branch.reverse();
}

/** Pi does not lock or hold open its session file, so look for a Pi process in the session's directory. */
export function piProcessesIn(cwd) {
	if (!existsSync("/proc/self/cwd")) fail("--replace needs Linux. Without it, close the session and move the files yourself.");
	const target = existsSync(cwd) ? realpathSync(cwd) : cwd;
	const found = [];
	for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
		try {
			const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
			const isPi = command.slice(0, 2).some((part) => /^pi( |$)/.test(basename(part)) || part.includes("pi-coding-agent"));
			if (isPi && readlinkSync(`/proc/${pid}/cwd`) === target) found.push(Number(pid));
		} catch {
			// The process ended, or belongs to someone else.
		}
	}
	return found;
}

export async function trim(source, { out, replace = false, piDir } = {}) {
	source = resolve(source);
	const name = basename(source, ".jsonl");
	const pi = await loadPi(piDir);
	const before = statSync(source);

	const index = [];
	const imagePaths = new Map();
	let header;
	for await (const line of linesOf(source)) {
		const entry = JSON.parse(line);
		if (!header) {
			if (entry.type !== "session" || !entry.id) fail("This is not a Pi session file.");
			header = entry;
			continue;
		}
		index.push({ id: entry.id, parentId: entry.parentId, type: entry.type, role: entry.message?.role, firstKeptEntryId: entry.firstKeptEntryId });
		if (entry.message?.role === "assistant" && Array.isArray(entry.message.content)) {
			for (const part of entry.message.content) if (part.type === "toolCall" && part.arguments?.path) imagePaths.set(part.id, part.arguments.path);
		}
	}
	if (!header) fail("This is not a Pi session file.");
	const checkClosed = () => {
		const pids = piProcessesIn(header.cwd);
		if (pids.length) fail(`Pi is running in ${header.cwd} (process ${pids.join(", ")}). Close it first.`);
	};
	if (replace) checkClosed();
	const keep = plan(index);

	mkdirSync(out, { recursive: true, mode: 0o700 });
	const files = { trimmed: join(out, `${name}.jsonl`), archive: join(out, `${name}.archive.jsonl.gz`), original: join(out, `${name}.original.jsonl`), images: join(out, `${name}.images`) };
	for (const path of Object.values(files)) if (existsSync(path)) fail(`${path} already exists.`);

	const { count, describe } = imageKeeper(header.cwd, files.images);
	const trimmed = openSync(files.trimmed, "wx", 0o600);
	const gzip = createGzip();
	const archive = gzip.pipe(createWriteStream(files.archive, { flags: "wx", mode: 0o600 }));
	for await (const line of linesOf(source)) {
		const entry = JSON.parse(line);
		const parentId = keep.get(entry.id);
		if (entry.type === "session") writeSync(trimmed, `${line}\n`);
		else if (parentId !== undefined) writeSync(trimmed, `${parentId === entry.parentId ? line : JSON.stringify({ ...entry, parentId })}\n`);
		const text = line.includes('"image"') ? JSON.stringify(withoutImages(entry, describe(imagePaths.get(entry.message?.toolCallId)))) : line;
		if (!gzip.write(`${text}\n`)) await once(gzip, "drain");
	}
	fsyncSync(trimmed);
	closeSync(trimmed);
	gzip.end();
	await once(archive, "close");

	const original = await parse(source);
	const result = await parse(files.trimmed);
	const different = differences(pi, original, result);
	if (different.length) fail(`The trimmed session differs in: ${different.join(", ")}. The original is unchanged.`);
	let archived = 0;
	for await (const line of createInterface({ input: createReadStream(files.archive).pipe(createGunzip()), crlfDelay: Infinity })) if (line && JSON.parse(line)) archived++;
	if (archived !== original.entries.length + 1) fail(`The archive has ${archived} entries, not ${original.entries.length + 1}. The original is unchanged.`);

	if (replace) {
		checkClosed();
		const now = statSync(source);
		if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) fail("The session changed while it was being trimmed. The original is unchanged.");
		// Both are renames, so the output directory must be on the same disk.
		renameSync(source, files.original);
		try {
			renameSync(files.trimmed, source);
		} catch (error) {
			renameSync(files.original, source);
			throw error;
		}
	}
	return {
		session: header.id,
		messages: pi.buildSessionContext(result.entries).messages.length,
		entries: { before: index.length + 1, after: keep.size + 1 },
		bytes: { before: before.size, after: statSync(replace ? source : files.trimmed).size, archive: statSync(files.archive).size },
		images: { removedFromArchive: count.images, savedBesideIt: count.saved },
		files: replace ? { session: source, archive: files.archive, original: files.original, ...(count.saved ? { images: files.images } : {}) } : { trimmed: files.trimmed, archive: files.archive, ...(count.saved ? { images: files.images } : {}) },
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	try {
		const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, replace: { type: "boolean" }, "pi-dir": { type: "string" }, help: { type: "boolean", short: "h" } } });
		if (values.help) console.log(USAGE);
		else if (positionals.length !== 1 || !values.out) fail(USAGE);
		else console.log(JSON.stringify(await trim(positionals[0], { out: resolve(values.out.replace(/^~(?=\/)/, homedir())), replace: values.replace, piDir: values["pi-dir"] }), null, 2));
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
