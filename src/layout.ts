// The design system shared by every HTML page (dashboard, console, settings, sign-in, consent, sign-out, errors), as
// described in docs/design-system.md: the tokens (colour, type, spacing, radius), the base page style and every shared
// component (BASE_CSS), the app header, the simple page and the error page. Pages add layout only, with tokens only.
// Dark only, by design (GOAL.md, 2026-12-04).
import { esc, noFrame, noStore } from "./auth";

// The app icon (served at /favicon.svg and /favicon.ico): the header's ring logo.
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="27" fill="#23272e" stroke="#ff5c70" stroke-width="6"/><text x="32" y="41" font-family="system-ui,sans-serif" font-size="24" font-weight="700" fill="#f1f2f4" text-anchor="middle">oh</text></svg>`;
export const FAVICON_LINK = `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`;

// Tokens: the only colours, type sizes, spacing steps and radii any page may use (docs/design-system.md).
// checks/values.mjs --strict (checks/run.sh "uifix") fails on any other px/hex/rgba value in src/.
// Exceptions: 0, 1px hairlines, 2px, 100%, and SVG geometry (viewBox units).
// --primary with --on-primary text is 6.1:1; --muted on --surface is 5.9:1.
export const TOKENS_CSS = `:root{color-scheme:dark;
--bg:#121418;--panel:#1a1d22;--side:#16181c;--surface:#23272e;--surface-2:#1d2026;--raised:#2f343c;--raised-hover:#383e47;
--line:#2c3038;--line-strong:#3a404a;--track:#31363e;--off:#2a2e35;
--text:#f1f2f4;--text-2:#c9ced6;--muted:#9aa1ab;
--primary:#ff5c70;--primary-hover:#ff7385;--on-primary:#121418;--link:#ff8f9c;--focus:#6c8cff;
--ok:#3ecf8e;--warn:#f2b84b;--bad:#ef6f8c;--err:#ff8a94;--info:#6c8cff;--info-text:#9db3ff;
--purple:#b48cff;--sand:#e9c9a6;--grey:#4a505a;--awake:#59606b;
--ok-bg:rgba(62,207,142,.12);--warn-bg:rgba(242,184,75,.12);--bad-bg:rgba(239,111,140,.14);--info-bg:rgba(108,140,255,.12);
--ok-line:rgba(62,207,142,.35);--warn-line:rgba(242,184,75,.4);--bad-line:rgba(239,111,140,.5);--info-line:rgba(108,140,255,.4);
--demo-bg:#3a2a10;--demo-text:#f8dca6;
--font:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
--t-xs:12px;--t-sm:13px;--t-md:14px;--t-lg:18px;--t-fig-sm:20px;--t-fig:26px;--t-xl:clamp(24px,4vw,28px);
--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:20px;--s6:24px;--s7:32px;--s8:48px;
--r-sm:8px;--r:14px;--r-lg:22px;--r-pill:999px;
--max:1440px;--gutter:var(--s4);--tap:44px;--measure:75ch}`;

// Base page style and the shared components. Every page includes it right after TOKENS_CSS; pages add only layout.
// One definition per kind of content: button, page head, card (+ title, note, caption), figure, meter, chart, pill,
// empty state, list row, field (+ field error), callout, value-with-copy, key-value rows (consent).
export const BASE_CSS = `*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--text);font-family:var(--font);font-size:var(--t-md);line-height:1.4}
h1,h2,h3,p,figure,dl,dd{margin:0}ul,ol{margin:0;padding:0;list-style:none}
a{color:var(--link)}.num{font-variant-numeric:tabular-nums}.nw{white-space:nowrap}
code,.mono{font-family:var(--mono);font-size:var(--t-xs)}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.btn{border:0;border-radius:var(--r-sm);min-height:var(--tap);padding:0 var(--s5);background:var(--primary);color:var(--on-primary);font:inherit;font-weight:700;cursor:pointer;display:inline-grid;place-items:center;text-decoration:none}
.btn:hover{background:var(--primary-hover)}.btn.sec{background:var(--raised);color:var(--text)}.btn.sec:hover{background:var(--raised-hover)}
.btn.sm{font-size:var(--t-sm);font-weight:600;padding:0 var(--s3)}
.btn:disabled{opacity:.5;cursor:default}
summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:var(--s2);min-height:var(--tap);font-size:var(--t-sm);font-weight:600;border-radius:var(--r-sm);color:var(--text-2)}
summary::-webkit-details-marker{display:none}
summary::before{content:"";flex:none;width:7px;height:7px;margin:0 var(--s1);border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:rotate(-45deg);transition:transform .15s}
details[open]>summary::before{transform:rotate(45deg)}summary:hover::before{border-color:var(--text)}
@media (prefers-reduced-motion:reduce){summary::before{transition:none}}
.wrap{max-width:var(--max);margin:0 auto;padding:var(--s4) var(--gutter) var(--s8);display:flex;flex-direction:column;gap:var(--s4)}
.pt{font-size:var(--t-xl);font-weight:700;letter-spacing:-.01em}.sub{font-size:var(--t-sm);color:var(--muted);margin-top:var(--s1)}
.card{background:var(--surface);border-radius:var(--r-lg);padding:var(--s5);display:flex;flex-direction:column;gap:var(--s3);min-width:0}
.hd{display:flex;justify-content:space-between;align-items:baseline;gap:var(--s1) var(--s3);flex-wrap:wrap}
.ct{font-size:var(--t-md);font-weight:600;color:var(--text)}
.note,.k{font-size:var(--t-xs);color:var(--muted)}
.txt{font-size:var(--t-sm);color:var(--text-2);max-width:var(--measure)}
.st{min-width:0}.st .s{font-size:var(--t-xs);color:var(--muted);margin-top:2px}
.v{font-size:var(--t-fig);font-weight:700;display:flex;flex-wrap:wrap;align-items:baseline;column-gap:var(--s1);min-width:0}.v.sm{font-size:var(--t-fig-sm)}
.v .n{white-space:nowrap}.v small{font-size:var(--t-xs);font-weight:500;color:var(--muted);white-space:nowrap}
.up{color:var(--ok)}.down{color:var(--warn)}
.k-ok{--c:var(--ok)}.k-warn{--c:var(--warn)}.k-bad{--c:var(--bad)}.k-info{--c:var(--info)}.k-purple{--c:var(--purple)}.k-sand{--c:var(--sand)}
.k-grey{--c:var(--grey)}.k-awake{--c:var(--awake)}.k-primary{--c:var(--primary)}.k-track{--c:var(--track)}.k-muted{--c:var(--muted)}
.bar{display:block;height:8px;border-radius:var(--r-pill);background:var(--track);overflow:hidden}.bar>span{display:block;height:100%;border-radius:var(--r-pill);background:var(--c)}
.sw{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:var(--s1);background:var(--c)}
.chart{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:var(--s2);row-gap:var(--s1)}
.chart>.k{grid-column:1/-1}.ch{width:100%;display:block;overflow:visible}
.ya{display:flex;flex-direction:column;justify-content:space-between;font-size:var(--t-xs);color:var(--muted);line-height:1;text-align:left}
.xa{display:flex;justify-content:space-between;gap:var(--s2);font-size:var(--t-xs);color:var(--muted)}
.ch rect{fill:var(--c)}.ch .ln{fill:none;stroke:var(--c);stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round}
.ch .gl{fill:none;stroke:var(--text);stroke-opacity:.7;stroke-dasharray:4 4}.ch .base{stroke:var(--line-strong)}.ch .band{fill:var(--ok-bg)}
.ch .zero{fill:none;stroke:var(--muted);stroke-width:1.5}
.pill{font-size:var(--t-xs);font-weight:600;border-radius:var(--r-pill);padding:2px var(--s2);white-space:nowrap;flex:none}
.pill.ok{color:var(--ok);background:var(--ok-bg)}.pill.warn{color:var(--warn);background:var(--warn-bg)}.pill.bad{color:var(--bad);background:var(--bad-bg)}
.pill.info{color:var(--info-text);background:var(--info-bg)}.pill.off{color:var(--muted);background:var(--off)}.pill.crisis{color:var(--on-primary);background:var(--bad)}
.empty{font-size:var(--t-sm);color:var(--muted);background:var(--surface-2);border-radius:var(--r);padding:var(--s3) var(--s4)}
.list li{display:flex;align-items:center;gap:var(--s3);padding:var(--s2) 0;border-top:1px solid var(--line);font-size:var(--t-sm)}
.list .lt{color:var(--muted);flex:none;min-width:58px;white-space:nowrap}.list .ln{flex:1 1 auto;min-width:min(9em,40%);overflow-wrap:break-word}
.list .lv,.list .lp{color:var(--muted);flex:0 1 auto;text-align:right}
.clamp{overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.f{display:flex;flex-direction:column;gap:var(--s1);border:0;padding:0;margin:0;min-width:0}.f>label,.f>.lbl,.f>legend{font-size:var(--t-md);font-weight:600;padding:0}
input:not([type=checkbox]):not([type=radio]),select,textarea{min-height:var(--tap);width:100%;border-radius:var(--r-sm);border:1px solid var(--line-strong);background:var(--surface-2);color:inherit;padding:0 var(--s3);font:inherit}
textarea{padding:var(--s2) var(--s3);font-family:var(--mono);font-size:var(--t-xs);min-height:96px;resize:vertical}
[aria-invalid=true]{border-color:var(--err)!important}.fe{color:var(--err);font-size:var(--t-sm);margin:0}.fe:empty{display:none}
.callout,.tzp{display:flex;flex-direction:column;gap:var(--s2);border:1px solid var(--line);border-radius:var(--r);padding:var(--s3) var(--s4);font-size:var(--t-sm)}
.callout.info,.tzp{background:var(--info-bg);border-color:var(--info-line)}.callout.warn{background:var(--warn-bg);border-color:var(--warn-line);color:var(--demo-text)}
.callout.ok{background:var(--ok-bg);border-color:var(--ok-line)}.callout.bad{background:var(--bad-bg);border-color:var(--bad-line);color:var(--bad)}
.val{display:flex;align-items:center;gap:var(--s2);background:var(--surface-2);border-radius:var(--r-sm);padding:var(--s1) var(--s1) var(--s1) var(--s3);min-width:0}
.val code{flex:1;min-width:0;overflow-wrap:anywhere;color:var(--text)}
.cp{border:0;background:var(--raised);color:var(--text-2);border-radius:var(--r-sm);min-height:var(--tap);min-width:var(--tap);padding:0 var(--s3);font:inherit;font-size:var(--t-xs);cursor:pointer;flex:none}
.kv{display:flex;flex-direction:column;background:var(--surface-2);border-radius:var(--r)}.kv>div{display:flex;flex-direction:column;gap:2px;padding:var(--s2) var(--s3);border-top:1px solid var(--line)}
.kv>div:first-child{border-top:0}.kv dt{font-size:var(--t-xs);color:var(--muted)}.kv dd{font-weight:600;overflow-wrap:anywhere}
@media (max-width:640px){.card{padding:var(--s4)}}`;

// Value with a Copy button (settings, the dashboard's first-step card); COPY_JS wires every .cp button.
export const copyVal = (text: string) => `<div class="val"><code>${esc(text)}</code><button type="button" class="cp" data-copy="${esc(text)}">Copy</button></div>`;
export const COPY_JS = `document.querySelectorAll(".cp").forEach(function(b){b.addEventListener("click",function(){navigator.clipboard.writeText(b.dataset.copy).then(function(){b.textContent="Copied";setTimeout(function(){b.textContent="Copy"},1500)})})});`;

// Time zone prompt (dashboard and settings, owner only, while no time zone was ever saved): proposes the browser's
// zone with one tap; never changes anything by itself. Hidden unless the script finds a zone other than UTC.
// back: where the save redirects ("/" stays on the dashboard).
export function tzPrompt(units: string, back: "/" | "/settings") {
	return `<form method="post" action="/settings" class="tzp" id="tzp" hidden><input type="hidden" name="action" value="save"><input type="hidden" name="units" value="${esc(units)}"><input type="hidden" name="back" value="${back}">
<span><strong>Check your time zone.</strong> It is set to UTC; this device says <strong id="tzp-z"></strong>. Times and "today" follow the saved zone.</span>
<div class="tzb"><button class="btn" type="submit" name="timezone" id="tzp-use">Use this time zone</button><button class="btn sec" type="submit" name="timezone" value="UTC">Keep UTC</button></div></form>
<script>(function(){var z;try{z=Intl.DateTimeFormat().resolvedOptions().timeZone}catch(e){}if(!z||z==="UTC"||z==="Etc/UTC")return;document.getElementById("tzp-z").textContent=z;document.getElementById("tzp-use").value=z;document.getElementById("tzp").hidden=false})();</script>`;
}
export const TZ_CSS = `.tzp strong{overflow-wrap:anywhere}.tzb{display:flex;gap:var(--s2);flex-wrap:wrap}`;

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

// Included in every page's <style> (after TOKENS_CSS and BASE_CSS).
export const TOPBAR_CSS = `.demo{background:var(--demo-bg);color:var(--demo-text);text-align:center;padding:var(--s2) var(--s4);font-size:var(--t-sm)}
.tb{max-width:var(--max);margin:0 auto;padding:var(--s4) var(--gutter) 0;display:flex;align-items:center;gap:var(--s3) var(--s5);flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:var(--s3);min-height:var(--tap);color:var(--text);text-decoration:none}
.logo{width:40px;height:40px;border-radius:50%;border:3px solid var(--primary);display:grid;place-items:center;font-weight:700;background:var(--surface);flex:none}
.bn{display:block;font-size:var(--t-lg);font-weight:700}.bs{display:block;font-size:var(--t-xs);color:var(--muted)}
.pages,.seg{display:inline-flex;background:var(--side);border-radius:var(--r);padding:var(--s1);gap:2px}.pages{margin-left:auto}
.pages a,.seg a{border-radius:var(--r-sm);padding:0 var(--s3);min-height:var(--tap);display:grid;place-items:center;color:var(--muted);font-size:var(--t-sm);font-weight:600;text-decoration:none}
.pages a[aria-current],.seg a[aria-current]{background:var(--raised);color:var(--text)}
.so{font-size:var(--t-sm);color:var(--muted);min-height:var(--tap);display:inline-grid;place-items:center;padding:0 var(--s1)}
@media (max-width:640px){.pages{margin-left:0;width:100%;order:2}.pages a{flex:1;padding:0 var(--s1)}.so{margin-left:auto}.tb .brand{flex:1}}`;

// A small centred page (sign-in, consent, sign-out, errors): the brand, then one card.
const SIMPLE_CSS = `${TOKENS_CSS}
${BASE_CSS}
.sp{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--s5);padding:var(--s6) var(--gutter)}
.c{background:var(--surface);border-radius:var(--r-lg);padding:var(--s6);display:flex;flex-direction:column;gap:var(--s3);width:100%;max-width:420px}
.c h1{font-size:var(--t-fig-sm);font-weight:700;letter-spacing:-.01em}
.m{color:var(--muted);font-size:var(--t-md)}
.acts{display:flex;gap:var(--s2);align-items:center;flex-wrap:wrap}.acts .btn{flex:1 1 auto}
.brand{display:flex;align-items:center;gap:var(--s3);min-height:var(--tap);color:var(--text);text-decoration:none}
.logo{width:40px;height:40px;border-radius:50%;border:3px solid var(--primary);display:grid;place-items:center;font-weight:700;background:var(--surface)}
.bn{display:block;font-size:var(--t-lg);font-weight:700}.bs{display:block;font-size:var(--t-xs);color:var(--muted)}`;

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
${BASE_CSS}
${TOPBAR_CSS}
.ep{max-width:560px;margin:12vh auto 0;padding:0 var(--gutter)}.ep .card{padding:var(--s6);align-items:flex-start}
.ep h1{font-size:var(--t-xl);font-weight:700}.ep p{color:var(--muted)}</style></head>
<body>${topbar(null, { demo: false, signOut: false })}<main class="ep"><div class="card"><span class="k">Error ${status}</span><h1>${esc(h)}</h1><p>${esc(message ?? m)}</p><a class="btn" href="/">Go to the dashboard</a></div></main></body></html>`,
		{ status, headers: { "content-type": "text/html; charset=utf-8", ...noStore, ...noFrame, ...headers } },
	);
}
