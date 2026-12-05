// Owner auth: one passphrase (OWNER_PASSPHRASE) for both the OAuth grant (/authorize, used by MCP
// clients) and the browser session (/signin, /signout, used by the dashboard and console).
// - Passphrase compare in constant time; failed attempts limited per IP (10 per 10 min, KV counter).
// - Form posts must be same-origin (Origin header, or Sec-Fetch-Site when Origin is absent).
// - Session cookie "<payload>.<HMAC-SHA256>" signed with a key derived from the passphrase, so
//   changing the passphrase signs everyone out and there is no second secret.
import { errorPage, simplePage } from "./layout";
import { authorizationErrorRedirect, type AuthRequest, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";

const SESSION = "__Host-oh_session";
const DAYS = 30;
const MAX_FAILS = 10;
const FAIL_WINDOW_S = 600;

export const isDemo = (env: Env) => env.DEMO_MODE === "1";
export const isLocal = (url: URL) => url.hostname === "localhost" || url.hostname === "127.0.0.1";
// LOCAL_NO_AUTH=1 skips auth only for requests whose host is localhost/127.0.0.1.
export const localBypass = (env: Env, url: URL) => env.LOCAL_NO_AUTH === "1" && isLocal(url);

const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const esc = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");

export function sameOrigin(request: Request) {
	const origin = request.headers.get("origin");
	if (origin) return origin === new URL(request.url).origin;
	return request.headers.get("sec-fetch-site") === "same-origin";
}

async function passphraseMatches(env: Env, given: string) {
	if (!env.OWNER_PASSPHRASE) return false;
	// Hash both sides first so the compare runs on equal lengths.
	const [a, b] = await Promise.all([
		crypto.subtle.digest("SHA-256", enc.encode(given)),
		crypto.subtle.digest("SHA-256", enc.encode(env.OWNER_PASSPHRASE)),
	]);
	return crypto.subtle.timingSafeEqual(a, b);
}

const clientIp = (request: Request) => request.headers.get("cf-connecting-ip") ?? "unknown";
const failKey = (request: Request) => `ratelimit:passphrase:${clientIp(request)}`;
async function tooManyFails(env: Env, request: Request) {
	return Number((await env.OAUTH_KV.get(failKey(request))) ?? 0) >= MAX_FAILS;
}
async function recordFail(env: Env, request: Request) {
	const n = Number((await env.OAUTH_KV.get(failKey(request))) ?? 0) + 1;
	await env.OAUTH_KV.put(failKey(request), String(n), { expirationTtl: FAIL_WINDOW_S });
}

// "ok", or the response to send (rate limited, not configured, wrong passphrase).
async function verify(env: Env, request: Request, given: string, page: (error: string, status: number) => Response) {
	if (await tooManyFails(env, request)) return page("Too many attempts. Wait 10 minutes and try again.", 429);
	if (!env.OWNER_PASSPHRASE) return page("OWNER_PASSPHRASE is not set on this server.", 500);
	if (!(await passphraseMatches(env, given))) {
		await recordFail(env, request);
		return page("Wrong passphrase.", 403);
	}
	return "ok" as const;
}

// --- Session cookie ---

async function sessionKey(env: Env) {
	// Derived key: HMAC-SHA256(passphrase, fixed label).
	const base = await crypto.subtle.importKey("raw", enc.encode(env.OWNER_PASSPHRASE ?? ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const raw = await crypto.subtle.sign("HMAC", base, enc.encode("open-health session key v1"));
	return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
const signed = (payload: string) => enc.encode(`oh_session.v1.${payload}`);

function cookie(request: Request, name: string) {
	for (const part of (request.headers.get("cookie") ?? "").split(";")) {
		const i = part.indexOf("=");
		if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
	}
	return null;
}
const setCookie = (value: string, maxAge: number) => `${SESSION}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

async function hasSession(env: Env, request: Request) {
	const raw = cookie(request, SESSION);
	if (!raw || !env.OWNER_PASSPHRASE) return false;
	const [payload, sig, extra] = raw.split(".");
	if (!payload || !sig || extra !== undefined) return false;
	try {
		if (!(await crypto.subtle.verify("HMAC", await sessionKey(env), unb64url(sig), signed(payload)))) return false;
		const { e } = JSON.parse(new TextDecoder().decode(unb64url(payload)));
		return typeof e === "number" && e * 1000 > Date.now();
	} catch {
		return false;
	}
}

// True when this request may act as the owner: demo mode, local bypass, or a valid session.
export async function isOwner(env: Env, request: Request) {
	return isDemo(env) || localBypass(env, new URL(request.url)) || (await hasSession(env, request));
}

// --- Pages ---

export const noStore = { "cache-control": "private, no-store", "x-robots-tag": "noindex" };
// Every HTML page: never shown inside a frame (clickjacking of the passphrase and consent forms).
export const noFrame = { "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" };
export function html(body: string, status = 200, headers: Record<string, string> = {}, title = "open-health") {
	return simplePage(title, body, status, headers);
}

// Form posts back to the same URL (action omitted), so /authorize keeps its query string.
// The error sits right under the field and is tied to it (aria-describedby, aria-invalid).
// o.before: HTML between the note and the field (the consent rows); o.deny: a secondary Deny button that skips the
// passphrase (formnovalidate) and posts decision=deny.
function passphraseForm(title: string, note: string, button: string, error = "", status = 200, o: { before?: string; deny?: boolean } = {}) {
	const err = error ? ` aria-invalid="true" aria-describedby="pp-err"` : "";
	const submit = `<button class="btn" type="submit"${o.deny ? ' name="decision" value="allow"' : ""}>${esc(button)}</button>`;
	return html(`<form class="c" method="post"><h1>${esc(title)}</h1>
<p class="m">${esc(note)}</p>${o.before ?? ""}
<div class="f"><label for="pp">Passphrase</label>
<input id="pp" type="password" name="passphrase" autocomplete="current-password" required autofocus${err}>
${error ? `<p class="fe" id="pp-err" role="alert">${esc(error)}</p>` : ""}</div>
${o.deny ? `<div class="acts">${submit}<button class="btn sec" type="submit" name="decision" value="deny" formnovalidate>Deny</button></div>` : submit}</form>`, status, {}, title);
}

// --- /authorize (OAuth grant for MCP clients) ---

type ProviderEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

async function grant(env: ProviderEnv, req: AuthRequest) {
	const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
		request: req,
		userId: "owner",
		metadata: { label: "owner" },
		scope: req.scope,
		props: { owner: true },
	});
	return new Response(null, { status: 302, headers: { location: redirectTo, ...noStore } });
}

async function authorize(request: Request, env: ProviderEnv) {
	let req: AuthRequest;
	try {
		req = await env.OAUTH_PROVIDER.parseAuthRequest(request);
	} catch (e: any) {
		return errorPage(400, `This sign-in link from your AI app is not valid (${e?.message ?? "error"}). Start the connection again from the app.`);
	}
	if (isDemo(env)) return grant(env, req);

	const client = await env.OAUTH_PROVIDER.lookupClient(req.clientId);
	const name = client?.clientName || "An app";
	// The name is self-chosen by the client; the redirect host is where the grant really goes.
	let host = req.redirectUri;
	try { host = new URL(req.redirectUri).host || req.redirectUri; } catch {}
	// Consent component: what asks, where the access goes, what it allows, as labelled rows; then Allow or Deny.
	const rows = `<dl class="kv"><div><dt>App (the name it gave itself)</dt><dd>${esc(name)}</dd></div><div><dt>Access is sent to</dt><dd>${esc(host)}</dd></div><div><dt>It can</dt><dd>Read and write your health data</dd></div></dl>`;
	const page = (error = "", status = 200) =>
		passphraseForm("Connect to open-health", "Allow only if you started this connection and recognise the address.", "Allow", error, status, { before: rows, deny: true });

	if (request.method === "GET") return page();
	if (request.method !== "POST") return errorPage(405);
	if (!sameOrigin(request)) return errorPage(403, "Forbidden: cross-site form post.");
	const form = await request.formData();
	// Deny (OAuth 2.1 / RFC 6749 4.1.2.1): back to the client's registered redirect URI with error=access_denied and its state.
	if (form.get("decision") === "deny") {
		return new Response(null, { status: 302, headers: { location: authorizationErrorRedirect(req, "access_denied"), ...noStore } });
	}
	const ok = await verify(env, request, String(form.get("passphrase") ?? ""), page);
	if (ok !== "ok") return ok;
	return grant(env, req);
}

// 404: a styled page for browsers, plain text for API clients.
export const notFound = (request: Request) =>
	(request.headers.get("accept") ?? "").includes("text/html") ? errorPage(404) : new Response("Not found", { status: 404, headers: noStore });

// The OAuth provider's defaultHandler: everything that is not /mcp or a provider endpoint.
export const defaultHandler = {
	async fetch(request: Request, env: ProviderEnv) {
		const url = new URL(request.url);
		if (url.pathname === "/authorize") return authorize(request, env);
		return notFound(request);
	},
};

// --- /signin and /signout (browser session) ---

// Where sign-in returns to: ?next= names an owner page from a fixed list (never a free URL: no open redirect).
const NEXT: Record<string, string> = { console: "/console", settings: "/settings", export: "/settings" };
const nextPage = (request: Request) => NEXT[new URL(request.url).searchParams.get("next") ?? ""] ?? "/";
// The redirect for a signed-out request to an owner page.
export const toSignin = (url: URL, next?: string) =>
	new Response(null, { status: 302, headers: { location: `${url.origin}/signin${next ? `?next=${next}` : ""}`, ...noStore } });

export async function signin(request: Request, env: Env) {
	const page = (error = "", status = 200) => passphraseForm("Sign in", "Enter your open-health passphrase.", "Sign in", error, status);
	if (isDemo(env)) return new Response(null, { status: 302, headers: { location: nextPage(request), ...noStore } });
	if (request.method === "GET") return page();
	if (request.method !== "POST") return errorPage(405);
	if (!sameOrigin(request)) return errorPage(403, "Forbidden: cross-site form post.");
	const form = await request.formData();
	const ok = await verify(env, request, String(form.get("passphrase") ?? ""), page);
	if (ok !== "ok") return ok;
	const payload = b64url(enc.encode(JSON.stringify({ e: Math.floor(Date.now() / 1000) + DAYS * 86400 })));
	const sig = b64url(await crypto.subtle.sign("HMAC", await sessionKey(env), signed(payload)));
	return new Response(null, { status: 303, headers: { location: nextPage(request), "set-cookie": setCookie(`${payload}.${sig}`, DAYS * 86400), ...noStore } });
}

// GET shows a button; only a same-origin POST clears the session (no sign-out by link or image).
export function signout(request: Request) {
	if (request.method === "GET") {
		return html(`<form class="c" method="post"><h1>Sign out?</h1><p class="m">You will need your passphrase to sign in again.</p><div class="acts"><button class="btn" type="submit">Sign out</button><a class="btn sec" href="/">Cancel</a></div></form>`, 200, {}, "Sign out");
	}
	if (request.method !== "POST") return errorPage(405);
	if (!sameOrigin(request)) return errorPage(403, "Forbidden: sign out with the button.");
	return new Response(null, { status: 303, headers: { location: "/signin", "set-cookie": setCookie("", 0), ...noStore } });
}
