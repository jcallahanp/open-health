// Owner auth: one passphrase (OWNER_PASSPHRASE) for both the OAuth grant (/authorize, used by MCP
// clients) and the browser session (/signin, /signout, used by the dashboard and console).
// - Passphrase compare in constant time; failed attempts limited per IP (10 per 10 min, KV counter).
// - Form posts must be same-origin (Origin header, or Sec-Fetch-Site when Origin is absent).
// - Session cookie "<payload>.<HMAC-SHA256>" signed with a key derived from the passphrase, so
//   changing the passphrase signs everyone out and there is no second secret.
import { FAVICON_LINK } from "./layout";
import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";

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
const STYLE = `<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#121418;color:#f1f2f4;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.c{background:#23272e;border-radius:18px;padding:28px;display:flex;flex-direction:column;gap:14px;max-width:360px;margin:16px}
input{height:44px;border-radius:10px;border:1px solid #3a404a;background:#16191e;color:inherit;padding:0 12px;font:inherit}
button{border:0;border-radius:10px;height:44px;padding:0 18px;background:#4f8cff;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.e{color:#ff7a85}.m{color:#9aa1ab;font-size:14px}a{color:#9aa1ab}</style>`;

export function html(body: string, status = 200, headers: Record<string, string> = {}) {
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>open-health</title><meta name="color-scheme" content="dark">${FAVICON_LINK}${STYLE}</head><body>${body}</body></html>`,
		{ status, headers: { "content-type": "text/html; charset=utf-8", ...noStore, ...noFrame, ...headers } },
	);
}

// Form posts back to the same URL (action omitted), so /authorize keeps its query string.
function passphraseForm(title: string, note: string, button: string, error = "", status = 200) {
	return html(`<form class="c" method="post"><div style="font-size:20px;font-weight:700">${esc(title)}</div>
<div class="m">${esc(note)}</div>${error ? `<div class="e">${esc(error)}</div>` : ""}
<input type="password" name="passphrase" placeholder="Passphrase" autocomplete="current-password" required autofocus>
<button type="submit">${esc(button)}</button></form>`, status);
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
		return new Response(`Invalid authorization request: ${e?.message ?? "error"}`, { status: 400, headers: noStore });
	}
	if (isDemo(env)) return grant(env, req);

	const client = await env.OAUTH_PROVIDER.lookupClient(req.clientId);
	const name = client?.clientName || "An app";
	// The name is self-chosen by the client; the redirect host is where the grant really goes.
	let host = req.redirectUri;
	try { host = new URL(req.redirectUri).host || req.redirectUri; } catch {}
	const page = (error = "", status = 200) =>
		passphraseForm("Connect to open-health", `"${name}" wants to read and write your health data. Access will be sent to ${host}. Allow only if you recognise that address. Enter your passphrase to allow it.`, "Allow", error, status);

	if (request.method === "GET") return page();
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	if (!sameOrigin(request)) return new Response("Forbidden: cross-site form post.", { status: 403, headers: noStore });
	const form = await request.formData();
	const ok = await verify(env, request, String(form.get("passphrase") ?? ""), page);
	if (ok !== "ok") return ok;
	return grant(env, req);
}

// The OAuth provider's defaultHandler: everything that is not /mcp or a provider endpoint.
export const defaultHandler = {
	async fetch(request: Request, env: ProviderEnv) {
		const url = new URL(request.url);
		if (url.pathname === "/authorize") return authorize(request, env);
		return new Response("Not found", { status: 404 });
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
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	if (!sameOrigin(request)) return new Response("Forbidden: cross-site form post.", { status: 403, headers: noStore });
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
		return html(`<form class="c" method="post"><div style="font-size:20px;font-weight:700">Sign out?</div><button type="submit">Sign out</button><a href="/">Back</a></form>`);
	}
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	if (!sameOrigin(request)) return new Response("Forbidden: sign out with the button.", { status: 403, headers: noStore });
	return new Response(null, { status: 303, headers: { location: "/signin", "set-cookie": setCookie("", 0), ...noStore } });
}
