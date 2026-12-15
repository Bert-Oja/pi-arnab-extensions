import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as oidc from "openid-client";

import { ConfigError, normalizeEmail, type ConsoleConfig } from "../config.ts";

const GOOGLE_ISSUER = "https://accounts.google.com";
export const GOOGLE_FLOW_SECONDS = 300;
const LIMIT = 128;
const MAX_EXCHANGES = 16;
const RANDOM_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function googleCallback(config: ConsoleConfig): string | undefined {
	const { basePath, publicUrl } = config.server;
	return config.oauth && publicUrl ? `${publicUrl}${basePath === "/" ? "" : basePath}/auth/callback/google` : undefined;
}

/** Invalidates Google sessions on an enrollment change even across hub restarts. Legacy password sessions have no such tag. */
export function googleSessionPolicy(config: ConsoleConfig, id: string): string | undefined {
	const provider = config.oauth?.providers.google;
	const callback = googleCallback(config);
	const emails = config.users[id]?.emails;
	return provider && callback && emails?.length ? digest(JSON.stringify([provider.clientId, callback, [...emails].sort()])) : undefined;
}

async function readClientSecret(file: string): Promise<string> {
	try {
		const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = await handle.stat();
			if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > 4096) throw new Error();
			const buf = Buffer.alloc(4097);
			const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
			const secret = buf.subarray(0, bytesRead).toString("utf8").trim();
			if (bytesRead > 4096 || !/^[\x21-\x7e]+$/.test(secret)) throw new Error();
			return secret;
		} finally {
			await handle.close();
		}
	} catch {
		throw new ConfigError("Google OAuth client secret must be a readable owner-only regular file containing just the secret");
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
		return new GoogleOAuth(redirectUri, provider.clientId, await readClientSecret(provider.clientSecretFile), issuer, now);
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
