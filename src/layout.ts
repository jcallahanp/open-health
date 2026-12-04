// The header shared by the owner pages (dashboard, console, settings): brand, page links, sign-out.

// The app icon (served at /favicon.svg and /favicon.ico): the header's ring logo.
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="27" fill="#23272e" stroke="#ff5c70" stroke-width="6"/><text x="32" y="41" font-family="system-ui,sans-serif" font-size="24" font-weight="700" fill="#f1f2f4" text-anchor="middle">oh</text></svg>`;
export const FAVICON_LINK = `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`;

export type Page = "dashboard" | "console" | "settings";
const PAGES: [Page, string, string][] = [["dashboard", "/", "Dashboard"], ["console", "/console", "Console"], ["settings", "/settings", "Settings"]];

// signOut: a session exists to end (not demo, not the local no-auth bypass).
export function topbar(current: Page, o: { demo: boolean; signOut: boolean }) {
	const links = PAGES.map(([k, href, label]) => `<a href="${href}"${k === current ? ' aria-current="page"' : ""}>${label}</a>`).join("");
	const demo = o.demo ? `<div class="demo" role="note"><strong>Demo: fake data.</strong> Generated sample data; it resets daily. No sign-in needed.</div>` : "";
	return `${demo}<header class="tb"><a class="brand" href="/"><span class="logo" aria-hidden="true">oh</span><span><span class="bn">open-health</span><span class="bs">Your health log</span></span></a>
<nav class="pages" aria-label="Pages">${links}</nav>${o.signOut ? `<a class="so" href="/signout">Sign out</a>` : ""}</header>`;
}

// Uses the dashboard palette. Included in every owner page's <style>.
export const TOPBAR_CSS = `.demo{background:#3a2a10;color:#f8dca6;text-align:center;padding:8px 16px;font-size:13px}
.tb{max-width:1440px;margin:0 auto;padding:18px 16px 0;display:flex;align-items:center;gap:12px 20px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:12px;color:#f1f2f4;text-decoration:none}
.logo{width:40px;height:40px;border-radius:50%;border:3px solid #ff5c70;display:grid;place-items:center;font-weight:700;background:#23272e}
.bn{display:block;font-size:17px;font-weight:700}.bs{display:block;font-size:12px;color:#9aa1ab}
.pages{display:inline-flex;background:#16181c;border-radius:14px;padding:4px;gap:2px;margin-left:auto}
.pages a{border-radius:10px;padding:0 14px;height:36px;display:grid;place-items:center;color:#9aa1ab;font-size:13px;font-weight:600;text-decoration:none}
.pages a[aria-current]{background:#2f343c;color:#f1f2f4}
.so{font-size:13px;color:#9aa1ab}
.pages a:focus-visible,.brand:focus-visible,.so:focus-visible{outline:2px solid #ff5c70;outline-offset:2px}
@media (max-width:640px){.tb{padding:14px 16px 0}.pages{margin-left:0;width:100%;order:2}.pages a{flex:1;padding:0 6px}.so{margin-left:auto}.tb .brand{flex:1}}`;
