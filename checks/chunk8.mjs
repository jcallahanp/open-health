// Chunk 8: wearable ingest (/ingest/apple-health, /ingest/health-connect) + chunk 7 leftovers (CSV '-', favicon,
// settings ingest steps). Fixtures: checks/fixtures/ingest/ (fake values in the published formats; docs/DESIGN.md).
// Usage: node checks/chunk8.mjs <base url>   (LOCAL_NO_AUTH=1 server, DB seeded with checks/fixtures/ingest/hand.sql)
// Prints one PASS/FAIL line per check; exit 1 on any FAIL.
import { readFileSync } from "node:fs";
import { check, client, failedAny, near, want } from "./lib.mjs";

const [BASE] = process.argv.slice(2);
if (!BASE) { console.error("usage: chunk8.mjs <base>"); process.exit(2); }
const fx = (f) => readFileSync(new URL(`./fixtures/ingest/${f}`, import.meta.url), "utf8");
const AH = "/ingest/apple-health", HC = "/ingest/health-connect";
const mcp = client(BASE);
await mcp.init();

let token = null;
const post = async (path, body, h = { authorization: `Bearer ${token}` }) => {
	const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", ...h }, body });
	const t = await r.text();
	let j = null; try { j = JSON.parse(t); } catch {}
	return { status: r.status, body: j, text: t };
};
const newToken = async () => {
	const r = await fetch(`${BASE}/settings`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE }, body: "action=token" });
	const m = /<div class="once"[\s\S]*?<code>([^<]+)<\/code>/.exec(await r.text());
	if (!m) throw new Error(`no token on the settings page (HTTP ${r.status})`);
	return m[1];
};
const exportJson = async () => (await (await fetch(`${BASE}/export`)).json()).tables;
const days = async (start, end) => {
	const r = await mcp.call("get_daily_metrics", { start_date: start, end_date: end, unit: "kg" });
	return Object.fromEntries(r.data.days.map((d) => [d.date, d]));
};
const readings = async (start, end) => (await mcp.call("get_body_readings", { start_date: start, end_date: end, unit: "kg" })).data.readings;
const sent = { ok: 0, err: 0 }; // requests that passed the token check, for the ingest_log count

await check("ingest_setup", async () => {
	const s = await mcp.call("set_settings", { timezone: "America/Los_Angeles", units: "metric" });
	want(!s.isError, "set time zone America/Los_Angeles", s.text);
	token = await newToken();
	want(/^[A-Za-z0-9_-]{43}$/.test(token), "token: 32 random bytes, base64url", token);
	return "time zone America/Los_Angeles; token generated in /settings";
});

await check("ingest_auth", async () => {
	const none = await post(AH, fx("hae-export.json"), {});
	const bad = await post(AH, fx("hae-export.json"), { authorization: "Bearer not-the-token" });
	const badq = await post(`${HC}?token=nope`, "{}", {});
	want(none.status === 401 && bad.status === 401 && badq.status === 401, "missing / wrong bearer / wrong ?token= -> 401", [none.status, bad.status, badq.status]);
	const get = await fetch(BASE + AH, { headers: { authorization: `Bearer ${token}` } });
	want(get.status === 405, "GET -> 405", get.status);
	const q = await post(`${HC}?token=${encodeURIComponent(token)}`, JSON.stringify({ timestamp: "2026-11-21T08:00:00Z", app_version: "0", timezone: "UTC" }), {});
	want(q.status === 200 && q.body.records === 0, "?token= fallback accepted (empty payload, 0 records)", q.text);
	sent.ok++;
	const ex = await exportJson();
	want(ex.ingest_log.length === 1, "401s are not logged; the accepted request is", ex.ingest_log.length);
	return "no token 401, wrong token 401, wrong ?token= 401, GET 405, ?token= fallback 200";
});

await check("ingest_apple_health", async () => {
	const r = await post(AH, fx("hae-export.json"));
	want(r.status === 200 && r.body.ok, "HAE export -> 200", r.text);
	sent.ok++;
	want(r.body.records === 24 && r.body.ignored.count === 4 && r.body.ignored.unknown.heart_rate === 2 && r.body.ignored.unknown.workouts === 1
		&& r.body.ignored.unknown.walking_running_distance === 1, "24 records; heart_rate, distance, workouts counted and ignored", r.body);
	const d = await days("2026-11-10", "2026-11-12");
	const a = d["2026-11-10"], b = d["2026-11-11"], c = d["2026-11-12"];
	want(a && a.steps === 8432 && near(a.active_kcal, 512.4) && a.resting_hr === 58 && near(a.hrv_ms, 45.2) && a.source === "apple_health", "2026-11-10 steps/kcal/rhr/hrv", a);
	want(near(a.weight_kg, 86.36, 0.006) && near(a.body_fat_pct, 18.2) && a.weight_from === "daily", "190.4 lb -> 86.36 kg daily weight + body fat", a);
	want(b.steps === 10211 && near(b.vo2max, 44.1) && near(b.sleep_h, 7.25) && near(b.deep_h, 1.1) && near(b.rem_h, 2.25) && near(b.light_h, 3.9)
		&& near(b.awake_h, 0.4) && b.bed_time === "23:20" && b.wake_time === "07:05", "2026-11-11 vo2max + sleep (core = light) + bed/wake", b);
	want(c.steps === 6120 && near(c.sleep_h, 6.5) && c.bed_time === "23:50" && near(c.weight_kg, 85.82, 0.006), "2026-11-12", c);
	const rs = await readings("2026-11-10", "2026-11-12");
	const w = rs.find((x) => x.measured_at === "2026-11-10T07:12"), bp = rs.find((x) => x.systolic != null);
	want(rs.length === 4 && rs.every((x) => x.source === "apple_health"), "4 body readings (3 weigh-ins + 1 BP), source apple_health", rs);
	want(w && near(w.weight_kg, 86.36, 0.006) && near(w.body_fat_pct, 18.2), "weight + body fat at the same minute = one reading", w);
	want(bp && bp.measured_at === "2026-11-11T08:05" && bp.systolic === 121 && bp.diastolic === 79, "BP reading at local time", bp);
	return `24 records -> 3 days (steps 8432/10211/6120, kcal 512.4, rhr 58, hrv 45.2, vo2 44.1, sleep 7.25 h 23:20->07:05), 190.4 lb = 86.36 kg, 4 readings, 4 ignored`;
});

await check("ingest_apple_health_edge", async () => {
	const r = await post(AH, fx("hae-edge.json"));
	want(r.status === 200, "HAE edge -> 200", r.text);
	sent.ok++;
	want(r.body.records === 13 && r.body.ignored.count === 3 && r.body.ignored.skipped === 2 && r.body.ignored.unknown.mindful_minutes === 1,
		"13 records; step without qty + BP without diastolic skipped; unknown metric counted", r.body);
	const d = (await days("2026-11-13", "2026-11-13"))["2026-11-13"];
	want(near(d.active_kcal, 500) && near(d.weight_kg, 85.5), "2092 kJ -> 500 kcal; kg weight kept", d);
	want(d.steps === 2000, "hourly steps summed; hand-typed 999 overwritten by the vendor value", d.steps);
	want(d.resting_hr === 61, "hand-typed resting_hr 61 kept (no vendor value that day)", d.resting_hr);
	want(near(d.sleep_h, 6.75) && near(d.light_h, 4.75) && near(d.deep_h, 1) && near(d.rem_h, 1) && near(d.awake_h, 0.25) && d.bed_time === "23:30" && d.wake_time === "06:30",
		"unsummarized sleep segments -> one night (In Bed ignored)", d);
	const bp = (await readings("2026-11-13", "2026-11-13")).filter((x) => x.systolic != null);
	want(bp.length === 0, "half a BP reading is not stored", bp);
	return "kJ->kcal 500, kg 85.5, steps 999->2000, rhr 61 kept, segments -> 6.75 h (light 4.75, deep 1, rem 1, awake 0.25), 2 skipped + 1 unknown";
});

await check("ingest_health_connect", async () => {
	const r = await post(HC, fx("hc-webhook.json"));
	want(r.status === 200, "HC webhook -> 200", r.text);
	sent.ok++;
	want(r.body.records === 18 && r.body.ignored.count === 4 && r.body.ignored.unknown.heart_rate === 2 && r.body.ignored.unknown.exercise === 1
		&& r.body.ignored.unknown.deleted === 1, "18 records; heart_rate, exercise, deleted ignored", r.body);
	const d = (await days("2026-11-20", "2026-11-21"))["2026-11-20"];
	want(d.steps === 7800 && near(d.active_kcal, 390.5) && d.resting_hr === 56 && near(d.hrv_ms, 45) && near(d.vo2max, 46.3) && d.source === "health_connect",
		"UTC record times -> local 2026-11-20 (23:30 local step record included); kcal sum; HRV bucket average", d);
	want(near(d.sleep_h, 7) && near(d.light_h, 4) && near(d.deep_h, 1.5) && near(d.rem_h, 1.5) && near(d.awake_h, 0.5) && d.bed_time === "23:00" && d.wake_time === "06:30",
		"sleep stages 4/5/6/1 -> light/deep/rem/awake; the 30 min nap does not replace the night", d);
	want(near(d.weight_kg, 82.4) && near(d.body_fat_pct, 17.9), "daily weight + body fat", d);
	const rs = await readings("2026-11-20", "2026-11-20");
	want(rs.length === 2 && rs.every((x) => x.source === "health_connect"), "2 readings (weight+fat merged, BP)", rs);
	want(rs.some((x) => x.measured_at === "2026-11-20T07:10" && near(x.weight_kg, 82.4) && near(x.body_fat_pct, 17.9))
		&& rs.some((x) => x.measured_at === "2026-11-20T08:00" && x.systolic === 118 && x.diastolic === 76), "reading times local", rs);
	return "18 records -> 2026-11-20 steps 7800, kcal 390.5, rhr 56, hrv 45, vo2 46.3, sleep 7 h 23:00->06:30, 82.4 kg / 17.9 %, BP 118/76; 4 ignored";
});

await check("ingest_resend", async () => {
	const strip = (t) => JSON.stringify({
		d: t.daily_metrics.map(({ updated_at, ...x }) => x), b: t.body_readings.map(({ created_at, ...x }) => x), s: t.ingest_samples,
	});
	const before = strip(await exportJson());
	const a = await post(HC, fx("hc-webhook.json")), b = await post(AH, fx("hae-export.json")), c = await post(AH, fx("hae-edge.json"));
	want(a.status === 200 && b.status === 200 && c.status === 200, "resends -> 200", [a.status, b.status, c.status]);
	sent.ok += 3;
	const after = strip(await exportJson());
	want(before === after, "daily_metrics, body_readings, ingest_samples unchanged after resending all three fixtures");
	const i = await post(HC, fx("hc-incremental.json"));
	want(i.status === 200 && i.body.records === 2, "incremental sync -> 200", i.text);
	sent.ok++;
	const d = (await days("2026-11-20", "2026-11-20"))["2026-11-20"];
	want(d.steps === 8900 && near(d.sleep_h, 7) && d.resting_hr === 56, "edited record (same id) replaced + new record added: 7800 - 3200 + 3300 + 1000 = 8900; other fields kept", d);
	return "resend of every fixture: no table changes; incremental payload (edit + new record) -> steps 8900";
});

await check("ingest_errors", async () => {
	const nj = await post(HC, "this is not json");
	const arr = await post(HC, "[1,2]");
	const nd = await post(AH, JSON.stringify({ metrics: [] }));
	const big = await post(HC, `{"pad":"${"x".repeat(5 * 1024 * 1024)}"}`);
	want(nj.status === 400 && arr.status === 400 && nd.status === 400, "not JSON / array / HAE without data -> 400", [nj.status, arr.status, nd.status]);
	want(big.status === 413, "body over 5 MB -> 413", big.status);
	sent.err += 4;
	return "not JSON 400, JSON array 400, HAE without data 400, 5 MB + 1 413";
});

await check("ingest_rotate", async () => {
	const old = token;
	token = await newToken();
	const o = await post(HC, "{}", { authorization: `Bearer ${old}` });
	const n = await post(HC, "{}");
	want(old !== token && o.status === 401 && n.status === 200, "old token 401 after rotation, new token 200", [o.status, n.status]);
	sent.ok++;
	return "rotated: old token 401, new token 200";
});

await check("ingest_log", async () => {
	const log = (await exportJson()).ingest_log;
	const ok = log.filter((x) => x.error == null), bad = log.filter((x) => x.error != null);
	want(ok.length === sent.ok && bad.length === sent.err, `${sent.ok} ok + ${sent.err} error rows`, log.map((x) => [x.source, x.records, x.error]));
	want(log.every((x) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(x.received_at) && ["apple_health", "health_connect"].includes(x.source)), "received_at UTC, source", log[0]);
	want(log.some((x) => x.source === "apple_health" && x.records === 24 && x.ignored === 4) && log.some((x) => x.source === "health_connect" && x.records === 18 && x.ignored === 4),
		"records + ignored counted per request", log);
	want(bad.some((x) => /5 MB/.test(x.error)) && bad.some((x) => /not JSON/.test(x.error)), "errors recorded", bad);
	return `${ok.length} ok rows (records + ignored) + ${bad.length} error rows (400/413)`;
});

await check("ingest_dashboard", async () => {
	const html = await (await fetch(`${BASE}/`)).text();
	const side = /Latest data<\/div>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
	want(/Apple Health/.test(side) && /Health Connect/.test(side), "Latest data lists Apple Health and Health Connect", side.slice(0, 400));
	return "dashboard Latest data shows Apple Health + Health Connect (ingest_log)";
});

await check("csv_dash", async () => {
	const meals = await (await fetch(`${BASE}/export?format=csv&table=meals`)).text();
	const labs = await (await fetch(`${BASE}/export?format=csv&table=bloodwork`)).text();
	want(meals.includes(",'-2+3 probe,"), "text starting with '-' neutralised", meals.split("\r\n").find((l) => l.includes("probe")));
	const row = labs.split("\r\n").find((l) => l.includes("Base excess")) ?? "";
	want(row.includes(",-1.5,'-1.5,"), "negative number column kept; text column neutralised", row);
	return `meals "'-2+3 probe"; bloodwork value -1.5, value_text "'-1.5"`;
});

await check("favicon_settings", async () => {
	const f = await fetch(`${BASE}/favicon.ico`);
	want(f.status === 200 && /image\/svg\+xml/.test(f.headers.get("content-type")) && (await f.text()).startsWith("<svg"), "/favicon.ico -> SVG", f.status);
	for (const p of ["/", "/console", "/settings"]) {
		want((await (await fetch(BASE + p)).text()).includes('rel="icon" href="/favicon.svg"'), `${p} links the icon`);
	}
	const s = await (await fetch(`${BASE}/settings`)).text();
	const ing = /<section class="card" id="ingest">[\s\S]*?<\/section>/.exec(s)?.[0] ?? "";
	want(ing.indexOf("Authorization") > -1 && (ing.indexOf("?token") === -1 || ing.indexOf("Authorization") < ing.indexOf("?token")), "Bearer header shown before ?token=");
	want(/REST API/.test(ing) && /JSON/.test(ing) && /Health Auto Export/.test(ing) && /HC Webhook/.test(ing) && ing.includes(`${BASE}${AH}`) && ing.includes(`${BASE}${HC}`),
		"step-by-step for Health Auto Export and HC Webhook with both URLs");
	return "/favicon.ico SVG, icon linked on /, /console, /settings; settings ingest steps, Bearer first";
});

await check("ingest_ratelimit", async () => {
	let last = 0;
	for (let i = 0; i < 32; i++) last = (await post(HC, "{}", { authorization: "Bearer wrong" })).status;
	const good = await post(HC, "{}");
	want(last === 429 && good.status === 200, "after 30 failed attempts -> 429; the right token still works", [last, good.status]);
	return "30 failed attempts per 10 min, then 429; right token unaffected";
});

process.exit(failedAny());
