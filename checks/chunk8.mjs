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
// Generate or (confirmed) rotate in /settings: POST -> 303 + one-time flash cookie -> the next GET shows the token once.
const newToken = async () => {
	const r = await fetch(`${BASE}/settings`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE }, body: "action=token&confirm=1" });
	const flash = (r.headers.getSetCookie?.() ?? []).map((c) => /^(__Host-oh_token_flash=[^;]+)/.exec(c)?.[1]).find(Boolean);
	const g = flash ? await fetch(`${BASE}/settings`, { headers: { cookie: flash } }) : null;
	const m = g && /<div class="once[^"]*"[\s\S]*?<code>([^<]+)<\/code>/.exec(await g.text());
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

// Health Connect "Daily" resolution: one total per local day, no metadata.id; the oldest day of the app's 48 h window
// starts at the window start, not midnight (HC Webhook HealthConnectManager.readDailyStepsData, issue #72).
const hcDay = (steps, kcal = []) => JSON.stringify({ timestamp: "2026-11-29T12:00:00Z", app_version: "0", timezone: "America/Los_Angeles",
	steps: steps.map(([s, e, count]) => ({ count, start_time: s, end_time: e })), ...(kcal.length ? { active_calories: kcal.map(([s, e, calories]) => ({ calories, start_time: s, end_time: e })) } : {}) });
const LA = (d) => `${d}-08:00`;

await check("ingest_hc_daily_gap", async () => {
	const a = await post(HC, hcDay([[LA("2026-11-25T00:00:00"), LA("2026-11-25T22:00:00"), 5000], [LA("2026-11-28T10:00:00"), LA("2026-11-28T10:15:00"), 300]],
		[[LA("2026-11-25T00:00:00"), LA("2026-11-25T22:00:00"), 300]]));
	// After a sync gap: the 25th again, from the window start (09:00) to midnight, plus later days and two 15-min buckets.
	const gap = hcDay([[LA("2026-11-25T09:00:00"), LA("2026-11-26T00:00:00"), 4000], [LA("2026-11-26T00:00:00"), LA("2026-11-27T00:00:00"), 6000],
		[LA("2026-11-27T00:00:00"), LA("2026-11-27T09:00:00"), 1500], [LA("2026-11-28T10:00:00"), LA("2026-11-28T10:15:00"), 350], [LA("2026-11-28T10:15:00"), LA("2026-11-28T10:30:00"), 100]],
		[[LA("2026-11-25T09:00:00"), LA("2026-11-26T00:00:00"), 200]]);
	const b = await post(HC, gap), c = await post(HC, gap);
	want(a.status === 200 && b.status === 200 && c.status === 200, "daily payloads -> 200", [a.text, b.text, c.text]);
	sent.ok += 3;
	let d = await days("2026-11-25", "2026-11-28");
	want(d["2026-11-25"].steps === 5000 && near(d["2026-11-25"].active_kcal, 300), "same day from a later window start: overlapping totals keep the larger (5000, not 5000 + 4000; kcal 300, not 500)", d["2026-11-25"]);
	want(d["2026-11-26"].steps === 6000 && d["2026-11-27"].steps === 1500 && d["2026-11-28"].steps === 450, "full day 6000, partial today 1500, 15-min buckets replaced by start (350 + 100)", [d["2026-11-26"].steps, d["2026-11-27"].steps, d["2026-11-28"].steps]);
	// One payload with a changed-day full read and the window's partial read of the same day; and a later, disjoint part of the 27th.
	const e = await post(HC, hcDay([[LA("2026-11-25T00:00:00"), LA("2026-11-26T00:00:00"), 5200], [LA("2026-11-25T09:00:00"), LA("2026-11-26T00:00:00"), 4000],
		[LA("2026-11-27T12:00:00"), LA("2026-11-28T00:00:00"), 2500]]));
	want(e.status === 200, "-> 200", e.text);
	sent.ok++;
	d = await days("2026-11-25", "2026-11-27");
	want(d["2026-11-25"].steps === 5200, "full-day total replaces the stored one; the partial row in the same payload does not undo it", d["2026-11-25"].steps);
	want(d["2026-11-27"].steps === 4000, "disjoint parts of one day add up (00:00-09:00 1500 + 12:00-24:00 2500)", d["2026-11-27"].steps);
	return "HC daily totals keyed by local day: gap overlap 5000 (not 9000), kcal 300 (not 500), resend unchanged, full day 5200 wins, disjoint 1500 + 2500, 15-min buckets by start";
});

// Health Auto Export: the same hour exported again with another source text is one value, not two.
const hae = (metrics) => JSON.stringify({ data: { metrics } });
await check("ingest_hae_source_change", async () => {
	const a = await post(AH, hae([{ name: "step_count", units: "count", data: [
		{ date: "2026-11-14 09:00:00 -0800", qty: 580, source: "iPhone" }, { date: "2026-11-14 10:00:00 -0800", qty: 50, source: "iPhone" }] }]));
	const b = await post(AH, hae([{ name: "step_count", units: "count", data: [{ date: "2026-11-14 09:00:00 -0800", qty: 630, source: "Apple Watch|iPhone" }] }]));
	const two = hae([{ name: "step_count", units: "count", data: [
		{ date: "2026-11-15 08:00:00 -0800", qty: 100, source: "iPhone" }, { date: "2026-11-15 08:00:00 -0800", qty: 200, source: "Apple Watch" }] },
		{ name: "resting_heart_rate", units: "count/min", data: [{ date: "2026-11-15 00:00:00 -0800", qty: 60, source: "Apple Watch" }, { date: "2026-11-15 00:00:00 -0800", qty: 62, source: "Other Watch" }] }]);
	const c = await post(AH, two), e = await post(AH, two);
	want([a, b, c, e].every((x) => x.status === 200), "-> 200", [a.text, b.text, c.text, e.text]);
	sent.ok += 4;
	const d = await days("2026-11-14", "2026-11-15");
	want(d["2026-11-14"].steps === 680, "09:00 re-exported as 'Apple Watch|iPhone' 630 replaces 'iPhone' 580: 630 + 50", d["2026-11-14"].steps);
	want(d["2026-11-15"].steps === 300 && d["2026-11-15"].resting_hr === 61, "two sources at one timestamp in one export: steps summed (300), resting HR averaged (61); resend unchanged", d["2026-11-15"]);
	return "HAE keyed by timestamp: source change 580 -> 630 (+50 = 680, not 1260); same-timestamp sources in one export 100 + 200 = 300, rhr 61";
});

// Health Auto Export sleep without summaries, one night split over two syncs.
await check("ingest_sleep_split", async () => {
	const seg = (a, b, value) => ({ startDate: `${a} -0800`, endDate: `${b} -0800`, date: `${a} -0800`, qty: 0, value, source: "Sample Watch" });
	const first = hae([{ name: "sleep_analysis", units: "hr", data: [seg("2026-11-16 23:30:00", "2026-11-17 01:30:00", "Core"),
		seg("2026-11-17 01:30:00", "2026-11-17 02:30:00", "Deep"), seg("2026-11-17 02:30:00", "2026-11-17 03:00:00", "REM")] }]);
	const second = hae([{ name: "sleep_analysis", units: "hr", data: [seg("2026-11-17 03:00:00", "2026-11-17 03:15:00", "Awake"),
		seg("2026-11-17 03:15:00", "2026-11-17 05:15:00", "Core"), seg("2026-11-17 05:15:00", "2026-11-17 06:30:00", "REM")] }]);
	const a = await post(AH, first);
	let d = (await days("2026-11-17", "2026-11-17"))["2026-11-17"];
	want(a.status === 200 && near(d.sleep_h, 3.5) && d.wake_time === "03:00", "first part: 3.5 h, wake 03:00", d);
	const b = await post(AH, second), c = await post(AH, first);
	want(b.status === 200 && c.status === 200, "-> 200", [b.text, c.text]);
	sent.ok += 3;
	d = (await days("2026-11-17", "2026-11-17"))["2026-11-17"];
	want(near(d.sleep_h, 6.75) && near(d.light_h, 4) && near(d.deep_h, 1) && near(d.rem_h, 1.75) && near(d.awake_h, 0.25) && d.bed_time === "23:30" && d.wake_time === "06:30",
		"second part merged by time: 6.75 h 23:30 -> 06:30 (not the later 3.25 h part); resending the first part keeps it", d);
	return "night split over two syncs: 3.5 h + 3.25 h -> 6.75 h (light 4, deep 1, rem 1.75, awake 0.25), 23:30 -> 06:30";
});

// A sleep app re-stages a night it already sent (boundaries move, stages change): the new export replaces the old
// segments over the stretch it covers. Overlapping segments in one export count once (awake wins), so the night is
// never longer than its wall-clock span.
await check("ingest_sleep_restage", async () => {
	const seg = (a, b, value) => ({ startDate: `${a} -0800`, endDate: `${b} -0800`, date: `${a} -0800`, qty: 0, value, source: "Sample Watch" });
	const night = (...segs) => hae([{ name: "sleep_analysis", units: "hr", data: segs }]);
	const v1 = night(seg("2026-11-03 23:00:00", "2026-11-04 02:50:00", "Core"), seg("2026-11-04 02:50:00", "2026-11-04 04:00:00", "Deep"), seg("2026-11-04 04:00:00", "2026-11-04 07:00:00", "REM"));
	const v2 = night(seg("2026-11-03 23:00:00", "2026-11-04 02:55:00", "Core"), seg("2026-11-04 02:55:00", "2026-11-04 04:10:00", "Deep"), seg("2026-11-04 04:10:00", "2026-11-04 07:00:00", "REM"));
	const v3 = night(seg("2026-11-03 23:00:00", "2026-11-04 07:00:00", "Asleep"));
	const r = [await post(AH, v1), await post(AH, v2)];
	let d = (await days("2026-11-04", "2026-11-04"))["2026-11-04"];
	want(near(d.sleep_h, 8) && near(d.light_h, 3.92) && near(d.deep_h, 1.25) && near(d.rem_h, 2.83) && d.bed_time === "23:00" && d.wake_time === "07:00",
		"boundary moved 02:50 -> 02:55: still 8 h (light 3.92, deep 1.25, rem 2.83), old stages replaced", d);
	r.push(await post(AH, v3));
	d = (await days("2026-11-04", "2026-11-04"))["2026-11-04"];
	want(near(d.sleep_h, 8) && d.deep_h == null && d.rem_h == null, "re-exported unstaged: 8 h asleep, the old staging gone", d);
	const overlap = night(seg("2026-11-04 22:50:00", "2026-11-05 05:10:00", "In Bed"), seg("2026-11-04 23:00:00", "2026-11-05 05:00:00", "Core"), seg("2026-11-05 01:00:00", "2026-11-05 01:30:00", "Awake"));
	r.push(await post(AH, overlap));
	want(r.every((x) => x.status === 200), "-> 200", r.map((x) => x.text));
	sent.ok += r.length;
	d = (await days("2026-11-05", "2026-11-05"))["2026-11-05"];
	want(near(d.sleep_h, 5.5) && near(d.light_h, 5.5) && near(d.awake_h, 0.5) && d.bed_time === "23:00" && d.wake_time === "05:00",
		"Awake inside Core counts once (5.5 h asleep + 0.5 awake = the 6 h span)", d);
	return "re-staged night 8 h (not 9+), re-exported unstaged 8 h (not 16), awake overlapping core 5.5 + 0.5 = 6 h span";
});

// The same Health Connect buckets sent with UTC times, then with local offsets (app setting or phone time zone change),
// are the same samples; finer buckets inside a stored one are already counted; a span over stored ones replaces them.
await check("ingest_hc_time_keys", async () => {
	const pay = (steps, kcal = []) => JSON.stringify({ timestamp: "2026-11-03T12:00:00Z", app_version: "0", timezone: "UTC",
		steps: steps.map(([s, e, count]) => ({ count, start_time: s, end_time: e })), ...(kcal.length ? { active_calories: kcal.map(([s, e, calories]) => ({ calories, start_time: s, end_time: e })) } : {}) });
	const utc = pay([["2026-11-02T16:00:00Z", "2026-11-02T16:15:00Z", 300], ["2026-11-02T16:15:00Z", "2026-11-02T16:30:00Z", 200]], [["2026-11-02T16:00:00Z", "2026-11-02T16:15:00Z", 412]]);
	const local = pay([["2026-11-02T08:00:00-08:00", "2026-11-02T08:15:00-08:00", 300], ["2026-11-02T08:15:00.000-08:00", "2026-11-02T08:30:00-08:00", 200]],
		[["2026-11-02T08:00:00-08:00", "2026-11-02T08:15:00-08:00", 412]]);
	const r = [await post(HC, utc), await post(HC, local)];
	let d = (await days("2026-11-02", "2026-11-02"))["2026-11-02"];
	want(d.steps === 500 && near(d.active_kcal, 412), "UTC then local-offset resend: steps 500, kcal 412 (not 1000 / 824)", d);
	r.push(await post(HC, pay([["2026-11-02T16:00:00Z", "2026-11-02T16:05:00Z", 999]])));
	d = (await days("2026-11-02", "2026-11-02"))["2026-11-02"];
	want(d.steps === 500, "a 5-min bucket inside a stored 15-min bucket is already counted", d.steps);
	r.push(await post(HC, pay([["2026-11-02T16:00:00Z", "2026-11-02T17:00:00Z", 800]])));
	want(r.every((x) => x.status === 200), "-> 200", r.map((x) => x.text));
	sent.ok += r.length;
	d = (await days("2026-11-02", "2026-11-02"))["2026-11-02"];
	want(d.steps === 800, "an hour over both stored buckets replaces them (800, not 1300)", d.steps);
	return "UTC <-> local offsets keyed by epoch ms: 500 steps / 412 kcal (not 1000 / 824); nested bucket not added; covering span replaces";
});

// Payload names that are also Object.prototype properties are just unknown names.
await check("ingest_proto_names", async () => {
	const a = await post(AH, `{"data":{"metrics":[{"name":"constructor","units":"count","data":[{"date":"2026-11-01 10:00:00 -0800","qty":1}]},
{"name":"__proto__","units":"count","data":[{"date":"2026-11-01 10:00:00 -0800","qty":1}]},{"name":"toString","units":"count","data":[{"date":"2026-11-01 10:00:00 -0800","qty":1}]},
{"name":"sleep_analysis","units":"hr","data":[{"startDate":"2026-11-01 01:00:00 -0800","endDate":"2026-11-01 02:00:00 -0800","value":"constructor"}]}]}}`);
	const b = await post(HC, `{"timestamp":"2026-11-03T12:00:00Z","constructor":[{}],"__proto__":[{}],"toString":[{}],"hasOwnProperty":[{}],
"sleep":[{"session_end_time":"2026-11-01T14:00:00Z","duration_seconds":3600,"stages":[{"stage":"constructor","start_time":"2026-11-01T13:00:00Z","end_time":"2026-11-01T14:00:00Z"}]}]}`);
	want(a.status === 200 && b.status === 200, "-> 200 (not 500)", [a.text, b.text]);
	sent.ok += 2;
	const ua = a.body.ignored.unknown, ub = b.body.ignored.unknown;
	want(ua.constructor === 1 && ua["__proto__"] === 1 && ua.toString === 1 && a.body.ignored.skipped === 1, "HAE: 3 unknown metrics counted, sleep stage 'constructor' skipped", a.body);
	want(ub.constructor === 1 && ub["__proto__"] === 1 && ub.toString === 1 && ub.hasOwnProperty === 1, "HC: 4 unknown types counted", b.body);
	return "constructor / __proto__ / toString / hasOwnProperty as metric, type or stage: 200, counted as unknown";
});

// Broken clocks: samples before 2000 or more than a day ahead are skipped; an HC span over 36 h is not a day's total.
await check("ingest_time_range", async () => {
	const f = new Date(Date.now() + 3 * 86400000).toISOString(), future = `${f.slice(0, 10)} ${f.slice(11, 19)} +0000`;
	const a = await post(AH, hae([{ name: "step_count", units: "count", data: [{ date: "1999-12-31 10:00:00 -0800", qty: 100 }, { date: future, qty: 100 },
		{ date: "2026-11-01 10:00:00 -0800", qty: 123 }] }]));
	const b = await post(HC, JSON.stringify({ timestamp: "2026-11-03T12:00:00Z", steps: [
		{ count: 100, start_time: "1999-12-31T10:00:00Z", end_time: "1999-12-31T10:15:00Z" },
		{ count: 50000, start_time: "2026-11-01T00:00:00-08:00", end_time: "2026-11-02T16:00:00-08:00" },
		{ count: 100, start_time: f, end_time: new Date(Date.parse(f) + 900000).toISOString() }], weight: [{ kilograms: 80, time: f }] }));
	want(a.status === 200 && b.status === 200, "-> 200", [a.text, b.text]);
	sent.ok += 2;
	want(a.body.ignored.skipped === 2 && b.body.ignored.skipped === 4, "HAE 1999 + 3 days ahead skipped; HC 1999, 40 h span, future bucket, future weight skipped", [a.body.ignored, b.body.ignored]);
	const d = (await days("2026-11-01", "2026-11-01"))["2026-11-01"];
	want(d.steps === 123, "only the in-range sample counted", d);
	return "HAE: 2 skipped (1999, +3 d); HC: 4 skipped (1999, 40 h span, +3 d bucket and weight); 2026-11-01 steps 123";
});

// Chunk 10b: phone time zone change. Health Connect "Daily" totals synced in Los Angeles, then the phone moves to New
// York and the app resends the same days with New York midnights: each day's total is the latest export's for that
// date; a day whose only record a New York day now covers is empty, not stale.
const hcZone = (tz, steps, kcal = []) => JSON.stringify({ timestamp: "2026-10-13T12:00:00Z", app_version: "0", timezone: tz,
	steps: steps.map(([s, e, count]) => ({ count, start_time: s, end_time: e })), ...(kcal.length ? { active_calories: kcal.map(([s, e, calories]) => ({ calories, start_time: s, end_time: e })) } : {}) });
await check("ingest_hc_zone_change", async () => {
	const la = (t) => `2026-10-${t}-07:00`, ny = (t) => `2026-10-${t}-04:00`;
	const r = [await post(HC, hcZone("America/Los_Angeles", [[la("09T22:00:00"), la("09T22:15:00"), 400], [la("10T00:00:00"), la("11T00:00:00"), 8000],
		[la("11T00:00:00"), la("12T00:00:00"), 9000], [la("12T00:00:00"), la("12T15:00:00"), 3000]], [[la("10T00:00:00"), la("11T00:00:00"), 300]]))];
	let d = await days("2026-10-09", "2026-10-12");
	want(d["2026-10-09"]?.steps === 400 && d["2026-10-10"]?.steps === 8000 && d["2026-10-11"]?.steps === 9000 && d["2026-10-12"]?.steps === 3000, "LA sync stored", d);
	const nyPay = hcZone("America/New_York", [[ny("10T00:00:00"), ny("11T00:00:00"), 7000], [ny("11T00:00:00"), ny("12T00:00:00"), 9500],
		[ny("12T00:00:00"), ny("12T18:00:00"), 3200]], [[ny("10T00:00:00"), ny("11T00:00:00"), 280]]);
	r.push(await post(HC, nyPay), await post(HC, nyPay));
	want(r.every((x) => x.status === 200), "-> 200", r.map((x) => x.text));
	sent.ok += r.length;
	d = await days("2026-10-09", "2026-10-12");
	want(d["2026-10-10"]?.steps === 7000 && d["2026-10-11"]?.steps === 9500 && d["2026-10-12"]?.steps === 3200 && near(d["2026-10-10"]?.active_kcal, 280),
		"NY totals replace the LA totals of the same dates (7000 / 9500 / 3200, kcal 280; not merged or moved to another day)", d);
	want(d["2026-10-09"] == null || d["2026-10-09"].steps == null, "the 9th's only record (22:00 LA = 01:00 NY on the 10th) is in NY's 10th: the 9th is empty, not 400", d["2026-10-09"]);
	return "LA days 8000 / 9000 / 3000 resent from NY: 7000 / 9500 / 3200 (kcal 280), resend unchanged, emptied day cleared";
});

// Health Auto Export day buckets (time grouping "Day"): each entry at 00:00 of its date. After a phone time zone change
// the same date is a different midnight instant; it is the same day bucket.
await check("ingest_hae_day_buckets", async () => {
	const steps = (data) => hae([{ name: "step_count", units: "count", data }]);
	const r = [await post(AH, steps([{ date: "2026-10-14 00:00:00 -0700", qty: 5000 }, { date: "2026-10-15 00:00:00 -0700", qty: 6000 }])),
		await post(AH, steps([{ date: "2026-10-14 00:00:00 -0400", qty: 7000 }]))];
	let d = await days("2026-10-14", "2026-10-15");
	want(d["2026-10-14"]?.steps === 7000 && d["2026-10-15"]?.steps === 6000, "the 14th resent from NY replaces it (7000, not 12000); the 15th kept", d);
	// Grouping changed: hourly buckets for the 16th, then the same day as a day bucket, then hourly again.
	r.push(await post(AH, steps([{ date: "2026-10-16 09:00:00 -0700", qty: 300 }, { date: "2026-10-16 10:00:00 -0700", qty: 200 }])));
	r.push(await post(AH, steps([{ date: "2026-10-16 00:00:00 -0700", qty: 900 }])));
	d = await days("2026-10-16", "2026-10-16");
	want(d["2026-10-16"]?.steps === 900, "a day bucket replaces the date's hourly buckets (900, not 1400)", d["2026-10-16"]);
	r.push(await post(AH, steps([{ date: "2026-10-16 09:00:00 -0700", qty: 350 }, { date: "2026-10-16 10:00:00 -0700", qty: 250 }])));
	want(r.every((x) => x.status === 200), "-> 200", r.map((x) => x.text));
	sent.ok += r.length;
	d = await days("2026-10-16", "2026-10-16");
	want(d["2026-10-16"]?.steps === 600, "hourly buckets replace the date's day bucket (600, not 1500)", d["2026-10-16"]);
	return "day bucket resent after a zone change 5000 -> 7000 (not 12000); grouping switch hourly 500 -> day 900 -> hourly 600";
});

// A re-staged night that moved: 23:00-07:00 resent as 22:30-06:30 (and then shorter, 22:30-06:00) keeps no old edge.
await check("ingest_sleep_moved", async () => {
	const seg = (a, b, value) => ({ startDate: `${a} -0700`, endDate: `${b} -0700`, date: `${a} -0700`, qty: 0, value, source: "Sample Watch" });
	const night = (...segs) => hae([{ name: "sleep_analysis", units: "hr", data: segs }]);
	const r = [await post(AH, night(seg("2026-10-19 23:00:00", "2026-10-20 03:00:00", "Core"), seg("2026-10-20 03:00:00", "2026-10-20 04:00:00", "Deep"), seg("2026-10-20 04:00:00", "2026-10-20 07:00:00", "REM")))];
	r.push(await post(AH, night(seg("2026-10-19 22:30:00", "2026-10-20 02:30:00", "Core"), seg("2026-10-20 02:30:00", "2026-10-20 03:30:00", "Deep"), seg("2026-10-20 03:30:00", "2026-10-20 06:30:00", "REM"))));
	let d = (await days("2026-10-20", "2026-10-20"))["2026-10-20"];
	want(near(d.sleep_h, 8) && near(d.light_h, 4) && near(d.deep_h, 1) && near(d.rem_h, 3) && d.bed_time === "22:30" && d.wake_time === "06:30",
		"moved night: 8 h 22:30 -> 06:30 (not 8.5 h to 07:00)", d);
	r.push(await post(AH, night(seg("2026-10-19 22:30:00", "2026-10-20 02:30:00", "Core"), seg("2026-10-20 02:30:00", "2026-10-20 03:30:00", "Deep"), seg("2026-10-20 03:30:00", "2026-10-20 06:00:00", "REM"))));
	want(r.every((x) => x.status === 200), "-> 200", r.map((x) => x.text));
	sent.ok += r.length;
	d = (await days("2026-10-20", "2026-10-20"))["2026-10-20"];
	want(near(d.sleep_h, 7.5) && near(d.rem_h, 2.5) && d.wake_time === "06:00", "re-staged shorter: 7.5 h to 06:00 replaces the 8 h night", d);
	return "23:00-07:00 resent as 22:30-06:30: 8 h, wake 06:30; then 22:30-06:00: 7.5 h";
});

// An HC raw record stored before migration 0007 (no times, seeded in hand.sql: 1200 steps on 2026-10-05) is replaced by
// a full-day total for its date instead of being added to it.
await check("ingest_hc_timeless", async () => {
	const la = (t) => `2026-10-${t}-07:00`;
	const r = await post(HC, hcZone("America/Los_Angeles", [[la("05T00:00:00"), la("06T00:00:00"), 6000]]));
	want(r.status === 200, "-> 200", r.text);
	sent.ok++;
	const d = (await days("2026-10-05", "2026-10-05"))["2026-10-05"];
	want(d.steps === 6000, "full-day total 6000 replaces the timeless record (not 7200)", d);
	return "timeless pre-0007 record 1200 + day total 6000 -> 6000";
});

// After a phone time zone change, the first Health Connect export's oldest day is partial (the app's 48 h window starts
// mid-day). A partial total replaces another zone's total of that date only when it covers it, else the fuller one stays.
await check("ingest_hc_zone_partial", async () => {
	const la = (t) => `2026-09-${t}-07:00`, ny = (t) => `2026-09-${t}-04:00`;
	const r = [await post(HC, hcZone("America/Los_Angeles", [[la("10T00:00:00"), la("11T00:00:00"), 8000], [la("11T00:00:00"), la("12T00:00:00"), 9000]]))];
	const nyPay = hcZone("America/New_York", [[ny("10T12:00:00"), ny("11T00:00:00"), 1200], [ny("11T00:00:00"), ny("12T00:00:00"), 9500],
		[ny("12T10:00:00"), ny("13T00:00:00"), 3000]]);
	r.push(await post(HC, nyPay), await post(HC, nyPay));
	let d = await days("2026-09-10", "2026-09-12");
	want(d["2026-09-10"]?.steps === 8000, "partial NY 10th (1200 from 12:00) does not replace the full LA 10th (8000)", d["2026-09-10"]);
	want(d["2026-09-11"]?.steps === 9500 && d["2026-09-12"]?.steps === 3000, "full NY 11th replaces LA's (9500); NY partial 12th stored (3000)", d);
	// A partial total that covers the other zone's partial total of that date replaces it (LA 06:00-24:00 covers NY 10:00-24:00 = LA 07:00-21:00).
	r.push(await post(HC, hcZone("America/Los_Angeles", [[la("12T06:00:00"), la("13T00:00:00"), 4000]])));
	want(r.every((x) => x.status === 200), "-> 200", r.map((x) => x.text));
	sent.ok += r.length;
	d = await days("2026-09-12", "2026-09-12");
	want(d["2026-09-12"]?.steps === 4000, "covering partial replaces it (4000, not 7000 or 3000)", d["2026-09-12"]);
	return "LA 10th 8000 kept against NY partial 1200; NY 11th 9500 replaces; covering partial 3000 -> 4000";
});

// Health Auto Export hourly buckets sent from New York while settings say Los Angeles: every bucket is dated by the
// phone's date as written, so the day's buckets stay together (the midnight one included) and none counts twice.
await check("ingest_hae_hourly_zone", async () => {
	const steps = (data) => hae([{ name: "step_count", units: "count", data }]);
	const pay = steps([{ date: "2026-09-19 23:00:00 -0400", qty: 30 }, { date: "2026-09-20 00:00:00 -0400", qty: 50 },
		{ date: "2026-09-20 01:00:00 -0400", qty: 50 }, { date: "2026-09-20 10:00:00 -0400", qty: 100 }]);
	const r = [await post(AH, pay), await post(AH, pay)];
	want(r.every((x) => x.status === 200), "-> 200", r.map((x) => x.text));
	sent.ok += r.length;
	const d = await days("2026-09-19", "2026-09-20");
	want(d["2026-09-20"]?.steps === 200 && d["2026-09-19"]?.steps === 30, "20th = 50 + 50 + 100 = 200 (phone's date), 19th = 30", d);
	return "NY hourly buckets with LA settings: 19th 30, 20th 200 (00:00 and 01:00 on the same day)";
});

await check("ingest_stream_cap", async () => {
	// Chunked body, no content-length, that never ends after 6 MB: the server must answer 413 without waiting for the end.
	const chunk = new Uint8Array(256 * 1024).fill(32);
	let sentBytes = 0;
	const body = new ReadableStream({ async pull(c) { if (sentBytes < 6 * 1024 * 1024) { c.enqueue(chunk); sentBytes += chunk.byteLength; } else await new Promise(() => {}); } });
	const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 15000);
	let status = "timeout";
	try {
		const r = await fetch(BASE + HC, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body, duplex: "half", signal: ac.signal });
		status = r.status;
		await r.text().catch(() => {});
	} catch (e) { status = ac.signal.aborted ? "timeout (body read whole before the size check)" : String(e); }
	clearTimeout(timer); ac.abort();
	want(status === 413, "unending chunked body -> 413 once past 5 MB", status);
	sent.err++;
	return "chunked body without content-length: 413 after 5 MB, read stops";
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
	const side = /Latest data<\/(?:div|h2)>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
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
	want(/Date range <strong>Default<\/strong>/.test(ing) && !/Since last sync/.test(ing) && /Resolution <strong>15 min<\/strong>/.test(ing) && /Count overlapping apps once/.test(ing),
		"guide: HAE date range Default (not Since last sync); HC steps/active calories 15 min + Count overlapping apps once");
	return "/favicon.ico SVG, icon linked on /, /console, /settings; settings ingest steps, Bearer first, HAE Default range, HC 15 min deduped";
});

await check("ingest_ratelimit", async () => {
	let last = 0;
	for (let i = 0; i < 32; i++) last = (await post(HC, "{}", { authorization: "Bearer wrong" })).status;
	const good = await post(HC, "{}");
	want(last === 429 && good.status === 200, "after 30 failed attempts -> 429; the right token still works", [last, good.status]);
	return "30 failed attempts per 10 min, then 429; right token unaffected";
});

process.exit(failedAny());
