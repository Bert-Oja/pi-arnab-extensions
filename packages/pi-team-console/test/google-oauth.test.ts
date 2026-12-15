import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";

import { hashPassword } from "../src/auth.ts";
import { consolePaths, parseConfig, type ConsoleConfig } from "../src/config.ts";
import { GoogleOAuth, googleCallback } from "../src/hub/google-oauth.ts";
import { Hub } from "../src/hub/hub.ts";
import { fakeGoogle, GOOGLE_FIXTURE_CLIENT, GOOGLE_FIXTURE_SECRET } from "./google-fixture.ts";
import { Client } from "./helpers.ts";
import type { HubToBrowser } from "../src/protocol.ts";

const OAUTH = { providers: { google: { clientId: GOOGLE_FIXTURE_CLIENT, clientSecretFile: "/fixture/secret" } } };
const origin = "http://127.0.0.1";

test("Google config is optional, strict, case-insensitive and uses the exact configured origin and mount", () => {
	const configured = parseConfig({ server: { secure: true, publicUrl: "https://console.example.org/", basePath: "/tools/agents/" }, oauth: OAUTH,
		users: { member: { emails: ["Member@Example.Org"] }, fallback: { passwordHash: "scrypt$fixture" } } });
	assert.equal(configured.server.publicUrl, "https://console.example.org");
	assert.equal(googleCallback(configured), "https://console.example.org/tools/agents/auth/callback/google");
	assert.equal(googleCallback(parseConfig({ server: { publicUrl: origin }, oauth: OAUTH })), `${origin}/auth/callback/google`);
	assert.deepEqual(configured.users.member?.emails, ["member@example.org"]);
	assert.equal(configured.users.member?.passwordHash, undefined);
	assert.deepEqual(parseConfig(JSON.parse(JSON.stringify(configured))), configured);
	assert.throws(() => parseConfig({ oauth: OAUTH }), /publicUrl/);
	for (const url of ["https://accounts.example.org/foo", "https://a.example.org?", "https://a.example.org#", "https://name@a.example.org", "http://example.org", "https://a.example.org\\", "https://a.example.org/."]) {
		assert.throws(() => parseConfig({ server: { publicUrl: url } }), /publicUrl/, url);
	}
	assert.throws(() => parseConfig({ server: { publicUrl: "https://example.org" }, oauth: OAUTH }), /secure/);
	for (const oauth of [{}, { providers: { other: {} } }, { providers: { google: { ...OAUTH.providers.google, clientSecret: "bad" } } },
		{ providers: { google: { ...OAUTH.providers.google, clientSecretFile: "relative" } } }]) {
		assert.throws(() => parseConfig({ server: { publicUrl: origin }, oauth }), /oauth/);
	}
	assert.throws(() => parseConfig({ server: { publicUrl: origin }, oauth: OAUTH, users: { noMethod: {} } }), /passwordHash/);
	assert.throws(() => parseConfig({ users: { onlyEmail: { emails: ["member@example.org"] } } }), /enabled OAuth/);
	assert.throws(() => parseConfig({ server: { publicUrl: origin }, oauth: OAUTH, users: { a: { emails: ["member@example.org"] }, b: { emails: ["MEMBER@example.ORG"] } } }), /unique/);
});

test("Google secret must be an owner-only plain regular file", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "console-oidc-secret-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const secret = join(dir, "secret");
	const configAt = (clientSecretFile: string) => parseConfig({ server: { publicUrl: origin },
		oauth: { providers: { google: { clientId: GOOGLE_FIXTURE_CLIENT, clientSecretFile } } } });
	await writeFile(secret, GOOGLE_FIXTURE_SECRET, { mode: 0o644 });
	await assert.rejects(GoogleOAuth.open(configAt(secret)), /owner-only/);
	await chmod(secret, 0o600);
	const linked = join(dir, "linked");
	await symlink(secret, linked);
	await assert.rejects(GoogleOAuth.open(configAt(linked)), /regular file/);
	await assert.rejects(GoogleOAuth.open(configAt(dir)), /regular file/);
	await writeFile(secret, '{"secret":"fixture"}\nsecond-line');
	await assert.rejects(GoogleOAuth.open(configAt(secret)), /just the secret/);
	await writeFile(secret, `${GOOGLE_FIXTURE_SECRET}\n`);
	assert.ok(await GoogleOAuth.open(configAt(secret)));
});

async function fixture(t: TestContext, basePath = "/") {
	const dir = await mkdtemp(join(tmpdir(), "console-oidc-"));
	const secret = join(dir, "secret");
	const provider = await fakeGoogle();
	await writeFile(secret, GOOGLE_FIXTURE_SECRET, { mode: 0o600 });
	const paths = consolePaths(dir);
	const password = "fixture-password-123";
	const config = parseConfig({ server: { port: 0, publicUrl: origin, basePath }, oauth: {
		providers: { google: { clientId: GOOGLE_FIXTURE_CLIENT, clientSecretFile: secret } },
	}, users: { member: { emails: ["member@example.org"] }, both: { emails: ["both@gmail.com"], passwordHash: await hashPassword(password) },
		fallback: { passwordHash: await hashPassword(password) } } });
	const create = (next: ConsoleConfig) => new Hub({ config: next, paths, googleIssuer: provider.issuer, vendor: {} });
	let hub = create(config);
	t.after(async () => { await hub.stop(); await provider.close(); await rm(dir, { recursive: true, force: true }); });
	await hub.start();
	const endpoint = (path: string) => `http://127.0.0.1:${hub.port}${basePath === "/" ? "" : basePath}${path}`;
	const start = async () => {
		const response = await fetch(endpoint("/auth/start/google"), { method: "POST", headers: { Origin: origin } });
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		const cookie = response.headers.get("set-cookie")!;
		assert.match(cookie, /HttpOnly; SameSite=Lax; Path=.*\/auth\/; Max-Age=300/);
		const url = new URL((await response.json() as { url: string }).url);
		assert.equal(url.origin, provider.issuer.origin);
		assert.equal(url.searchParams.get("scope"), "openid email");
		assert.equal(url.searchParams.get("redirect_uri"), googleCallback(config));
		assert.equal(url.searchParams.has("access_type"), false);
		return { cookie: cookie.split(";")[0]!, callback: provider.grant(url) };
	};
	const finish = (callback: URL, cookie: string) => fetch(endpoint(`/auth/callback/google${callback.search}`), { headers: { Cookie: cookie }, redirect: "manual" });
	const passwordLogin = (user: string) => fetch(endpoint("/api/login"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user, password }) });
	const me = (cookie: string) => fetch(endpoint("/api/me"), { headers: { Cookie: cookie } });
	return { get hub() { return hub; }, paths, provider, config, endpoint, start, finish, passwordLogin, me,
		restart: async (next = config) => { await hub.stop(); hub = create(next); await hub.start(); } };
}

function session(response: Response): string {
	const matched = response.headers.getSetCookie().find((value) => value.includes("SameSite=Strict"));
	assert.ok(matched, "expected a Console session cookie");
	return matched.split(";")[0]!;
}

async function subscribe(fx: Awaited<ReturnType<typeof fixture>>, cookie: string, label: string) {
	const response = await fetch(fx.endpoint("/api/push/subscribe"), { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
		body: JSON.stringify({ subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${label}`,
			keys: { p256dh: Buffer.concat([Buffer.of(4), Buffer.alloc(64)]).toString("base64url"), auth: Buffer.alloc(16).toString("base64url") } } }) });
	assert.equal(response.status, 200, await response.text());
}

function denied(response: Response, mount = "/") {
	assert.equal(response.status, 303);
	assert.equal(response.headers.get("location"), `${mount}?auth=google-failed`);
	assert.equal(response.headers.get("referrer-policy"), "no-referrer");
	assert.equal(response.headers.getSetCookie().some((value) => value.includes("SameSite=Strict")), false);
}

test("Google callback signs in with the ordinary session and WebSocket at a subpath; password login still works", async (t) => {
	const fx = await fixture(t, "/agents");
	assert.equal((await fetch(fx.endpoint("/auth/start/google"), { method: "POST" })).status, 403);
	assert.equal((await fetch(fx.endpoint("/auth/start/google"), { method: "POST", headers: { Origin: "https://other.example.org" } })).status, 403);
	assert.deepEqual(await (await fetch(fx.endpoint("/api/auth/options"))).json(), { google: true });
	const first = await fx.start();
	const second = await fx.start();
	denied(await fx.finish(first.callback, ""), "/agents/");
	denied(await fx.finish(first.callback, second.cookie), "/agents/");
	denied(await fx.finish(first.callback, `${second.cookie}; ${first.cookie}`), "/agents/");
	const extraState = new URL(first.callback);
	extraState.searchParams.append("state", "extra");
	denied(await fx.finish(extraState, first.cookie), "/agents/");
	assert.equal(fx.provider.controls.tokenRequests, 0);
	const signedIn = await fx.finish(first.callback, first.cookie);
	assert.equal(signedIn.headers.get("location"), "/agents/");
	const cookie = session(signedIn);
	assert.deepEqual(await (await fx.me(cookie)).json(), { user: { id: "member", displayName: "member" } });
	const ws = new WebSocket(`ws://127.0.0.1:${fx.hub.port}/agents/ws`, { headers: { Cookie: cookie, Origin: `http://127.0.0.1:${fx.hub.port}` } });
	const browser = new Client<HubToBrowser>(ws);
	try { await browser.waitFor((message) => message.type === "hello"); } finally { ws.close(); }
	denied(await fx.finish(first.callback, first.cookie), "/agents/");
	assert.equal(fx.provider.controls.tokenRequests, 1);
	assert.equal((await fx.passwordLogin("member")).status, 401);
	assert.equal((await fx.me(session(await fx.passwordLogin("both")))).status, 200);
	assert.equal((await fx.me(session(await fx.passwordLogin("fallback")))).status, 200);
	assert.equal((await stat(fx.paths.oauthBindingsFile)).mode & 0o777, 0o600);
});

test("Google rejects invalid ID tokens, untrusted emails, wrong PKCE and replays", async (t) => {
	const fx = await fixture(t);
	const { controls } = fx.provider;
	const cases = [
		{ email_verified: false }, { email_verified: "true" }, { email: "other@example.org" }, { hd: undefined },
		{ nonce: "wrong" }, { iss: "https://somewhere.example.org" }, { aud: "wrong-client" }, { azp: "wrong-client" },
		{ aud: [GOOGLE_FIXTURE_CLIENT, "wrong-client"] }, { exp: 1 }, { sub: "" },
	];
	for (const claims of cases) {
		controls.claims = claims;
		const attempt = await fx.start();
		denied(await fx.finish(attempt.callback, attempt.cookie));
	}
	controls.claims = {};
	controls.badSignature = true;
	const forged = await fx.start();
	denied(await fx.finish(forged.callback, forged.cookie));
	controls.badSignature = false;
	controls.badVerifier = true;
	const wrongVerifier = await fx.start();
	denied(await fx.finish(wrongVerifier.callback, wrongVerifier.cookie));
	controls.badVerifier = false;
	denied(await fx.finish(wrongVerifier.callback, wrongVerifier.cookie));
	controls.claims = { email: "BOTH@gmail.com", hd: undefined };
	const gmail = await fx.start();
	assert.equal((await fx.me(session(await fx.finish(gmail.callback, gmail.cookie)))).status, 200);
});

test("Google browser tickets expire and cannot be redeemed twice concurrently", async (t) => {
	const fx = await fixture(t);
	let now = 1000;
	const google = (await GoogleOAuth.open(fx.config, fx.provider.issuer, () => now))!;
	const opened = (await google.start(undefined))!;
	const expired = fx.provider.grant(new URL(opened.url));
	now += 300_000;
	assert.equal(google.take(opened.ticket, expired.search), undefined);
	const active = await fx.start();
	const results = await Promise.all([fx.finish(active.callback, active.cookie), fx.finish(active.callback, active.cookie)]);
	assert.deepEqual(results.map((response) => response.headers.get("location")).sort(), ["/", "/?auth=google-failed"]);
	assert.equal(fx.provider.controls.tokenRequests, 1);
});

test("Google pins the subject across restarts; revocation blocks in-flight and stored sessions", async (t) => {
	const fx = await fixture(t);
	fx.provider.controls.claims = { email: "both@gmail.com" };
	const initial = await fx.start();
	const cookie = session(await fx.finish(initial.callback, initial.cookie));
	await fx.restart();
	assert.equal((await fx.me(cookie)).status, 200);
	await subscribe(fx, cookie, "google-fixture");
	await subscribe(fx, session(await fx.passwordLogin("both")), "password-fixture");
	assert.match(await readFile(fx.paths.pushFile, "utf8"), /googlePolicy/);
	fx.provider.controls.claims = { email: "both@gmail.com", sub: "new-holder-of-this-address" };
	const reassigned = await fx.start();
	denied(await fx.finish(reassigned.callback, reassigned.cookie));
	fx.provider.controls.claims = { email: "both@gmail.com" };
	const noGoogleForBoth = { ...fx.config, users: { ...fx.config.users, both: { displayName: "Both", passwordHash: fx.config.users.both!.passwordHash! } } };
	let release!: () => void;
	const paused = new Promise<void>((resolve) => { release = resolve; });
	t.after(release);
	const received = new Promise<void>((resolve) => { fx.provider.controls.beforeToken = () => { resolve(); return paused; }; });
	const waiting = await fx.start();
	const result = fx.finish(waiting.callback, waiting.cookie);
	await received;
	try { assert.deepEqual((await fx.hub.reloadConfig(noGoogleForBoth)).googleChanged, ["both"]); } finally { release(); }
	denied(await result);
	assert.equal((await fx.me(cookie)).status, 401);
	const push = await readFile(fx.paths.pushFile, "utf8");
	assert.doesNotMatch(push, /google-fixture/);
	assert.match(push, /password-fixture/);
	assert.equal((await fx.me(session(await fx.passwordLogin("both")))).status, 200);
	await fx.hub.reloadConfig(fx.config);
	const returned = await fx.start();
	const issued = session(await fx.finish(returned.callback, returned.cookie));
	await subscribe(fx, issued, "offline-google-fixture");
	await fx.restart(noGoogleForBoth);
	assert.equal((await fx.me(issued)).status, 401);
	assert.doesNotMatch(await readFile(fx.paths.pushFile, "utf8"), /offline-google-fixture/);
	await fx.restart();
	assert.equal((await fx.me(issued)).status, 401, "an old token must not come back after re-enabling an email");
	await writeFile(fx.paths.oauthBindingsFile, "not valid JSON");
	await fx.restart();
	const corrupt = await fx.start();
	denied(await fx.finish(corrupt.callback, corrupt.cookie));
	assert.equal((await fx.passwordLogin("fallback")).status, 200);
});

test("a broken Google secret leaves password sign-in available on startup and does not replace a working reload", async (t) => {
	const fx = await fixture(t);
	const { clientSecretFile } = fx.config.oauth!.providers.google;
	await chmod(clientSecretFile, 0o644);
	await assert.rejects(fx.hub.reloadConfig(fx.config), /owner-only/);
	assert.deepEqual(await (await fetch(fx.endpoint("/api/auth/options"))).json(), { google: true });
	await fx.restart();
	assert.deepEqual(await (await fetch(fx.endpoint("/api/auth/options"))).json(), { google: false });
	assert.equal((await fx.passwordLogin("fallback")).status, 200);
	await chmod(clientSecretFile, 0o600);
	await fx.hub.reloadConfig(fx.config);
	assert.deepEqual(await (await fetch(fx.endpoint("/api/auth/options"))).json(), { google: true });
	const impossible = { ...fx.config, server: { ...fx.config.server, basePath: "/changed", publicUrl: "http://localhost:7676" } };
	await assert.rejects(fx.hub.reloadConfig(impossible), /Restart the hub/);
	assert.deepEqual(await (await fetch(fx.endpoint("/api/auth/options"))).json(), { google: true });
});
