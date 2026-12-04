// Chunk 2 round trips: every nutrition and body tool over real MCP JSON-RPC.
// Usage: node checks/chunk2.mjs <base url>   (a local wrangler dev with LOCAL_NO_AUTH=1, a fresh database
// with checks/fixtures/chunk2_daily.sql applied). Prints one PASS/FAIL line per check; exit 1 on any FAIL.
// All data is fake. Dates are fixed in March 2025 so totals are exact.
const BASE = process.argv[2];
if (!BASE) { console.error("usage: node checks/chunk2.mjs <base url>"); process.exit(2); }

let failed = 0;
const line = (ok, name, msg) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${msg}`); if (!ok) failed = 1; };

// --- MCP client ---
let headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
let rpcId = 0;
async function rpc(method, params) {
	const r = await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }), signal: AbortSignal.timeout(30000) });
	const text = await r.text();
	const body = text.trimStart().startsWith("{") ? text : text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).pop();
	return { res: r, msg: JSON.parse(body) };
}
async function init() {
	const { res, msg } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "checks", version: "1" } });
	headers["mcp-protocol-version"] = msg.result.protocolVersion;
	const sid = res.headers.get("mcp-session-id");
	if (sid) headers["mcp-session-id"] = sid;
}
// A tools/call: { isError, data } where data is the parsed JSON text.
async function call(name, args = {}) {
	const { msg } = await rpc("tools/call", { name, arguments: args });
	if (msg.error) return { isError: true, data: { rpc_error: msg.error } };
	const t = msg.result?.content?.[0]?.text ?? "";
	let data; try { data = JSON.parse(t); } catch { data = t; }
	return { isError: !!msg.result.isError, data };
}

// A check group: runs fn, which throws (via want) on the first wrong result.
async function check(name, fn) {
	try { line(true, name, await fn()); } catch (e) { line(false, name, e.message); }
}
function want(cond, what, got) {
	if (!cond) throw new Error(`${what}${got !== undefined ? ` (got ${JSON.stringify(got).slice(0, 300)})` : ""}`);
}
const near = (a, b, eps = 0.051) => typeof a === "number" && Math.abs(a - b) < eps;
const meals = async (start, end) => (await call("get_meals", { start_date: start, end_date: end })).data.meals;

const MEALS = [
	{ description: "Overnight oats with blueberries", meal_type: "breakfast", logged_at: "2025-03-01T08:00", kcal: 420, protein_g: 18, carbs_g: 68, fat_g: 9, fiber_g: 9, sugar_g: 14, sodium_mg: 150 },
	{ description: "Chicken rice bowl", meal_type: "lunch", logged_at: "2025-03-01T12:30", kcal: 650, protein_g: 48, carbs_g: 70, fat_g: 18, fiber_g: 4, sugar_g: 3, sodium_mg: 980 },
	{ description: "Salmon with roast potatoes", meal_type: "dinner", logged_at: "2025-03-01T19:00", kcal: 720, protein_g: 45, carbs_g: 55, fat_g: 32 },
	{ description: "Greek yogurt with honey", meal_type: "breakfast", logged_at: "2025-03-02T07:45", kcal: 310, protein_g: 25, carbs_g: 35, fat_g: 8, sugar_g: 30 },
	{ description: "Turkey sandwich", meal_type: "lunch", logged_at: "2025-03-02T13:00", kcal: 540, protein_g: 35, carbs_g: 52, fat_g: 20, sodium_mg: 1200 },
	{ description: "Lentil soup", meal_type: "lunch", logged_at: "2025-03-03T12:00", kcal: 480, protein_g: 26, carbs_g: 62, fat_g: 12, fiber_g: 16, entry_id: "chk-meal-lentil" },
	{ description: "Steak salad", meal_type: "dinner", logged_at: "2025-03-03T18:30", kcal: 610, protein_g: 52, carbs_g: 18, fat_g: 36 },
	{ description: "Protein shake", meal_type: "snack", logged_at: "2025-03-04T16:00", kcal: 220, protein_g: 40, carbs_g: 8, fat_g: 3 },
];

await init();
const ids = {};

await check("settings", async () => {
	const r = await call("set_settings", { timezone: "America/Chicago", units: "imperial" });
	want(!r.isError && r.data.units === "imperial", "set_settings imperial + America/Chicago", r.data);
	const bad = await call("set_settings", { timezone: "Mars/Base" });
	want(bad.isError && bad.data.status === "error", "bad time zone is an isError result", bad);
	return "imperial + America/Chicago set; bad tz -> isError: true";
});

await check("goals", async () => {
	for (const g of [
		{ goal: "kcal", target: 2200, since: "2025-03-01" }, { goal: "protein", target: 150, since: "2025-03-01" },
		{ goal: "kcal", target: 2000, since: "2025-03-03" }, { goal: "weight", target: 175, since: "2025-03-01" },
	]) {
		const r = await call("set_goal", g);
		want(!r.isError && r.data.status === "set", `set_goal ${JSON.stringify(g)}`, r.data);
	}
	const again = await call("set_goal", { goal: "protein", target: 160, since: "2025-03-01" });
	want(again.data.status === "updated", "same goal + since overwrites (updated)", again.data);
	await call("set_goal", { goal: "protein", target: 150, since: "2025-03-01" });
	const d2 = (await call("get_goals", { date: "2025-03-02" })).data.goals;
	const d3 = (await call("get_goals", { date: "2025-03-03" })).data.goals;
	want(d2.kcal.target === 2200 && d3.kcal.target === 2000 && d3.kcal.since === "2025-03-03", "kcal 2200 on 03-02, 2000 from 03-03", { d2, d3 });
	want(d3.protein.target === 150 && d3.protein.unit === "g", "protein 150 g carries on", d3);
	want(d3.weight.target === 175 && d3.weight.unit === "lb", "weight goal shown in lb (imperial)", d3.weight);
	const kg = (await call("get_goals", { date: "2025-03-03", unit: "kg" })).data.goals.weight;
	want(near(kg.target, 79.4), "weight goal 175 lb = 79.4 kg", kg);
	const hist = (await call("get_goals", { history: true })).data.history;
	want(hist.length === 4, "history has 4 rows (overwrite kept one row)", hist);
	return "kcal 2200 -> 2000 from 03-03; protein 150 g; weight 175 lb = 79.4 kg; overwrite = updated; history 4 rows";
});

await check("log_meal", async () => {
	for (const m of MEALS) {
		const r = await call("log_meal", m);
		want(!r.isError && r.data.status === "logged" && r.data.written === true, `log ${m.description}`, r.data);
		ids[m.description] = r.data.entry_id;
	}
	const got = await meals("2025-03-01", "2025-03-04");
	want(got.length === 8, "8 meals over 4 days", got.length);
	const bowl = got.find((x) => x.description === "Chicken rice bowl");
	want(bowl.kcal === 650 && bowl.protein_g === 48 && bowl.logged_at === "2025-03-01T12:30" && bowl.sodium_mg === 980 && bowl.entry_id, "round trip of fields", bowl);
	const salmon = got.find((x) => x.description.startsWith("Salmon"));
	want(salmon.fiber_g === null, "not given = null, not 0", salmon);
	const one = (await call("get_meals", { entry_id: "chk-meal-lentil" })).data.meals;
	want(one.length === 1 && one[0].fiber_g === 16, "get_meals by entry_id", one);
	const mid = await meals("2025-03-02", "2025-03-02");
	want(mid.length === 2, "range 03-02 only has 2 meals", mid.length);
	return "8 meals across 03-01..03-04 logged and read back (fields, nulls, by entry_id, by day)";
});

await check("idempotent", async () => {
	const lentil = MEALS.find((m) => m.entry_id);
	const r = await call("log_meal", lentil);
	want(!r.isError && r.data.status === "already_logged" && r.data.written === false && r.data.rows.length === 1, "retry with same entry_id -> already_logged", r.data);
	const diff = await call("log_meal", { ...lentil, kcal: 999 });
	want(diff.data.status === "already_logged" && diff.data.written === false && diff.data.differences?.[0]?.field === "kcal", "retry with other values: nothing written, differences listed", diff.data);
	const n = (await meals("2025-03-03", "2025-03-03")).length;
	want(n === 2, "still 2 meals on 03-03", n);
	const b1 = await call("log_body_reading", { weight: 80.1, unit: "kg", measured_at: "2025-03-04T07:00", entry_id: "chk-body-1" });
	const b2 = await call("log_body_reading", { weight: 80.1, unit: "kg", measured_at: "2025-03-04T07:00", entry_id: "chk-body-1" });
	want(b1.data.status === "logged" && b2.data.status === "already_logged" && b2.data.written === false, "body reading retry -> already_logged", b2.data);
	const rd = (await call("get_body_readings", { start_date: "2025-03-04", end_date: "2025-03-04" })).data.readings;
	want(rd.length === 1, "one body row for entry chk-body-1", rd.length);
	return "same entry_id again (meal and body reading): already_logged, written false, row counts unchanged";
});

await check("duplicate", async () => {
	const bowl = { ...MEALS[1] };
	const r = await call("log_meal", bowl);
	want(!r.isError && r.data.status === "possible_duplicate" && r.data.written === false && r.data.entry_id === ids["Chicken rice bowl"], "same meal within 2 h -> possible_duplicate", r.data);
	const near30 = await call("log_meal", { ...bowl, description: "  chicken   RICE bowl ", logged_at: "2025-03-01T13:00" });
	want(near30.data.status === "possible_duplicate", "same meal (case/space differ) 30 min apart -> possible_duplicate", near30.data);
	want((await meals("2025-03-01", "2025-03-01")).length === 3, "nothing written");
	const other = await call("log_meal", { ...bowl, logged_at: "2025-03-01T17:00" });
	want(other.data.status === "logged", "same meal 4.5 h later is a second meal", other.data);
	const forced = await call("log_meal", { ...bowl, force: true });
	want(forced.data.status === "logged" && forced.data.written === true, "force=true writes", forced.data);
	want((await meals("2025-03-01", "2025-03-01")).length === 5, "5 meals on 03-01 now");
	for (const id of [other.data.entry_id, forced.data.entry_id]) await call("delete_entry", { kind: "meal", entry_id: id });
	want((await meals("2025-03-01", "2025-03-01")).length === 3, "cleanup back to 3");
	const bd = await call("log_body_reading", { weight: 80.1, unit: "kg", measured_at: "2025-03-04T07:20" });
	want(bd.data.status === "possible_duplicate" && bd.data.written === false, "same body values 20 min apart -> possible_duplicate", bd.data);
	return "re-send -> possible_duplicate (nothing written); 4.5 h later -> logged; force=true -> logged; body readings too";
});

await check("units", async () => {
	const a = await call("log_body_reading", { weight: 180.4, measured_at: "2025-03-01T07:10" }); // imperial default -> lb
	want(a.data.status === "logged", "log 180.4 lb", a.data);
	const row = a.data.rows[0];
	ids.body180 = a.data.entry_id;
	want(near(row.weight_kg, 81.8) && row.weight === 180.4 && row.weight_unit === "lb", "180.4 lb stored as 81.8 kg, shown 180.4 lb", row);
	const b = await call("log_body_reading", { weight: 81.2, unit: "kg", body_fat_pct: 18.5, measured_at: "2025-03-02T07:05", source: "scale" });
	want(b.data.rows[0].weight_kg === 81.2 && b.data.rows[0].weight === 81.2 && b.data.rows[0].weight_unit === "kg", "81.2 kg stored 81.2 kg, reply in the unit given", b.data.rows[0]);
	const lb = (await call("get_body_readings", { start_date: "2025-03-02", end_date: "2025-03-02" })).data.readings[0];
	want(lb.weight === 179 && lb.weight_unit === "lb", "read back with settings default (imperial): 179.0 lb", lb);
	const kg = (await call("get_body_readings", { start_date: "2025-03-01", end_date: "2025-03-01", unit: "kg" })).data.readings[0];
	want(kg.weight === 81.8 && kg.weight_unit === "kg", "read back in kg: 81.8", kg);
	return "180.4 lb -> 81.8 kg (stored 81.83) -> 180.4 lb; 81.2 kg -> 179.0 lb; unit param overrides settings";
});

await check("body", async () => {
	const bp = await call("log_body_reading", { systolic: 122, diastolic: 78, pulse: 64, measured_at: "2025-03-02T08:00", source: "cuff" });
	want(bp.data.status === "logged" && bp.data.rows[0].weight === null, "blood pressure only", bp.data);
	const late = await call("log_body_reading", { weight: 179.0, measured_at: "2025-03-02T21:00" });
	want(late.data.status === "logged", "evening weigh-in", late.data);
	const all = (await call("get_body_readings", { start_date: "2025-03-01", end_date: "2025-03-04" })).data;
	want(all.count === 5 && all.readings.map((r) => r.measured_at).join() === "2025-03-01T07:10,2025-03-02T07:05,2025-03-02T08:00,2025-03-02T21:00,2025-03-04T07:00", "5 readings oldest first", all.readings.map((r) => r.measured_at));
	want(all.readings[2].systolic === 122 && all.readings[2].source === "cuff" && all.readings[1].body_fat_pct === 18.5, "values round trip", all.readings);
	const half = await call("log_body_reading", { systolic: 120 });
	want(half.isError, "systolic without diastolic refused", half.data);
	const none = await call("log_body_reading", {});
	want(none.isError, "empty reading refused", none.data);
	return "weight, body fat, BP + pulse readings logged; 5 read back oldest first; half BP and empty refused";
});

await check("daily_metrics", async () => {
	const d = (await call("get_daily_metrics", { start_date: "2025-03-01", end_date: "2025-03-04" })).data.days;
	const by = Object.fromEntries(d.map((x) => [x.date, x]));
	want(d.length === 4, "4 days (3 daily rows + 03-04 with only a reading)", d.map((x) => x.date));
	want(by["2025-03-01"].weight_kg === 82 && by["2025-03-01"].weight_from === "daily" && by["2025-03-01"].steps === 8432, "03-01 keeps the daily weight 82.0 kg (not the reading)", by["2025-03-01"]);
	want(near(by["2025-03-02"].weight, 179.0) && by["2025-03-02"].weight_from === "body_reading" && by["2025-03-02"].sleep_h === 6.4, "03-02 empty daily weight -> latest reading of the day (21:00, 179.0 lb)", by["2025-03-02"]);
	want(by["2025-03-03"].weight === null && by["2025-03-03"].steps === 6020, "03-03 no weight anywhere -> null", by["2025-03-03"]);
	want(by["2025-03-04"].weight_kg === 80.1 && by["2025-03-04"].steps === undefined, "03-04 only a reading", by["2025-03-04"]);
	return "daily rows merged with latest body-reading weight when daily weight empty; daily weight wins when set";
});

await check("nutrition_summary", async () => {
	const s = (await call("get_nutrition_summary", { start_date: "2025-03-01", end_date: "2025-03-05" })).data;
	const by = Object.fromEntries(s.days.map((x) => [x.date, x]));
	want(s.days.length === 5 && s.days_logged === 4, "5 days, 4 with meals", s);
	const d1 = by["2025-03-01"];
	want(d1.meals === 3 && d1.totals.kcal === 1790 && d1.totals.protein_g === 111 && d1.totals.fat_g === 59 && d1.totals.sodium_mg === 1130, "03-01 totals 1790 kcal, 111 g protein", d1);
	want(d1.goals.kcal === 2200 && d1.vs_goal.kcal.diff === -410 && d1.vs_goal.protein.diff === -39, "03-01 vs 2200 kcal goal: -410", d1.vs_goal);
	want(by["2025-03-02"].totals.kcal === 850 && by["2025-03-02"].goals.kcal === 2200, "03-02 850 vs 2200", by["2025-03-02"]);
	want(by["2025-03-03"].totals.kcal === 1090 && by["2025-03-03"].goals.kcal === 2000 && by["2025-03-03"].vs_goal.kcal.diff === -910, "03-03 1090 vs NEW goal 2000", by["2025-03-03"]);
	want(by["2025-03-05"].meals === 0 && by["2025-03-05"].totals.kcal === null && by["2025-03-05"].goals.kcal === 2000, "empty day still listed with its goal", by["2025-03-05"]);
	want(s.daily_average.kcal === 987.5 && s.average_days.kcal === 4, "average kcal over 4 days = 987.5", s.daily_average);
	await call("set_goal", { goal: "protein", target: null, since: "2025-03-04" });
	const s2 = (await call("get_nutrition_summary", { start_date: "2025-03-03", end_date: "2025-03-04" })).data.days;
	want(s2[0].goals.protein === 150 && s2[1].goals.protein === undefined, "protein goal removed from 03-04 on", s2.map((x) => x.goals));
	return "03-01 1790/2200 kcal, 03-03 1090/2000 (goal changed mid-range), empty day listed, avg 987.5; removed goal drops out";
});

await check("bounds", async () => {
	const cases = [
		["log_meal 25000 kcal", "log_meal", { ...MEALS[0], kcal: 25000, logged_at: "2025-02-20T08:00" }],
		["log_meal protein -5", "log_meal", { ...MEALS[0], protein_g: -5, logged_at: "2025-02-20T08:00" }],
		["log_meal future time", "log_meal", { ...MEALS[0], logged_at: "2099-01-01T08:00" }],
		["log_meal bad time", "log_meal", { ...MEALS[0], logged_at: "03/01/2025 8am" }],
		["log_meal Feb 30", "log_meal", { ...MEALS[0], logged_at: "2025-02-30T08:00" }],
		["log_meal empty description", "log_meal", { ...MEALS[0], description: "   ", logged_at: "2025-02-20T08:00" }],
		["weight 1800 lb", "log_body_reading", { weight: 1800, measured_at: "2025-02-20T07:00" }],
		["weight 8 kg", "log_body_reading", { weight: 8, unit: "kg", measured_at: "2025-02-20T07:00" }],
		["systolic 30", "log_body_reading", { systolic: 30, diastolic: 20, measured_at: "2025-02-20T07:00" }],
		["set_goal 25000 kcal", "set_goal", { goal: "kcal", target: 25000 }],
		["set_goal protein in mg", "set_goal", { goal: "protein", target: 150, unit: "mg" }],
		["set_goal weight 900 lb", "set_goal", { goal: "weight", target: 900 }],
		["update_entry kcal 25000", "update_entry", { kind: "meal", entry_id: "chk-meal-lentil", changes: { kcal: 25000 } }],
	];
	for (const [what, tool, args] of cases) {
		const r = await call(tool, args);
		want(r.isError && r.data.status === "error" && /Nothing (written|changed)/.test(r.data.message), `${what} refused as isError with 'Nothing written/changed'`, r.data);
	}
	want((await meals("2025-02-20", "2025-02-20")).length === 0, "nothing written on 02-20");
	const lentil = (await call("get_meals", { entry_id: "chk-meal-lentil" })).data.meals[0];
	want(lentil.kcal === 480, "lentil kcal unchanged", lentil);
	const warn = await call("log_meal", { description: "Mystery bar", meal_type: "snack", logged_at: "2025-03-05T10:00", kcal: 900, protein_g: 10, carbs_g: 20, fat_g: 5 });
	want(warn.data.status === "logged" && warn.data.warnings?.length === 1, "kcal vs macros mismatch logged with a warning", warn.data);
	await call("delete_entry", { kind: "meal", entry_id: warn.data.entry_id });
	return `${cases.length} typos refused (isError, nothing written); macro mismatch logged with warning`;
});

await check("update_entry", async () => {
	const before = (await call("get_meals", { entry_id: "chk-meal-lentil" })).data.meals[0];
	const r = await call("update_entry", { kind: "meal", entry_id: "chk-meal-lentil", changes: { kcal: 500, protein_g: 28 } });
	want(!r.isError && r.data.status === "updated" && r.data.changes.length === 2, "update kcal + protein", r.data);
	const after = (await call("get_meals", { entry_id: "chk-meal-lentil" })).data.meals[0];
	const changed = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
	want(changed.sort().join() === "kcal,protein_g" && after.kcal === 500 && after.protein_g === 28, "only kcal and protein_g changed", { changed, after });
	const same = await call("update_entry", { kind: "meal", entry_id: "chk-meal-lentil", changes: { kcal: 500 } });
	want(same.data.status === "unchanged", "same value again -> unchanged", same.data);
	const clr = await call("update_entry", { kind: "meal", entry_id: "chk-meal-lentil", changes: { fiber_g: null, logged_at: "2025-03-03T12:15" } });
	const c2 = (await call("get_meals", { entry_id: "chk-meal-lentil" })).data.meals[0];
	want(clr.data.status === "updated" && c2.fiber_g === null && c2.logged_at === "2025-03-03T12:15" && c2.description === "Lentil soup", "null clears; time moves; rest kept", c2);
	const s = (await call("get_nutrition_summary", { start_date: "2025-03-03", end_date: "2025-03-03" })).data.days[0];
	want(s.totals.kcal === 1110, "summary follows the correction (1090 + 20)", s.totals);
	const bw = await call("update_entry", { kind: "body_reading", entry_id: ids.body180, changes: { weight: 181 } });
	want(bw.data.status === "updated" && near(bw.data.rows[0].weight_kg, 82.1) && bw.data.rows[0].weight === 181, "body weight 181 lb -> 82.1 kg", bw.data);
	const bad = await call("update_entry", { kind: "meal", entry_id: "chk-meal-lentil", changes: { weight: 3 } });
	want(bad.isError, "field of another kind refused", bad.data);
	const blank = await call("update_entry", { kind: "meal", entry_id: "chk-meal-lentil", changes: { description: "" } });
	want(blank.isError, "required field cannot be cleared", blank.data);
	const bpHalf = await call("update_entry", { kind: "body_reading", entry_id: ids.body180, changes: { systolic: 120 } });
	want(bpHalf.isError, "row check: systolic without diastolic refused", bpHalf.data);
	const missing = await call("update_entry", { kind: "meal", entry_id: "no-such-entry", changes: { kcal: 1 } });
	want(missing.isError && missing.data.status === "not_found", "unknown entry_id -> not_found", missing.data);
	return "kcal+protein changed, every other field identical; null clears; summary follows; body weight in lb; bad field/blank/half BP/unknown id refused";
});

await check("delete_entry", async () => {
	const shake = ids["Protein shake"];
	const r = await call("delete_entry", { kind: "meal", entry_id: shake });
	want(!r.isError && r.data.status === "deleted" && r.data.rows_deleted === 1 && r.data.rows[0].description === "Protein shake", "delete the shake", r.data);
	want((await meals("2025-03-04", "2025-03-04")).length === 0, "03-04 has no meals now");
	const again = await call("delete_entry", { kind: "meal", entry_id: shake });
	want(again.isError && again.data.status === "not_found", "second delete -> not_found", again.data);
	const b = await call("delete_entry", { kind: "body_reading", entry_id: "chk-body-1" });
	want(b.data.status === "deleted", "delete a body reading", b.data);
	const rd = (await call("get_body_readings", { start_date: "2025-03-04", end_date: "2025-03-04" })).data.readings;
	want(rd.length === 0, "reading gone", rd);
	const wrongKind = await call("delete_entry", { kind: "body_reading", entry_id: "chk-meal-lentil" });
	want(wrongKind.isError && (await call("get_meals", { entry_id: "chk-meal-lentil" })).data.meals.length === 1, "kind is respected: meal not deleted via body_reading", wrongKind.data);
	return "meal and body reading deleted and gone; repeat -> not_found; wrong kind deletes nothing";
});

process.exit(failed);
