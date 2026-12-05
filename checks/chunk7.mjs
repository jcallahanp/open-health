// Chunk 7: web MCP console (/console, /console/rpc), /settings, /export.
// Usage: node checks/chunk7.mjs <base url> auth <session cookie> <persist dir>   (normal auth server, empty DB)
//        node checks/chunk7.mjs <base url> demo                                   (DEMO_MODE=1 server)
// Prints one PASS/FAIL line per check; exit 1 on any FAIL.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { check, failedAny, want } from "./lib.mjs";

const [BASE, MODE, COOKIE, PERSIST] = process.argv.slice(2);
if (!BASE || !["auth", "demo"].includes(MODE)) { console.error("usage: chunk7.mjs <base> auth <cookie> <persist> | <base> demo"); process.exit(2); }
const EXPECTED = (process.env.EXPECTED_TOOLS ?? "").split(/\s+/).filter(Boolean).sort();
const TABLES = ["settings", "meals", "goals", "routines", "routine_items", "workout_sets", "body_readings", "daily_metrics", "med_protocol", "med_log", "bloodwork", "ingest_log", "ingest_samples"];
const ck = MODE === "auth" ? { cookie: COOKIE } : {};
const get = (path, h = {}) => fetch(BASE + path, { redirect: "manual", headers: { ...ck, ...h } });
let nid = 1, pv = null;
async function rpc(body, h = {}) {
	const headers = { "content-type": "application/json", origin: BASE, ...ck, ...(pv ? { "mcp-protocol-version": pv } : {}), ...h };
	const r = await fetch(`${BASE}/console/rpc`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
	const t = await r.text();
	let j = null; try { j = JSON.parse(t); } catch {}
	return { status: r.status, body: j };
}
const call = async (name, args = {}) => {
	const r = await rpc({ jsonrpc: "2.0", id: nid++, method: "tools/call", params: { name, arguments: args } });
	const t = r.body?.result?.content?.[0]?.text;
	let data = t; try { data = JSON.parse(t); } catch {}
	return { ...r, isError: !!r.body?.result?.isError, data };
};
const form = (fields, h = {}) => fetch(`${BASE}/settings`, {
	method: "POST", redirect: "manual",
	headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE, ...ck, ...h }, body: new URLSearchParams(fields).toString(),
});

if (MODE === "auth") {
	await check("owner_only", async () => {
		const out = [];
		for (const p of ["/console", "/settings", "/export", "/export?format=csv&table=meals"]) {
			const r = await fetch(BASE + p, { redirect: "manual" });
			want(r.status === 302 && /\/signin/.test(r.headers.get("location") ?? ""), `signed-out ${p} -> 302 /signin`, `${r.status} ${r.headers.get("location")}`);
			out.push(`${p} 302`);
		}
		const r = await fetch(`${BASE}/console/rpc`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
		want(r.status === 401, "signed-out /console/rpc -> 401", r.status);
		const s = await fetch(`${BASE}/settings`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE }, body: "action=token" });
		want(s.status === 302, "signed-out settings POST -> 302 /signin", s.status);
		const n = await fetch(`${BASE}/signin?next=console`, { method: "POST", redirect: "manual", headers: { origin: BASE, "content-type": "application/x-www-form-urlencoded" }, body: "passphrase=wrong" });
		want(n.status === 403, "wrong passphrase still 403", n.status);
		return `${out.join(", ")}; /console/rpc 401; settings POST 302`;
	});

	await check("console_page", async () => {
		const r = await get("/console");
		const h = await r.text();
		want(r.status === 200, "signed-in /console 200", r.status);
		want(/default-src 'none'/.test(r.headers.get("content-security-policy") ?? "") && /frame-ancestors 'none'/.test(r.headers.get("content-security-policy")), "strict CSP", r.headers.get("content-security-policy"));
		want(r.headers.get("cache-control") === "private, no-store", "no-store");
		want(h.includes('href="/console" aria-current="page"') && h.includes('href="/settings"') && h.includes('href="/signout"'), "shared header: Dashboard | Console | Settings, sign out");
		want(h.includes(`${BASE}/mcp`) && h.includes("Streamable HTTP"), "endpoint + transport shown");
		want(/"log_meal"/.test(h) && /"get_nutrition_summary"/.test(h) && /"get_exercise_history",\{"exercise":"Squat"\}/.test(h), "example calls");
		want(h.includes("DEMO=false") && /if\(isWrite\(t\)&&!DEMO\)/.test(h) && /function missing\(\)/.test(h), "outside the demo, write examples only fill the form; required fields checked before sending");
		want(/<h2 class="ct">Tools<\/h2>/.test(h) && !/>TOOLS</.test(h), "sentence-case card titles (h2)");
		const d = await (await get("/")).text();
		want(d.includes('href="/" aria-current="page"') && d.includes('href="/console"'), "dashboard has the same header");
		return "200, CSP default-src none + frame-ancestors none, shared header on / and /console, example calls";
	});

	await check("console_rpc_guards", async () => {
		const list = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
		const evil = await rpc(list, { origin: "https://evil.example" });
		want(evil.status === 403, "cross-site Origin -> 403", evil.status);
		const site = await fetch(`${BASE}/console/rpc`, { method: "POST", headers: { "content-type": "application/json", cookie: COOKIE, "sec-fetch-site": "cross-site" }, body: list });
		want(site.status === 403, "no Origin + Sec-Fetch-Site cross-site -> 403", site.status);
		const none = await fetch(`${BASE}/console/rpc`, { method: "POST", headers: { "content-type": "application/json", cookie: COOKIE }, body: list });
		want(none.status === 403, "no Origin, no Sec-Fetch-Site -> 403", none.status);
		const sfs = await fetch(`${BASE}/console/rpc`, { method: "POST", headers: { "content-type": "application/json", cookie: COOKIE, "sec-fetch-site": "same-origin" }, body: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}}' });
		want(sfs.status === 200, "Sec-Fetch-Site same-origin accepted", sfs.status);
		const ct = await rpc(list, { "content-type": "text/plain" });
		want(ct.status === 415, "text/plain -> 415", ct.status);
		const form = await rpc(list, { "content-type": "application/x-www-form-urlencoded" });
		want(form.status === 415, "form content-type -> 415", form.status);
		for (const m of ["ping", "resources/list", "prompts/list", "logging/setLevel"]) {
			const r = await rpc({ jsonrpc: "2.0", id: 9, method: m });
			want(r.status === 400 && r.body?.error?.code === -32601, `${m} refused (-32601)`, r);
		}
		const batch = await rpc([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]);
		want(batch.status === 400, "batch refused", batch.status);
		const big = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "log_meal", arguments: { description: "x".repeat(70 * 1024) } } });
		want(big.status === 413, "> 64 KB -> 413", big.status);
		const get_ = await fetch(`${BASE}/console/rpc`, { headers: { cookie: COOKIE } });
		want(get_.status === 405, "GET -> 405", get_.status);
		return "cross-site Origin 403, Sec-Fetch-Site cross-site 403, neither 403, same-origin SFS ok; text/plain + form 415; ping/resources/prompts/logging -32601; batch 400; 70 KB 413; GET 405";
	});
}

await check(`console_tools_${MODE}`, async () => {
	const init = await rpc({ jsonrpc: "2.0", id: nid++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "checks", version: "1" } } });
	want(init.status === 200 && init.body?.result?.serverInfo?.name === "open-health", "initialize: server open-health", init.body);
	pv = init.body.result.protocolVersion;
	const n = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
	want(n.status === 202 || n.status === 200, "notification accepted", n.status);
	const l = await rpc({ jsonrpc: "2.0", id: nid++, method: "tools/list" });
	const names = (l.body?.result?.tools ?? []).map((t) => t.name).sort();
	want(JSON.stringify(names) === JSON.stringify(EXPECTED), "console tools/list = MCP tools/list", names);
	want(l.body.result.tools.every((t) => t.inputSchema?.type === "object"), "every tool has an object input schema");
	// One write and one read, end to end.
	const desc = `Console check bowl ${Date.now()}`;
	const w = await call("log_meal", { description: desc, meal_type: "lunch", kcal: 600, protein_g: 40, carbs_g: 60, fat_g: 20 });
	want(w.status === 200 && !w.isError && w.data?.status === "logged", "log_meal via console: logged", w.data);
	const r = await call("get_meals", {});
	const found = JSON.stringify(r.data).includes(desc);
	want(r.status === 200 && !r.isError && found, "get_meals via console returns the meal", r.data);
	const bad = await call("log_meal", { description: "x" });
	want(bad.status === 200 && (bad.isError || bad.body?.error), "a bad call comes back as an error", bad.body);
	return `${names.length} tools = /mcp list; log_meal logged ${w.data.entry_id}; get_meals finds it; bad args -> error`;
});

if (MODE === "auth") {
	await check("settings_save", async () => {
		const page = await (await get("/settings")).text();
		want(page.includes('name="timezone"') && page.includes("<option>Asia/Tokyo</option>") && page.includes("<option selected>UTC</option>"), "time zone select (UTC selected, Intl list)");
		want(page.includes('<form method="post" action="/settings" class="tzp" id="tzp" hidden>') && page.includes("resolvedOptions().timeZone") && page.includes(">Keep UTC<"), "time zone never saved: browser-zone prompt (shown by script, one tap, nothing changed by itself)");
		want(page.includes(`${BASE}/ingest/apple-health`) && page.includes(`${BASE}/ingest/health-connect`) && page.includes(`${BASE}/mcp`), "ingest URLs + MCP URL");
		want(/Claude Code/.test(page) && /ChatGPT/.test(page) && /Cursor/.test(page) && /claude mcp add --transport http/.test(page), "Connect your AI per client");
		const x = await form({ action: "save", timezone: "Asia/Tokyo", units: "imperial" }, { origin: "https://evil.example" });
		want(x.status === 403, "cross-site settings post -> 403", x.status);
		const nb = await fetch(`${BASE}/settings`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie: COOKIE }, body: "action=save&timezone=Asia/Tokyo&units=imperial" });
		want(nb.status === 403, "settings post without Origin/Sec-Fetch-Site -> 403", nb.status);
		const badtz = await form({ action: "save", timezone: "Mars/Base", units: "metric" });
		want(badtz.status === 400, "bad time zone -> 400", badtz.status);
		const badu = await form({ action: "save", timezone: "UTC", units: "furlongs" });
		want(badu.status === 400, "bad units -> 400", badu.status);
		let s = await call("get_settings");
		want(s.data?.timezone === "UTC" && s.data?.units === "metric", "refused posts changed nothing", s.data);
		const ok = await form({ action: "save", timezone: "Asia/Tokyo", units: "imperial" });
		want(ok.status === 303 && ok.headers.get("location") === "/settings?saved=1", "save -> 303 /settings?saved=1", ok.status);
		const back = await form({ action: "save", timezone: "Asia/Tokyo", units: "imperial", back: "/" });
		want(back.status === 303 && back.headers.get("location") === "/", "save from the dashboard prompt (back=/) -> 303 /", back.headers.get("location"));
		s = await call("get_settings");
		want(s.data?.timezone === "Asia/Tokyo" && s.data?.units === "imperial", "tools see the new settings", s.data);
		const tokyo = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
		const m = await call("log_meal", { description: "Tokyo time check", meal_type: "snack", kcal: 100, protein_g: 5, carbs_g: 10, fat_g: 4 });
		want(m.data?.logged_at?.startsWith?.(tokyo) || JSON.stringify(m.data).includes(`"${tokyo}T`), "a new meal is stamped in Tokyo local time", m.data);
		const b = await call("log_body_reading", { weight: 80, unit: "kg" });
		const g = await call("get_body_readings", {});
		want(JSON.stringify(g.data).includes("176.4"), "weights shown in lb (80 kg -> 176.4 lb)", g.data);
		const after = await (await get("/settings?saved=1")).text();
		want(after.includes("<option selected>Asia/Tokyo</option>") && /value="imperial" checked/.test(after) && after.includes("Saved."), "page shows saved values");
		want(!after.includes('id="tzp"'), "time zone saved: no prompt");
		return `cross-site 403, no-origin 403, bad tz/units 400 (nothing changed); save 303; get_settings Asia/Tokyo + imperial; meal at ${tokyo} local; body reading in lb; ${b.data?.status ?? ""}`;
	});

	await check("settings_token", async () => {
		const hashIn = () => {
			const out = execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--persist-to", PERSIST, "--json", "--command", "SELECT value FROM settings WHERE key = 'ingest_token_hash'"], { env: { ...process.env, CI: "1" }, encoding: "utf8" });
			return JSON.parse(out)[0].results[0]?.value ?? null;
		};
		const tokenOf = (html) => /<div class="once[^"]*"[\s\S]*?<code>([A-Za-z0-9_-]{40,})<\/code>/.exec(html)?.[1];
		const flashOf = (r) => (r.headers.getSetCookie?.() ?? []).map((c) => /^__Host-oh_token_flash=([^;]*)/.exec(c)?.[1]).find((v) => v !== undefined);
		const before = await (await get("/settings")).text();
		want(before.includes("No token yet") && before.includes(">Generate token<"), "no token at first");
		const x = await form({ action: "token" }, { origin: "https://evil.example" });
		want(x.status === 403, "cross-site rotate -> 403", x.status);
		// Generate: POST -> 303 /settings with a one-time flash cookie (POST-redirect-GET); the token is in no URL.
		const r1 = await form({ action: "token" });
		const f1 = flashOf(r1);
		want(r1.status === 303 && /^\/settings(#ingest)?$/.test(r1.headers.get("location") ?? "") && f1 && /HttpOnly/.test(r1.headers.getSetCookie().join(";")), "generate -> 303 /settings + HttpOnly flash cookie", [r1.status, r1.headers.get("location")]);
		const g1 = await get("/settings", { cookie: `${COOKIE}; __Host-oh_token_flash=${f1}` });
		const h1 = await g1.text(), t1 = tokenOf(h1);
		want(g1.status === 200 && t1 === f1 && h1.includes("shown only once"), "the GET after the redirect shows the token once", g1.status);
		want((g1.headers.getSetCookie?.() ?? []).some((c) => /^__Host-oh_token_flash=;.*Max-Age=0/.test(c)), "that GET clears the flash cookie");
		const sha = (t) => createHash("sha256").update(t).digest("hex");
		const s1 = hashIn();
		want(s1 === sha(t1) && !JSON.stringify(s1).includes(t1), "stored = SHA-256 of the token (token itself not stored)", s1);
		// Reload (GET, the flash is gone): the token is not shown and NOT regenerated.
		for (const path of ["/settings", "/settings#ingest", "/settings?saved=1"]) {
			const again = await (await get(path)).text();
			want(!again.includes(t1) && /A token is set/.test(again) && again.includes(">Rotate token<"), `reload ${path} never shows the token again`);
		}
		want(hashIn() === s1, "token_not_regenerated_on_get: reloads leave the stored hash unchanged", hashIn());
		// Rotate needs confirmation: a POST without confirm=1 changes nothing and asks first.
		const r2 = await form({ action: "token" });
		want(r2.status === 303 && r2.headers.get("location") === "/settings?rotate=1#ingest" && !flashOf(r2), "rotate without confirm -> 303 to the confirm box, no new token", [r2.status, r2.headers.get("location")]);
		want(hashIn() === s1, "rotate_needs_confirmation: unconfirmed rotate left the hash unchanged");
		const ask = await (await get("/settings?rotate=1")).text();
		want(ask.includes("Rotate token?") && /name="confirm" value="1"/.test(ask) && /Apps using it stop syncing/.test(ask) && ask.includes('href="/settings#ingest">Cancel<'), "confirm box: question, consequence, confirm + cancel");
		// PRG: the confirm box is in the plain /settings page, hidden, opened in place by script; a ?rotate=1 URL is
		// replaced in history, and the confirmed rotate redirects to a URL without rotate=1 (Back never re-asks).
		const plain = await (await get("/settings")).text();
		want(/<form method="post" class="confirm[^"]*" id="rot"[^>]* hidden>/.test(plain) && plain.includes('id="rot-open" href="/settings?rotate=1#ingest"') && plain.includes('history.replaceState(null,"","/settings#ingest")'), "rotate confirm opens in place; ?rotate=1 replaced in history");
		want(!/id="rot"[^>]* hidden>/.test(ask) && /id="rot-row" hidden/.test(ask), "?rotate=1 (no script) shows the box");
		const r3 = await form({ action: "token", confirm: "1" });
		const t2 = flashOf(r3);
		want(r3.status === 303 && t2 && t2 !== t1 && !/rotate/.test(r3.headers.get("location")), "confirmed rotate -> 303 (no rotate=1 in the URL) + a new token in the flash", r3.status);
		const s2 = hashIn();
		want(s2 === sha(t2) && s2 !== sha(t1), "rotate replaced the hash: the old token no longer matches", s2);
		const exp = await (await get("/export")).text();
		want(!exp.includes(s2) && !exp.includes("ingest_token_hash"), "export leaves out the token hash");
		return "generate -> 303 + one-time HttpOnly flash; next GET shows it once and clears it; SHA-256 stored; reloads hide it and keep the hash (not regenerated on GET); rotate without confirm -> confirm box, nothing changed; confirmed rotate -> new hash; cross-site 403; not in export";
	});
}

await check(`export_${MODE}`, async () => {
	const r = await get("/export");
	want(r.status === 200 && /application\/json/.test(r.headers.get("content-type")), "JSON 200", r.status);
	want(/^attachment; filename="open-health-export-\d{4}-\d{2}-\d{2}\.json"$/.test(r.headers.get("content-disposition") ?? ""), "attachment", r.headers.get("content-disposition"));
	const j = await r.json();
	const keys = Object.keys(j.tables);
	want(JSON.stringify(keys) === JSON.stringify(TABLES), "every table", keys);
	want(j.tables.meals.length >= 1 && j.tables.meals.some((m) => /Console check bowl/.test(m.description)), "meals include the console write");
	const counts = keys.map((k) => `${k}:${j.tables[k].length}`).join(" ");
	// ingest_samples holds raw records of real wearable pushes (chunk 8); the demo seeds daily values directly.
	if (MODE === "demo") want(keys.every((k) => k === "ingest_samples" || j.tables[k].length > 0), "demo: every table (but ingest_samples) has rows", counts);
	const c = await get("/export?format=csv&table=meals");
	const csv = await c.text(), lines = csv.trim().split(/\r\n/);
	want(c.status === 200 && /text\/csv/.test(c.headers.get("content-type")) && /attachment; filename="open-health-meals-/.test(c.headers.get("content-disposition")), "CSV attachment", c.headers.get("content-disposition"));
	want(lines[0].startsWith("id,entry_id,logged_at,meal_type,description,kcal") && lines.length === j.tables.meals.length + 1, "CSV header + one line per meal", lines[0]);
	const e = await get("/export?format=csv&table=routines");
	const el = (await e.text()).trim().split(/\r\n/);
	want(e.status === 200 && el[0] === "id,name,notes", "CSV of a table works (header even when empty)", el[0]);
	for (const t of ["sqlite_master", "d1_migrations", "meals;DROP TABLE meals", ""]) {
		const b = await get(`/export?format=csv&table=${encodeURIComponent(t)}`);
		want(b.status === 400, `table '${t}' refused`, b.status);
	}
	return `${counts}; CSV meals ${lines.length - 1} rows; routines CSV header; sqlite_master/d1_migrations/injection refused`;
});

if (MODE === "demo") {
	await check("settings_demo", async () => {
		const p = await get("/settings");
		const h = await p.text();
		want(p.status === 200 && h.includes("Demo: settings are read-only") && /<select name="timezone" disabled>/.test(h), "demo settings page read-only with a note");
		const r = await form({ action: "save", timezone: "Asia/Tokyo", units: "metric" });
		want(r.status === 403 && (await r.text()).includes("Demo: settings are read-only"), "demo save refused 403", r.status);
		const t = await form({ action: "token" });
		want(t.status === 403, "demo token refused 403", t.status);
		const s = await call("get_settings");
		want(s.data?.timezone === "America/New_York", "settings unchanged", s.data);
		const c = await get("/console");
		const ch = c.status === 200 ? await c.text() : "";
		want(ch.includes("none (demo mode)") && ch.includes("DEMO=true"), "console open in demo (examples run at once there)");
		return "page read-only with note; save + token 403; console open without sign-in";
	});
}

process.exit(failedAny());
