// /settings (time zone, units, ingest token, "Connect your AI", export links) and /export (JSON of every table,
// or one table as CSV). Owner only. Form posts must be same-origin (CSRF); in demo mode settings are read-only.
import { esc, isOwner, noFrame, noStore, sameOrigin, toSignin } from "./auth";
import { PAGE_CSP } from "./console";
import { FAVICON_LINK, TOPBAR_CSS, topbar } from "./layout";
import { getSettings, localToday, validTimezone } from "./util";

// Every data table, in export order (a fixed allow-list: the CSV table name is never put in SQL unchecked).
export const TABLES = ["settings", "meals", "goals", "routines", "routine_items", "workout_sets", "body_readings", "daily_metrics",
	"med_protocol", "med_log", "bloodwork", "ingest_log", "ingest_samples"] as const;
// Settings rows that never leave the server.
const PRIVATE_KEYS = ["ingest_token_hash"];

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
// SHA-256 (hex) of an ingest token: the only form stored (settings.ingest_token_hash).
export const hashToken = async (token: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(token)));

const upsert = (env: Env, key: string, value: string) =>
	env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value);

function timezones(current: string) {
	let list: string[] = [];
	try { list = (Intl as any).supportedValuesOf("timeZone"); } catch {}
	return [...new Set(["UTC", current, ...list])].sort((a, b) => (a === "UTC" ? -1 : b === "UTC" ? 1 : a.localeCompare(b)));
}

// --- /settings ---

export async function settingsPage(request: Request, env: Env, o: { demo: boolean; signOut: boolean }) {
	const url = new URL(request.url);
	if (!(await isOwner(env, request))) return toSignin(url, "settings");
	if (request.method === "GET" || request.method === "HEAD") return render(env, url, o, { saved: url.searchParams.get("saved") === "1" });
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST", ...noStore } });
	if (!sameOrigin(request)) return new Response("Forbidden: cross-site form post.", { status: 403, headers: noStore });
	if (o.demo) return render(env, url, o, { error: "Demo: settings are read-only." }, 403);
	const type = (request.headers.get("content-type") ?? "").toLowerCase();
	if (!type.startsWith("application/x-www-form-urlencoded") && !type.startsWith("multipart/form-data")) {
		return new Response("Unsupported content type.", { status: 415, headers: noStore });
	}
	const form = await request.formData();
	const action = String(form.get("action") ?? "");

	if (action === "save") {
		const timezone = String(form.get("timezone") ?? ""), units = String(form.get("units") ?? "");
		if (!validTimezone(timezone)) return render(env, url, o, { error: `Unknown time zone '${timezone}'.` }, 400);
		if (units !== "metric" && units !== "imperial") return render(env, url, o, { error: "Units must be metric or imperial." }, 400);
		await env.DB.batch([upsert(env, "timezone", timezone), upsert(env, "units", units)]);
		return new Response(null, { status: 303, headers: { location: "/settings?saved=1", ...noStore } });
	}
	if (action === "token") {
		// 32 random bytes; only the SHA-256 is stored, so the token is shown this once. A new one replaces the old.
		const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
		await env.DB.batch([upsert(env, "ingest_token_hash", await hashToken(token)), upsert(env, "ingest_token_created", new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC")]);
		return render(env, url, o, { token });
	}
	return render(env, url, o, { error: "Unknown action." }, 400);
}

async function render(env: Env, url: URL, o: { demo: boolean; signOut: boolean }, m: { saved?: boolean; error?: string; token?: string }, status = 200) {
	const s = await getSettings();
	const created = await env.DB.prepare("SELECT value FROM settings WHERE key = 'ingest_token_created' AND EXISTS (SELECT 1 FROM settings WHERE key = 'ingest_token_hash')").first<string>("value");
	const e = (x: string) => esc(x);
	const dis = o.demo ? " disabled" : "";
	const mcp = `${url.origin}/mcp`;
	const copy = (text: string, label = "Copy") => `<button type="button" class="cp" data-copy="${e(text)}">${label}</button>`;
	const val = (text: string) => `<div class="val"><code>${e(text)}</code>${copy(text)}</div>`;

	const tzOptions = timezones(s.timezone).map((z) => `<option${z === s.timezone ? " selected" : ""}>${e(z)}</option>`).join("");
	const general = `<section class="card" id="general"><h2>Time zone and units</h2>
<p class="note">Logged times are local to this time zone. Units set how weights are shown and the default unit tools use (stored in kg).</p>
<form method="post" class="fs"><input type="hidden" name="action" value="save">
<label class="f"><span>Time zone</span><select name="timezone"${dis}>${tzOptions}</select></label>
<fieldset class="f"><legend>Units</legend><div class="seg2">
<label><input type="radio" name="units" value="metric"${s.units === "metric" ? " checked" : ""}${dis}> Metric (kg)</label>
<label><input type="radio" name="units" value="imperial"${s.units === "imperial" ? " checked" : ""}${dis}> Imperial (lb)</label></div></fieldset>
<div class="row"><button class="btn" type="submit"${dis}>Save</button>${m.saved ? `<span class="ok" role="status">Saved.</span>` : ""}</div></form></section>`;

	const ahUrl = `${url.origin}/ingest/apple-health`, hcUrl = `${url.origin}/ingest/health-connect`;
	const header = `Authorization: Bearer ${m.token ?? "<your ingest token>"}`;
	const tokenBlock = m.token
		? `<div class="once" role="status"><strong>New ingest token. Copy it now: it is shown only once.</strong>${val(m.token)}
<div class="note">Send it as the HTTP header <code>Authorization: Bearer &lt;token&gt;</code> (header name <code>Authorization</code>, value <code>Bearer &lt;token&gt;</code>). Only if an app has no header field, add <code>?token=&lt;token&gt;</code> to the URL instead: URLs end up in logs, headers do not.</div></div>`
		: `<p class="note">${created ? `A token is set (created ${e(created)}). It is stored hashed and cannot be shown again; rotate to get a new one.` : "No token yet. Generate one to connect a wearable app."}</p>`;
	const steps = (items: string[]) => `<ol class="steps">${items.map((x) => `<li>${x}</li>`).join("")}</ol>`;
	const token = `<section class="card" id="ingest"><h2>Wearable ingest</h2>
<p class="note">A phone app pushes your wearable data here: steps, active energy, resting heart rate, HRV, sleep, VO2 max, weight, body fat and blood pressure. One token works for both apps.</p>
${tokenBlock}
<form method="post" class="row"><input type="hidden" name="action" value="token"><button class="btn${created ? " sec" : ""}" type="submit"${dis}>${created || m.token ? "Rotate token" : "Generate token"}</button>
${created || m.token ? `<span class="note">Rotating stops the old token at once.</span>` : ""}</form>
<details class="guide" id="apple-health"><summary>iPhone: Apple Health with Health Auto Export</summary>
${steps([
		"Install <strong>Health Auto Export</strong> (App Store) and allow it to read Apple Health.",
		"Automations → add a new automation, type <strong>REST API</strong>.",
		`URL: ${val(ahUrl)}`,
		`Headers: add one. Key <code>Authorization</code>, value <code>Bearer &lt;token&gt;</code>: ${val(header)}`,
		"Export format <strong>JSON</strong>. Data type <strong>Health Metrics</strong>; pick Step Count, Active Energy, Resting Heart Rate, Heart Rate Variability, Sleep Analysis, Weight (Body Mass), Body Fat Percentage, Blood Pressure, VO2 Max.",
		"Summarize data <strong>on</strong>. Date range <strong>Default</strong> (yesterday and today, sent in full each time; a resend changes nothing, a newer export replaces the older values).",
		"Sync interval: every hour or a few times a day. Turn on <strong>Batch requests</strong> for large exports (each request must stay under 5 MB).",
		"Run it once by hand. The result shows under Latest data on the dashboard.",
	])}</details>
<details class="guide" id="health-connect"><summary>Android: Health Connect with HC Webhook</summary>
${steps([
		"Install <strong>HC Webhook</strong> (Health Connect Webhook, open source: github.com/mcnaveen/health-connect-webhook) and grant it Health Connect read access.",
		"Data types: turn on Steps, Active calories, Sleep, Resting heart rate, Heart rate variability, VO2 max, Weight, Body fat, Blood pressure.",
		`Webhooks → add a webhook. URL: ${val(hcUrl)}`,
		`Delivery format <strong>JSON</strong> (the default). Custom header: name <code>Authorization</code>, value <code>Bearer &lt;token&gt;</code>: ${val(header)}`,
		"Pick a sync interval (for example every hour), then tap <strong>Test</strong> or sync now.",
		"Data types → Steps and Active calories → Resolution <strong>15 min</strong>, and turn on <strong>Count overlapping apps once</strong>. Each 15-minute total then comes from Health Connect with a phone and a watch counted once, and a later sync replaces it exactly. (Daily also works; after a sync gap of more than a day, the oldest day can come in partial.)",
	])}</details>
</section>`;

	const clients: [string, string][] = [
		["Claude (claude.ai, Desktop, mobile)", `Settings → Connectors → Add custom connector → paste the URL. Sign in with your passphrase when asked.`],
		["ChatGPT", `Settings → Apps &amp; Connectors → Advanced → Developer mode on → Create → paste the URL, authentication OAuth.`],
		["Claude Code", `Run <code>claude mcp add --transport http open-health ${e(mcp)}</code>, then <code>/mcp</code> to sign in.`],
		["Cursor", `Settings → MCP → Add new server, or in <code>~/.cursor/mcp.json</code>: <code>{"mcpServers":{"open-health":{"url":"${e(mcp)}"}}}</code>`],
	];
	const connect = `<section class="card" id="connect"><h2>Connect your AI</h2>
<p class="note">One MCP URL for every app. Sign-in uses OAuth with your passphrase${o.demo ? " (the demo needs none)" : ""}. Then say "log lunch: chicken bowl".</p>
${val(mcp)}
<ul class="cl">${clients.map(([n, t]) => `<li><strong>${e(n)}</strong><span>${t}</span></li>`).join("")}</ul></section>`;

	const exp = `<section class="card" id="export"><h2>Export</h2>
<p class="note">Everything you logged, as one JSON file, or one table as CSV.</p>
<div class="row"><a class="btn link" href="/export" download>Download JSON</a></div>
<form method="get" action="/export" class="row"><input type="hidden" name="format" value="csv">
<label class="f grow"><span class="k">Table</span><select name="table">${TABLES.map((t) => `<option>${t}</option>`).join("")}</select></label>
<button class="btn sec" type="submit">Download CSV</button></form></section>`;

	const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Settings · open-health</title><meta name="color-scheme" content="dark">${FAVICON_LINK}<meta name="robots" content="noindex"><style>${CSS}</style></head>
<body>${topbar("settings", o)}<div class="wrap">
<div><h1>Settings</h1><div class="sub">${o.demo ? "Demo: settings are read-only. Export and the connect steps work." : `Time zone ${e(s.timezone)} · ${e(s.units)}`}</div></div>
${m.error ? `<div class="bad" role="alert">${e(m.error)}</div>` : ""}
<div class="g">${general}${token}${connect}${exp}</div></div>
<script>document.querySelectorAll(".cp").forEach(function(b){b.addEventListener("click",function(){navigator.clipboard.writeText(b.dataset.copy).then(function(){b.textContent="Copied";setTimeout(function(){b.textContent="Copy"},1500)})})});</script></body></html>`;
	return new Response(page, { status, headers: { "content-type": "text/html; charset=utf-8", ...noStore, ...noFrame, "content-security-policy": PAGE_CSP, "referrer-policy": "same-origin" } });
}

const CSS = `*{box-sizing:border-box}
body{margin:0;background:#121418;color:#f1f2f4;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.4}
a{color:#ff8f9c}code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
${TOPBAR_CSS}
.wrap{max-width:1440px;margin:0 auto;padding:16px 16px 48px;display:flex;flex-direction:column;gap:16px}
h1{margin:0;font-size:28px;font-weight:700;letter-spacing:-.01em}.sub{font-size:13px;color:#9aa1ab;margin-top:4px}
h2{margin:0;font-size:12px;font-weight:600;letter-spacing:.06em;color:#9aa1ab;text-transform:uppercase}
.g{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.card{background:#23272e;border-radius:22px;padding:18px 20px;display:flex;flex-direction:column;gap:12px;min-width:0}
.note,.k{font-size:13px;color:#9aa1ab;margin:0}
.fs{display:flex;flex-direction:column;gap:14px}
.f{display:flex;flex-direction:column;gap:6px;border:0;padding:0;margin:0;min-width:0}.f>span,legend{font-size:13px;font-weight:600;padding:0;margin-bottom:6px}.grow{flex:1 1 180px}
select{background:#1d2026;color:#f1f2f4;border:1px solid #2c3038;border-radius:10px;font:inherit;height:42px;padding:0 10px;width:100%}
.seg2{display:flex;gap:8px;flex-wrap:wrap}.seg2 label{display:inline-flex;align-items:center;gap:8px;background:#1d2026;border-radius:10px;padding:0 14px;height:42px;cursor:pointer}
.row{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap}
.btn{border:0;border-radius:12px;height:42px;padding:0 22px;background:#ff5c70;color:#fff;font:inherit;font-weight:600;cursor:pointer;display:inline-grid;place-items:center;text-decoration:none}
.btn.sec{background:#2f343c}.btn:disabled{opacity:.5;cursor:default}
.val{display:flex;align-items:center;gap:8px;background:#1d2026;border-radius:10px;padding:8px 8px 8px 12px;min-width:0}.val code{flex:1;min-width:0;overflow-wrap:anywhere;color:#f1f2f4}
.cp{border:0;background:#2f343c;color:#c9ced6;border-radius:8px;height:30px;padding:0 10px;font:inherit;font-size:12px;cursor:pointer;flex:none}
.once{display:flex;flex-direction:column;gap:8px;background:rgba(62,207,142,.08);border:1px solid rgba(62,207,142,.35);border-radius:14px;padding:12px}
.ok{color:#3ecf8e;font-size:13px;align-self:center}.bad{background:rgba(239,111,140,.12);color:#ef6f8c;border-radius:12px;padding:10px 14px}
.cl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}.cl li{display:flex;flex-direction:column;gap:3px;padding:10px 0;border-top:1px solid #2c3038;font-size:13px}.cl span{color:#c9ced6;overflow-wrap:anywhere}
.cl code,.steps code{background:#1d2026;border-radius:6px;padding:1px 5px}
.guide{border-top:1px solid #2c3038;padding-top:10px}.guide summary{cursor:pointer;font-weight:600;font-size:13px;padding:4px 0}
.steps{margin:8px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:8px;font-size:13px;color:#c9ced6}.steps li{overflow-wrap:anywhere}.steps .val{margin-top:6px}
select:focus-visible,button:focus-visible,a:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid #6c8cff;outline-offset:1px}
@media (max-width:900px){.g{grid-template-columns:minmax(0,1fr)}}
@media (max-width:640px){h1{font-size:24px}.card{padding:16px 14px;border-radius:18px}}`;

// --- /export ---

const csvCell = (v: unknown) => {
	if (v == null) return "";
	let s = String(v);
	if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // no spreadsheet formulas from stored text; numbers (e.g. -3.5) stay as they are
	return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function exportData(request: Request, env: Env) {
	const url = new URL(request.url);
	if (!(await isOwner(env, request))) return toSignin(url, "export");
	if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET", ...noStore } });
	const s = await getSettings();
	const date = localToday(s.timezone);
	const where = (t: string) => (t === "settings" ? ` WHERE key NOT IN (${PRIVATE_KEYS.map(() => "?").join(", ")})` : "");
	const stmt = (t: string) => env.DB.prepare(`SELECT * FROM ${t}${where(t)} ORDER BY rowid`).bind(...(t === "settings" ? PRIVATE_KEYS : []));

	if (url.searchParams.get("format") === "csv") {
		const table = (TABLES as readonly string[]).find((t) => t === url.searchParams.get("table"));
		if (!table) return new Response(`Unknown table. Use one of: ${TABLES.join(", ")}.`, { status: 400, headers: noStore });
		const [cols, ...rows] = await stmt(table).raw({ columnNames: true });
		const csv = [cols, ...rows].map((r) => (r as unknown[]).map(csvCell).join(",")).join("\r\n") + "\r\n";
		return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="open-health-${table}-${date}.csv"`, ...noStore } });
	}
	const results = await env.DB.batch(TABLES.map(stmt));
	const tables = Object.fromEntries(TABLES.map((t, i) => [t, results[i].results]));
	const body = JSON.stringify({ app: "open-health", exported_at: new Date().toISOString(), timezone: s.timezone, units_stored: "metric", tables }, null, 2);
	return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="open-health-export-${date}.json"`, ...noStore } });
}
