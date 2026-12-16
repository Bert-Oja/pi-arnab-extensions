import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { consolePaths, DEFAULT_SESSION_CONTROLS, SCRATCH_PROFILE } from "../src/config.ts";
import { launchSession } from "../src/hub/session-launcher.ts";

const key = "12345678-1111-2222-3333-444444444444";

test("Scratch preflight rejects shared or symlinked roots and refuses to reuse a workspace", { skip: !process.getuid?.() }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-scratch-test-"));
	const launch = (scratchRoot: string, authorized = () => true) => launchSession({
		paths: consolePaths(dir),
		settings: { ...DEFAULT_SESSION_CONTROLS, scratchRoot, piPath: process.execPath, tmuxPath: process.execPath },
		profile: SCRATCH_PROFILE, key, authorized,
	});
	try {
		const shared = join(dir, "shared");
		await mkdir(shared, { mode: 0o700 });
		await chmod(shared, 0o755);
		await assert.rejects(launch(shared), /must be a private directory/);
		assert.deepEqual(await readdir(shared), []);
		const writableParent = join(dir, "writable-parent");
		await mkdir(writableParent, { mode: 0o700 });
		await chmod(writableParent, 0o770);
		const child = join(writableParent, "root");
		await assert.rejects(launch(child), /trusted parent directories/);
		assert.deepEqual(await readdir(child), []);

		const privateRoot = join(dir, "private");
		await mkdir(privateRoot, { mode: 0o700 });
		const alias = join(dir, "alias");
		await symlink(privateRoot, alias);
		await assert.rejects(launch(alias), /must be a private directory/);
		assert.deepEqual(await readdir(privateRoot), []);

		let checks = 0;
		await assert.rejects(launch(privateRoot, () => ++checks === 1), /Permission to start sessions changed/);
		assert.deepEqual(await readdir(privateRoot), []);

		const existing = join(privateRoot, key);
		await mkdir(existing, { mode: 0o700 });
		await writeFile(join(existing, "keep.txt"), "kept");
		await assert.rejects(launch(privateRoot), /Could not create a new private Scratch workspace/);
		assert.deepEqual(await readdir(existing), ["keep.txt"]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("a stale tmux socket left after the server exited does not block a launch", { skip: !process.getuid?.() }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-stale-socket-test-"));
	const paths = consolePaths(dir);
	const record = join(dir, "tmux-calls");
	const fakeTmux = join(dir, "fake-tmux");
	await writeFile(fakeTmux, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(record)}\ncase "$*" in\n  *list-sessions*) printf 'no server running on %s\\n' "$0" >&2; exit 1 ;;\nesac\nexit 0\n`);
	await chmod(fakeTmux, 0o700);
	await mkdir(paths.state, { mode: 0o700 });
	const server = createServer();
	server.listen(join(paths.state, "sessions.tmux"));
	await once(server, "listening");
	const root = join(dir, "scratch");
	await mkdir(root, { mode: 0o700 });
	try {
		await launchSession({
			paths,
			settings: { ...DEFAULT_SESSION_CONTROLS, scratchRoot: root, piPath: process.execPath, tmuxPath: fakeTmux },
			profile: SCRATCH_PROFILE, key, authorized: () => true,
		});
		const calls = (await readFile(record, "utf8")).trim().split("\n");
		assert.ok(calls.some((line) => line.includes("list-sessions")));
		assert.ok(calls.some((line) => line.includes("new-session") && line.includes(`pi-${key}`)));
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("a tmux socket that cannot be queried still blocks a launch", { skip: !process.getuid?.() }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-broken-socket-test-"));
	const paths = consolePaths(dir);
	const fakeTmux = join(dir, "fake-tmux");
	await writeFile(fakeTmux, "#!/bin/sh\nprintf 'error connecting to socket: Permission denied\\n' >&2\nexit 1\n");
	await chmod(fakeTmux, 0o700);
	await mkdir(paths.state, { mode: 0o700 });
	const server = createServer();
	server.listen(join(paths.state, "sessions.tmux"));
	await once(server, "listening");
	try {
		await assert.rejects(launchSession({
			paths,
			settings: { ...DEFAULT_SESSION_CONTROLS, scratchRoot: join(dir, "scratch"), piPath: process.execPath, tmuxPath: fakeTmux },
			profile: SCRATCH_PROFILE, key, authorized: () => true,
		}), /socket could not be queried/);
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});
