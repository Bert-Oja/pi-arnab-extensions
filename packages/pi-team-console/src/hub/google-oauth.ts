import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as oidc from "openid-client";

import { ConfigError, normalizeEmail, type ConsoleConfig } from "../config.ts";

const GOOGLE_ISSUER = "https://accounts.google.com";
export const GOOGLE_FLOW_SECONDS = 300;
const LIMIT = 128;
const MAX_EXCHANGES = 16;
const MAX_CLIENT_FILE = 16 * 1024;
const RANDOM_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function googleCallback(config: ConsoleConfig): string | undefined {
	const { basePath, publicUrl } = config.server;
	return config.oauth && publicUrl ? `${publicUrl}${basePath === "/" ? "" : basePath}/auth/callback/google` : undefined;
}

async function readClientCredentials(file: string): Promise<{ clientId: string; secret: string }> {
	try {
		const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = await handle.stat();
			if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > MAX_CLIENT_FILE) throw new Error();
			const buf = Buffer.alloc(MAX_CLIENT_FILE + 1);
			let length = 0;
			while (length < buf.length) {
				const { bytesRead } = await handle.read(buf, length, buf.length - length, length);
				if (!bytesRead) break;
				length += bytesRead;
			}
			if (length > MAX_CLIENT_FILE) throw new Error();
			const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, length)));
			if (!data || typeof data !== "object" || !("web" in data) || Object.keys(data).length !== 1) throw new Error();
			const { web } = data;
			if (!web || typeof web !== "object" || Array.isArray(web) || !("client_id" in web) || !("client_secret" in web)) throw new Error();
			const { client_id: clientId, client_secret: secret } = web;
			if (typeof clientId !== "string" || clientId.length > 256 || !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
				typeof secret !== "string" || secret.length > 1024 || !/^[\x21-\x7e]+$/.test(secret)) throw new Error();
			// Other download fields (including endpoints, origins, and redirect URIs) cannot change hub policy.
			return { clientId, secret };
		} finally {
			await handle.close();
		}
	} catch {
		// File-system and JSON parse errors can reveal paths or excerpts of the credential file.
		throw new ConfigError("Google OAuth clientCredentialsFile must be a readable owner-only regular file (max 16 KiB) containing Google Web client JSON with web.client_id and web.client_secret");
	}
}

interface Flow {
	state: string;
	nonce: string;
	verifier: string;
	expiresAt: number;
}

export interface GoogleIdentity {
	email: string;
	subject: string;
	issuer: string;
}

/** All tokens are verified by the OIDC library. The hub handles only app policy and browser binding. */
export class GoogleOAuth {
	private readonly pending = new Map<string, Flow>();
	private provider: Promise<oidc.Configuration> | undefined;
	private activeExchanges = 0;

	readonly redirectUri: string;
	private readonly clientId: string;
	private readonly secret: string;
	private readonly issuer: URL;
	private readonly now: () => number;

	private constructor(redirectUri: string, clientId: string, secret: string, issuer: URL, now: () => number) {
		this.redirectUri = redirectUri;
		this.clientId = clientId;
		this.secret = secret;
		this.issuer = issuer;
		this.now = now;
	}

	static async open(config: ConsoleConfig, issuer = new URL(GOOGLE_ISSUER), now = Date.now): Promise<GoogleOAuth | undefined> {
		const redirectUri = googleCallback(config);
		const provider = config.oauth?.providers.google;
		if (!redirectUri || !provider) return undefined;
		const { clientId, secret } = await readClientCredentials(provider.clientCredentialsFile);
		return new GoogleOAuth(redirectUri, clientId, secret, issuer, now);
	}

	/** Bind sessions to the loaded client, not the credential path. Keep existing policy digests compatible. */
	sessionPolicy(config: ConsoleConfig, id: string): string | undefined {
		const emails = Object.hasOwn(config.users, id) ? config.users[id]?.emails : undefined;
		return emails?.length ? digest(JSON.stringify([this.clientId, this.redirectUri, [...emails].sort()])) : undefined;
	}

	matches(next: GoogleOAuth | undefined): boolean {
		return !!next && this.redirectUri === next.redirectUri && this.clientId === next.clientId && this.secret === next.secret;
	}

	private configuration(): Promise<oidc.Configuration> {
		// Only the programmatic test fixture can replace the fixed Google issuer.
		const execute = [oidc.enableNonRepudiationChecks];
		if (this.issuer.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(this.issuer.hostname)) {
			execute.unshift(oidc.allowInsecureRequests);
		}
		return this.provider ??= oidc.discovery(this.issuer, this.clientId, { id_token_signed_response_alg: "RS256" },
			oidc.ClientSecretPost(this.secret), { execute, timeout: 5 }).catch((error: unknown) => {
				this.provider = undefined;
				throw error;
			});
	}

	async start(previousTicket: string | undefined): Promise<{ ticket: string; url: string } | undefined> {
		const now = this.now();
		for (const [ticket, flow] of this.pending) if (flow.expiresAt <= now) this.pending.delete(ticket);
		if (previousTicket) this.pending.delete(previousTicket);
		if (this.pending.size >= LIMIT) return undefined;
		const ticket = oidc.randomState();
		const flow = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier(), expiresAt: now + GOOGLE_FLOW_SECONDS * 1000 };
		this.pending.set(ticket, flow);
		try {
			const provider = await this.configuration();
			const url = oidc.buildAuthorizationUrl(provider, {
				redirect_uri: this.redirectUri, scope: "openid email", response_type: "code", state: flow.state,
				nonce: flow.nonce, code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: "S256",
			});
			if (url.origin !== this.issuer.origin) throw new Error("Unexpected Google authorization origin");
			return { ticket, url: url.href };
		} catch (error) {
			this.pending.delete(ticket);
			throw error;
		}
	}

	/** Take a browser-bound attempt before any asynchronous work; even a failed exchange cannot be replayed. */
	take(ticket: string | undefined, search: string): (() => Promise<GoogleIdentity | undefined>) | undefined {
		if (!ticket || !RANDOM_TOKEN.test(ticket) || search.length > 8192) return undefined;
		const flow = this.pending.get(ticket);
		if (!flow) return undefined;
		const callback = new URL(this.redirectUri);
		callback.search = search;
		const states = callback.searchParams.getAll("state");
		if (flow.expiresAt <= this.now() || states.length !== 1 || states[0] !== flow.state) return undefined;
		this.pending.delete(ticket);
		return () => this.exchange(callback, flow);
	}

	private async exchange(callback: URL, flow: Flow): Promise<GoogleIdentity | undefined> {
		if (this.activeExchanges >= MAX_EXCHANGES) return undefined;
		this.activeExchanges++;
		try {
			const provider = await this.configuration();
			const tokens = await oidc.authorizationCodeGrant(provider, callback, {
				expectedState: flow.state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier,
			});
			const claims = tokens.claims();
			if (!claims || typeof claims.sub !== "string" || !claims.sub.length || claims.sub.length > 255 ||
				(claims.azp !== undefined && claims.azp !== this.clientId) ||
				(Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== this.clientId)) return undefined;
			const email = normalizeEmail(claims.email);
			// For other addresses, email_verified may describe a past verification only (the external mailbox can change hands).
			if (claims.email_verified !== true || !email || !(email.endsWith("@gmail.com") ||
				(typeof claims.hd === "string" && normalizeEmail(`workspace@${claims.hd}`)))) return undefined;
			return { email, subject: claims.sub, issuer: claims.iss };
		} finally {
			this.activeExchanges--;
		}
	}
}

/** Pins the first verified subject per allowed address, across restarts. Never store email addresses, subjects or tokens in cleartext. */
export class GoogleBindings {
	private entries = new Map<string, string>();
	private loaded = false;
	private writes = Promise.resolve();

	private readonly file: string;

	constructor(file: string) { this.file = file; }

	private async load(): Promise<void> {
		try {
			const raw: unknown = JSON.parse(await readFile(this.file, "utf8"));
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
			const entries = new Map<string, string>();
			for (const [key, value] of Object.entries(raw)) {
				if (!DIGEST.test(key) || typeof value !== "string" || !DIGEST.test(value)) throw new Error();
				entries.set(key, value);
			}
			this.entries = entries;
		} catch (error) {
			// Missing is a fresh installation; unreadable/corrupt must not silently re-enroll accounts.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Google OAuth binding state is unavailable");
		}
		this.loaded = true;
	}

	/** Serialize policy publication with first-subject commits, not with provider I/O. */
	serialize<T>(operation: () => Promise<T>): Promise<T> {
		const write = this.writes.then(operation);
		this.writes = write.then(() => undefined, () => undefined);
		return write;
	}

	bind(identity: GoogleIdentity, stillAllowed: () => boolean): Promise<boolean> {
		return this.serialize(async () => {
			if (!this.loaded) await this.load();
			if (!stillAllowed()) return false;
			const key = digest(identity.email);
			const subject = digest(JSON.stringify([identity.issuer, identity.subject]));
			const existing = this.entries.get(key);
			if (existing !== undefined) return existing === subject;
			const next = new Map(this.entries).set(key, subject);
			const temp = `${this.file}.${randomUUID()}.tmp`;
			try {
				await writeFile(temp, JSON.stringify(Object.fromEntries(next)), { mode: 0o600, flag: "wx" });
				await rename(temp, this.file);
				this.entries = next;
			} catch {
				await rm(temp, { force: true }).catch(() => undefined);
				throw new Error("Google OAuth binding state could not be saved");
			}
			return true;
		});
	}
}
