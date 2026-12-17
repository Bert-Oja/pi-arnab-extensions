import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export const GOOGLE_FIXTURE_CLIENT = "fixture.apps.googleusercontent.com";
export const GOOGLE_FIXTURE_SECRET = "fixture-not-a-real-client-secret";
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export async function fakeGoogle() {
	const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const badKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const codes = new Map<string, URLSearchParams>();
	let nextCode = 0;
	let issuer = "";
	const controls = {
		clientId: GOOGLE_FIXTURE_CLIENT,
		clientSecret: GOOGLE_FIXTURE_SECRET,
		claims: {} as Record<string, unknown>,
		badSignature: false,
		badVerifier: false,
		tokenRequests: 0,
		beforeToken: undefined as (() => Promise<void>) | undefined,
	};
	const grant = (authorizing: URL): URL => {
		const auth = authorizing.searchParams;
		const code = `grant-${++nextCode}`;
		codes.set(code, auth);
		const callback = new URL(auth.get("redirect_uri")!);
		callback.searchParams.set("code", code);
		callback.searchParams.set("state", auth.get("state")!);
		return callback;
	};
	const server = createServer((req, res) => {
		const json = (data: unknown, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
		const url = new URL(req.url!, issuer);
		if (url.pathname === "/.well-known/openid-configuration") return json({
			issuer, jwks_uri: `${issuer}/keys`, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
			response_types_supported: ["code"], id_token_signing_alg_values_supported: ["RS256"],
			code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post"],
		});
		if (url.pathname === "/keys") return json({ keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "fixture", use: "sig", alg: "RS256" }] });
		if (url.pathname === "/authorize") {
			// Split navigation across two sites so SameSite is actually exercised by browser tests.
			return res.writeHead(200, { "Content-Type": "text/html" }).end(`<title>Test identity provider</title><a id="approve" href="${grant(url).href.replaceAll("&", "&amp;")}">Approve test sign-in</a>`);
		}
		if (url.pathname !== "/token" || req.method !== "POST") return json({}, 404);
		controls.tokenRequests++;
		const chunks: Buffer[] = [];
		req.on("data", (part: Buffer) => chunks.push(part));
		req.on("end", () => void (async () => {
			const body = new URLSearchParams(Buffer.concat(chunks).toString());
			const code = body.get("code") ?? "";
			const auth = codes.get(code);
			codes.delete(code);
			if (!auth || body.get("client_secret") !== controls.clientSecret || body.get("client_id") !== controls.clientId ||
				auth.get("client_id") !== controls.clientId ||
				body.get("grant_type") !== "authorization_code" || auth.get("redirect_uri") !== body.get("redirect_uri") ||
				!body.get("code_verifier") || auth.get("code_challenge_method") !== "S256" || controls.badVerifier ||
				auth.get("code_challenge") !== createHash("sha256").update(body.get("code_verifier")!).digest("base64url")) {
				return json({ error: "invalid_grant" }, 400);
			}
			await controls.beforeToken?.();
			const now = Math.floor(Date.now() / 1000);
			const payload = { iss: issuer, aud: controls.clientId, sub: "fixture-subject", nonce: auth.get("nonce"), iat: now, exp: now + 300,
				email: "MEMBER@EXAMPLE.ORG", email_verified: true, hd: "example.org", ...controls.claims };
			const unsigned = `${b64({ alg: "RS256", kid: "fixture" })}.${b64(payload)}`;
			const signature = sign("RSA-SHA256", Buffer.from(unsigned), controls.badSignature ? badKey.privateKey : key.privateKey).toString("base64url");
			return json({ token_type: "Bearer", access_token: "fixture-not-a-real-access-token", id_token: `${unsigned}.${signature}` });
		})().catch(() => json({ error: "server_error" }, 500)));
	});
	// Node and Chromium can resolve localhost to either loopback family.
	await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "::1", () => resolve()));
	issuer = `http://[::1]:${(server.address() as AddressInfo).port}`;
	return { issuer: new URL(issuer), controls, grant, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
