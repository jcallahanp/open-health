// Chunk 10a known-issue fixes: entry_id contract (guard + guidance), meds taper / stop moved, seed created_at in UTC.
// Usage: node checks/chunk10a.mjs <base url>   (a local wrangler dev with LOCAL_NO_AUTH=1 and a fresh database).
// Prints one PASS/FAIL line per check; exit 1 on any FAIL. All data is fake.
import { readFileSync } from "node:fs";
import { check, client, failedAny, want } from "./lib.mjs";
import { demoSeed } from "../src/demo-seed.js";

const BASE = process.argv[2];
if (!BASE) { console.error("usage: node checks/chunk10a.mjs <base url>"); process.exit(2); }
const { init, call } = client(BASE);
await init();
const addD = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const today = (await call("get_med_log", {})).data.today;

await check("dup_guard", async () => {
	// Yesterday 07:00: always in the past (today 07:00 is in the future between midnight and 07:00 and is refused).
	const day = addD(today, -1);
	const meal = { description: "Check oats with fake berries", meal_type: "breakfast", logged_at: `${day}T07:00`, kcal: 300, protein_g: 10, carbs_g: 50, fat_g: 6 };
	const a = await call("log_meal", meal);
	want(a.data.status === "logged" && a.data.entry_id, "first send without entry_id is logged", a.data);
	const b = await call("log_meal", meal);
	want(b.data.status === "possible_duplicate" && b.data.written === false && b.data.entry_id === a.data.entry_id, "identical second send -> possible_duplicate", b.data);
	const c = await call("log_meal", { ...meal, entry_id: a.data.entry_id });
	want(c.data.status === "already_logged" && c.data.written === false, "retry with the returned entry_id -> already_logged", c.data);
	const n = (await call("get_meals", { start_date: day, end_date: day })).data;
	const rows = JSON.stringify(n).split("Check oats with fake berries").length - 1;
	want(rows === 1, "one meal stored", rows);
	return "log_meal x2 without entry_id -> possible_duplicate; retry with returned entry_id -> already_logged; one row";
});

await check("entry_id_guidance", async () => {
	const r = await fetch(`${BASE}/mcp`, {
		method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "checks", version: "1" } } }),
	});
	const t = await r.text();
	const ins = JSON.parse(t.trimStart().startsWith("{") ? t : t.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).pop()).result.instructions;
	const bad = /entry_id on every log_\*|own entry_id on every/i;
	want(!bad.test(ins) && /leave entry_id out on a first send/i.test(ins) && /only to retry/i.test(ins), "instructions: omit on first send, reuse only on retry", ins);
	const { data } = await (async () => {
		const res = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) });
		const x = await res.text();
		return { data: JSON.parse(x.trimStart().startsWith("{") ? x : x.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).pop()) };
	})();
	const tools = Object.fromEntries(data.result.tools.map((x) => [x.name, x]));
	const missing = ["log_meal", "log_body_reading", "log_medication", "log_workout", "log_bloodwork"]
		.filter((n) => !/leave it out on a first send/.test(tools[n].description) || !/only to retry/.test(tools[n].description) || /Generated if absent/.test(tools[n].inputSchema.properties.entry_id.description));
	want(!missing.length, "every log_* description states the entry_id contract", missing);
	want(!tools.log_bloodwork.inputSchema.properties.force && /no force/.test(tools.log_bloodwork.description), "log_bloodwork: no force, says so");
	const agents = readFileSync("AGENTS.md", "utf8"), skill = readFileSync("skills/open-health/SKILL.md", "utf8");
	for (const [f, s] of [["AGENTS.md", agents], ["SKILL.md", skill]]) {
		want(!/fresh `entry_id` \(any unique string\) per|own `entry_id` \(any unique string\) with each|"entry_id": "a1b2c3"|entry_id: "<new id>"/.test(s), `${f}: no 'send a fresh entry_id each call' advice or examples`);
		want(/Leave `entry_id` out on a first send/.test(s) && /only to retry/.test(s), `${f}: omit on first send, reuse only on retry`);
		want(/`log_bloodwork` has no `force`/.test(s), `${f}: says log_bloodwork has no force`);
	}
	return "instructions, 5 log_* descriptions, AGENTS.md, SKILL.md: omit entry_id first, reuse only on retry; log_bloodwork has no force";
});

const upd = (args) => call("update_med_protocol", args);
const proto = async (args) => (await call("get_med_protocol", args)).data;
const medOf = (p, name) => p.medications.find((m) => m.name.toLowerCase() === name.toLowerCase());

await check("med_taper", async () => {
	await upd({ name: "Taper Check", dose: 400, unit: "mg", start: addD(today, -5) });
	const st = await upd({ name: "Taper Check", stop: true, end: addD(today, 10) });
	want(st.data.status === "stopped" && st.data.last_day === addD(today, 10), "planned stop in 10 days", st.data);
	const ch = await upd({ name: "Taper Check", dose: 200, start: addD(today, 3) });
	want(ch.data.status === "changed" && ch.data.row.dose === 200 && ch.data.row.end === addD(today, 10) && ch.data.previous?.end === addD(today, 2),
		"dose change before the stop: changed, new row ends on the planned stop", ch.data);
	want(medOf(await proto({ date: addD(today, 5) }), "Taper Check")?.dose === 200, "in 5 days: 200 mg");
	const after = await proto({ date: addD(today, 11) });
	want(!medOf(after, "Taper Check") && after.stopped?.some((s) => s.name === "Taper Check" && s.last_day === addD(today, 10)), "after the stop: stopped", after);
	const hist = (await proto({ name: "Taper Check", history: true })).rows;
	want(hist.length === 2 && hist[0].dose === 400 && hist[0].end === addD(today, 2) && !hist[0].stopped && hist[1].stopped, "two rows: 400 to day 2, 200 stopped on day 10", hist);
	const again = await upd({ name: "Taper Check", stop: true, end: addD(today, 10) });
	want(again.data.status === "already_stopped", "same stop again: already_stopped", again.data);
	return "planned stop kept under a dose change (taper); reply changed";
});

await check("med_taper_repeat", async () => {
	// The rule table in update_med_protocol: inside a stopped row, a call with dose/schedule/notes keeps the stop.
	await upd({ name: "Repeat Check", dose: 400, unit: "mg", start: addD(today, -5) });
	await upd({ name: "Repeat Check", stop: true, end: addD(today, 10) });
	const t1 = await upd({ name: "Repeat Check", dose: 200, start: addD(today, 3) });
	want(t1.data.status === "changed", "taper: changed", t1.data);
	const t2 = await upd({ name: "Repeat Check", dose: 200, start: addD(today, 3) });
	want(t2.data.status === "unchanged" && t2.data.row.end === addD(today, 10) && t2.data.row.stopped, "same taper again: unchanged, stop kept", t2.data);
	await upd({ name: "Same Check", dose: 400, unit: "mg", start: addD(today, -5) });
	await upd({ name: "Same Check", stop: true, end: addD(today, 10) });
	const s = await upd({ name: "Same Check", dose: 400, start: addD(today, 3) });
	want(s.data.status === "unchanged", "dose already in effect, before the stop: unchanged", s.data);
	for (const n of ["Repeat Check", "Same Check"]) {
		const p = await proto({ date: addD(today, 11) });
		want(!medOf(p, n) && p.stopped?.some((x) => x.name === n && x.last_day === addD(today, 10)), `${n}: still stopped after day 10`, p);
	}
	return "repeat taper -> unchanged; same dose before the stop -> unchanged; both keep the stop";
});

await check("med_cancel_stop", async () => {
	// Resending the dose under a planned stop keeps it and the reply says how to cancel; name only cancels it.
	await upd({ name: "Cancel Check", dose: 400, unit: "mg", start: addD(today, -5) });
	await upd({ name: "Cancel Check", stop: true, end: addD(today, 10) });
	const u = await upd({ name: "Cancel Check", dose: 400 });
	want(u.data.status === "unchanged" && u.data.message?.includes(addD(today, 10)) && /name only/.test(u.data.message), "dose resent: unchanged, message names the stop and 'name only'", u.data);
	const c = await upd({ name: "Cancel Check" });
	want(c.data.status === "restarted" && c.data.row.end == null && !c.data.row.stopped, "name only: stop cancelled", c.data);
	want(medOf(await proto({ date: addD(today, 11) }), "Cancel Check")?.dose === 400, "in effect after the old stop day");
	// Taper row that starts later: the hint gives its start, and name + that start cancels the stop.
	await upd({ name: "Cancel Taper", dose: 400, unit: "mg", start: addD(today, -5) });
	await upd({ name: "Cancel Taper", stop: true, end: addD(today, 10) });
	await upd({ name: "Cancel Taper", dose: 200, start: addD(today, 3) });
	const t = await upd({ name: "Cancel Taper", dose: 200, start: addD(today, 3) });
	want(t.data.status === "unchanged" && t.data.message?.includes(`start ${addD(today, 3)}`), "repeat taper: hint gives the taper row's start", t.data);
	const tc = await upd({ name: "Cancel Taper", start: addD(today, 3) });
	want(tc.data.status === "restarted" && medOf(await proto({ date: addD(today, 11) }), "Cancel Taper")?.dose === 200, "name + start cancels the stop: 200 mg after day 10", tc.data);
	const desc = (await (async () => {
		const res = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }) });
		const x = await res.text();
		return JSON.parse(x.trimStart().startsWith("{") ? x : x.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).pop());
	})()).result.tools.find((x) => x.name === "update_med_protocol").description;
	want(/To CANCEL a planned stop: send name only/.test(desc) && /To RESTART after a stop/.test(desc), "description: how to cancel a stop and how to restart");
	return "dose resent under a stop -> unchanged + 'send name only' hint; name only cancels; taper hint gives start";
});

await check("med_change_on_stop_day", async () => {
	await upd({ name: "Last Day Check", dose: 400, unit: "mg", start: addD(today, -5) });
	await upd({ name: "Last Day Check", stop: true, end: addD(today, 10) });
	const c = await upd({ name: "Last Day Check", dose: 100, start: addD(today, 10) });
	want(c.data.status === "changed" && c.data.row.start === addD(today, 10) && c.data.row.end === addD(today, 10) && c.data.row.stopped,
		"dose change on the stop day: changed, a one-day row that keeps the stop", c.data);
	want(medOf(await proto({ date: addD(today, 10) }), "Last Day Check")?.dose === 100, "day 10: 100 mg");
	const p = await proto({ date: addD(today, 11) });
	want(!medOf(p, "Last Day Check") && p.stopped?.some((x) => x.name === "Last Day Check" && x.last_day === addD(today, 10)), "day 11: stopped", p);
	return "change dated on the stop's last day -> one-day row, stop kept";
});

await check("med_change_before_first", async () => {
	await upd({ name: "Early Check", dose: 5, unit: "mg", start: addD(today, 5) });
	const e = await upd({ name: "Early Check", dose: 2, start: today });
	want(e.data.status !== "restarted" && e.data.row.end === addD(today, 4), "a row before the first one is not 'restarted'", e.data);
	return `status ${e.data.status}, ends the day before the first row`;
});

await check("med_stop_moved", async () => {
	await upd({ name: "Move Check", dose: 1, unit: "tab", start: addD(today, -3) });
	await upd({ name: "Move Check", stop: true, end: addD(today, 3) });
	const mv = await upd({ name: "Move Check", stop: true, end: addD(today, 8) });
	want(mv.data.status === "stop moved" && mv.data.last_day === addD(today, 8), "later stop over a planned stop moves it", mv.data);
	want(medOf(await proto({ date: addD(today, 6) }), "Move Check")?.dose === 1, "in effect on day 6");
	want(!medOf(await proto({ date: addD(today, 9) }), "Move Check"), "off on day 9");
	await upd({ name: "Past Check", dose: 1, unit: "tab", start: addD(today, -20) });
	await upd({ name: "Past Check", stop: true, end: addD(today, -10) });
	const past = await upd({ name: "Past Check", stop: true, end: addD(today, 5) });
	want(past.data.status === "already_stopped", "a stop that already happened is not moved", past.data);
	return "planned stop moved later (stop moved); a past stop stays (already_stopped)";
});

await check("seed_created_at_utc", async () => {
	const bad = [];
	for (const timezone of ["Asia/Tokyo", "America/New_York"]) {
		const sql = demoSeed({ now: "2026-07-15T12:00", timezone }).find((s) => s.startsWith("INSERT INTO meals"));
		const m = /'(\d{4}-\d\d-\d\dT\d\d:\d\d)',[^\n]*'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)'\)/.exec(sql);
		const local = m[1], created = m[2];
		const off = timezone === "Asia/Tokyo" ? 9 : -4; // July: JST +9, EDT -4
		const want_ = new Date(Date.parse(`${local}:00Z`) - off * 3600000).toISOString().slice(0, 19) + "Z";
		if (created !== want_) bad.push(`${timezone}: ${local} -> ${created}, want ${want_}`);
	}
	want(!bad.length, "seed created_at is real UTC", bad);
	return "Tokyo and New York meals: created_at = local time converted to UTC";
});

process.exit(failedAny());
