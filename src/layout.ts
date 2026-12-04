// The design system shared by every HTML page (dashboard, console, settings, sign-in, consent, sign-out, errors):
// colour and type tokens, the base page style, the one button style, the one disclosure (<summary>) style with a
// chevron that turns when open, card titles, and the app header.
// Dark only, by design (GOAL.md, 2026-12-04).
import { esc, noFrame, noStore } from "./auth";

// The app icon (served at /favicon.svg and /favicon.ico): the header's ring logo.
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="27" fill="#23272e" stroke="#ff5c70" stroke-width="6"/><text x="32" y="41" font-family="system-ui,sans-serif" font-size="24" font-weight="700" fill="#f1f2f4" text-anchor="middle">oh</text></svg>`;
export const FAVICON_LINK = `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`;

// Tokens. Text sizes: 12 (meta), 13 (body small), 14 (body), 18 (card heading), 24/28 (page heading), 26 (big number).
// --primary with --on-primary text is 6.1:1; --muted on --surface is 5.9:1.
export const TOKENS_CSS = `:root{color-scheme:dark;
--bg:#121418;--panel:#1a1d22;--side:#16181c;--surface:#23272e;--surface-2:#1d2026;--raised:#2f343c;--line:#2c3038;--line-strong:#3a404a;
--text:#f1f2f4;--text-2:#c9ced6;--muted:#9aa1ab;
--primary:#ff5c70;--primary-hover:#ff7385;--on-primary:#121418;--link:#ff8f9c;--focus:#6c8cff;
--ok:#3ecf8e;--warn:#f2b84b;--bad:#ef6f8c;--err:#ff8a94;
--font:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
--tap:44px}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--text);font-family:var(--font);font-size:14px;line-height:1.4}
a{color:var(--link)}
.btn{border:0;border-radius:12px;min-height:var(--tap);padding:0 22px;background:var(--primary);color:var(--on-primary);font:inherit;font-weight:700;cursor:pointer;display:inline-grid;place-items:center;text-decoration:none}
.btn:hover{background:var(--primary-hover)}.btn.sec{background:var(--raised);color:var(--text)}.btn.sec:hover{background:#383e47}
.btn:disabled{opacity:.5;cursor:default}
.ct{margin:0;font-family:var(--font);font-size:14px;font-weight:600;color:var(--muted);letter-spacing:0;text-transform:none}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:10px;min-height:var(--tap);font-size:13px;font-weight:600;border-radius:8px}
summary::-webkit-details-marker{display:none}
summary::before{content:"";flex:none;width:7px;height:7px;margin:0 3px;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:rotate(-45deg);transition:transform .15s}
details[open]>summary::before{transform:rotate(45deg)}summary:hover::before{border-color:var(--text)}
@media (prefers-reduced-motion:reduce){summary::before{transition:none}}`;

// Time zone prompt (dashboard and settings, owner only, while no time zone was ever saved): proposes the browser's
// zone with one tap; never changes anything by itself. Hidden unless the script finds a zone other than UTC.
// back: where the save redirects ("/" stays on the dashboard).
export function tzPrompt(units: string, back: "/" | "/settings") {
	return `<form method="post" action="/settings" class="tzp" id="tzp" hidden><input type="hidden" name="action" value="save"><input type="hidden" name="units" value="${esc(units)}"><input type="hidden" name="back" value="${back}">
<span><strong>Check your time zone.</strong> It is set to UTC; this device says <strong id="tzp-z"></strong>. Times and "today" follow the saved zone.</span>
<div class="tzb"><button class="btn" type="submit" name="timezone" id="tzp-use">Use this time zone</button><button class="btn sec" type="submit" name="timezone" value="UTC">Keep UTC</button></div></form>
<script>(function(){var z;try{z=Intl.DateTimeFormat().resolvedOptions().timeZone}catch(e){}if(!z||z==="UTC"||z==="Etc/UTC")return;document.getElementById("tzp-z").textContent=z;document.getElementById("tzp-use").value=z;document.getElementById("tzp").hidden=false})();</script>`;
}
export const TZ_CSS = `.tzp{display:flex;flex-direction:column;gap:10px;background:rgba(108,140,255,.10);border:1px solid rgba(108,140,255,.4);border-radius:14px;padding:12px 14px;font-size:13px}
.tzp strong{overflow-wrap:anywhere}.tzb{display:flex;gap:10px;flex-wrap:wrap}`;

export type Page = "dashboard" | "console" | "settings";
const PAGES: [Page, string, string][] = [["dashboard", "/", "Dashboard"], ["console", "/console", "Console"], ["settings", "/settings", "Settings"]];

export const BRAND = `<a class="brand" href="/"><span class="logo" aria-hidden="true">oh</span><span><span class="bn">open-health</span><span class="bs">Your health log</span></span></a>`;

// The header of the owner pages. current null: no page highlighted (error pages).
// signOut: a session exists to end (not demo, not the local no-auth bypass).
export function topbar(current: Page | null, o: { demo: boolean; signOut: boolean }) {
	const links = PAGES.map(([k, href, label]) => `<a href="${href}"${k === current ? ' aria-current="page"' : ""}>${label}</a>`).join("");
	const demo = o.demo ? `<div class="demo" role="note"><strong>Demo: fake data.</strong> Generated sample data; it resets daily. No sign-in needed.</div>` : "";
	return `${demo}<header class="tb">${BRAND}
<nav class="pages" aria-label="Pages">${links}</nav>${o.signOut ? `<a class="so" href="/signout">Sign out</a>` : ""}</header>`;
}

// Included in every page's <style> (after TOKENS_CSS).
export const TOPBAR_CSS = `.demo{background:#3a2a10;color:#f8dca6;text-align:center;padding:8px 16px;font-size:13px}
.tb{max-width:1440px;margin:0 auto;padding:18px 16px 0;display:flex;align-items:center;gap:12px 20px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:12px;color:var(--text);text-decoration:none}
.logo{width:40px;height:40px;border-radius:50%;border:3px solid var(--primary);display:grid;place-items:center;font-weight:700;background:var(--surface);flex:none}
.bn{display:block;font-size:17px;font-weight:700}.bs{display:block;font-size:12px;color:var(--muted)}
.pages{display:inline-flex;background:var(--side);border-radius:14px;padding:4px;gap:2px;margin-left:auto}
.pages a{border-radius:10px;padding:0 14px;min-height:var(--tap);display:grid;place-items:center;color:var(--muted);font-size:13px;font-weight:600;text-decoration:none}
.pages a[aria-current]{background:var(--raised);color:var(--text)}
.so{font-size:13px;color:var(--muted);min-height:var(--tap);display:inline-grid;place-items:center;padding:0 4px}
@media (max-width:640px){.tb{padding:14px 16px 0}.pages{margin-left:0;width:100%;order:2}.pages a{flex:1;padding:0 6px}.so{margin-left:auto}.tb .brand{flex:1}}`;

// A small centred page (sign-in, consent, sign-out, errors): the brand, then one card.
const SIMPLE_CSS = `${TOKENS_CSS}
.sp{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:24px 16px}
.c{background:var(--surface);border-radius:22px;padding:28px;display:flex;flex-direction:column;gap:14px;width:100%;max-width:400px}
.c h1{margin:0;font-size:24px;font-weight:700;letter-spacing:-.01em}
.m{color:var(--muted);font-size:14px;margin:0}
.f{display:flex;flex-direction:column;gap:6px}.f label{font-size:14px;font-weight:600}
input{min-height:var(--tap);border-radius:10px;border:1px solid var(--line-strong);background:#16191e;color:inherit;padding:0 12px;font:inherit}
input[aria-invalid=true]{border-color:var(--err)}
.fe{color:var(--err);font-size:13px;margin:0}
.acts{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.acts .btn{flex:1 1 auto}
.c a.lk{color:var(--muted);min-height:var(--tap);display:inline-grid;place-items:center}
.brand{display:flex;align-items:center;gap:12px;color:var(--text);text-decoration:none}
.logo{width:40px;height:40px;border-radius:50%;border:3px solid var(--primary);display:grid;place-items:center;font-weight:700;background:var(--surface)}
.bn{display:block;font-size:17px;font-weight:700}.bs{display:block;font-size:12px;color:var(--muted)}`;

export function simplePage(title: string, body: string, status = 200, headers: Record<string, string> = {}) {
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · open-health</title><meta name="color-scheme" content="dark">${FAVICON_LINK}<meta name="robots" content="noindex"><style>${SIMPLE_CSS}</style></head><body><div class="sp">${BRAND}${body}</div></body></html>`,
		{ status, headers: { "content-type": "text/html; charset=utf-8", ...noStore, ...noFrame, ...headers } },
	);
}

// A styled HTML error page: the app header, a heading, a short message and a link home.
const ERRORS: Record<number, [string, string]> = {
	400: ["Something is wrong with that link", "The request could not be read. Go back and try again."],
	401: ["Sign in needed", "Sign in to see this page."],
	403: ["Not allowed", "This request was refused."],
	404: ["Page not found", "There is no page at this address. Check the link, or go to the dashboard."],
	405: ["Not allowed", "This page does not accept that kind of request."],
};
export function errorPage(status: number, message?: string, headers: Record<string, string> = {}) {
	const [h, m] = ERRORS[status] ?? ["Something went wrong", "Try again in a moment."];
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(h)} · open-health</title><meta name="color-scheme" content="dark">${FAVICON_LINK}<meta name="robots" content="noindex"><style>${TOKENS_CSS}
${TOPBAR_CSS}
.ep{max-width:560px;margin:12vh auto 0;padding:0 16px}.ep .c{background:var(--surface);border-radius:22px;padding:28px;display:flex;flex-direction:column;gap:14px;align-items:flex-start}
.ep h1{margin:0;font-size:24px;font-weight:700}.ep p{margin:0;color:var(--muted)}.code{font-size:12px;color:var(--muted)}</style></head>
<body>${topbar(null, { demo: false, signOut: false })}<main class="ep"><div class="c"><span class="code">Error ${status}</span><h1>${esc(h)}</h1><p>${esc(message ?? m)}</p><a class="btn" href="/">Go to the dashboard</a></div></main></body></html>`,
		{ status, headers: { "content-type": "text/html; charset=utf-8", ...noStore, ...noFrame, ...headers } },
	);
}
