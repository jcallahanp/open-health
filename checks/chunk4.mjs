// Chunk 4 round trips: medication protocol, dose log, adherence, bloodwork, corrections, routine duration_s.
// Usage: node checks/chunk4.mjs <base url>   (a local wrangler dev with LOCAL_NO_AUTH=1 and a fresh database).
// Prints one PASS/FAIL line per check; exit 1 on any FAIL. All data is fake (generic supplements and markers);
// dates are fixed in early 2025 (2025-03-01 is a Saturday).
import { check, client, failedAny, want } from "./lib.mjs";

const BASE = process.argv[2];
if (!BASE) { console.error("usage: node checks/chunk4.mjs <base url>"); process.exit(2); }
const { init, call } = client(BASE);
await init();

const proto = async (args) => (await call("get_med_protocol", args)).data;
const medOf = (p, name) => p.medications.find((m) => m.name.toLowerCase() === name.toLowerCase());
const upd = (args) => call("update_med_protocol", args);

await check("med_protocol", async () => {
	const c = await upd({ name: "Vitamin D", dose: 1000, unit: "IU", start: "2025-03-01", notes: "with breakfast" });
	want(!c.isError && c.data.status === "created" && c.data.row.dose === 1000 && c.data.row.schedule === "daily", "create Vitamin D 1000 IU daily", c.data);
	const again = await upd({ name: "vitamin d", dose: 1000, unit: "IU", start: "2025-03-01", notes: "with breakfast" });
	want(again.data.status === "unchanged", "same add again (other case) is unchanged", again.data);
	const ch = await upd({ name: "Vitamin D", dose: 2000, start: "2025-03-10" });
	want(ch.data.status === "changed" && ch.data.row.dose === 2000 && ch.data.row.unit === "IU" && ch.data.row.start === "2025-03-10"
		&& ch.data.previous.end === "2025-03-09" && ch.data.row.notes === "with breakfast", "dose change starts a new row from 03-10, old row ends 03-09, unit/notes carry", ch.data);
	const re = await upd({ name: "Vitamin D", dose: 2000, start: "2025-03-10" });
	want(re.data.status === "unchanged", "same dose change again is unchanged", re.data);
	const hist = (await proto({ name: "Vitamin D", history: true })).rows;
	want(hist.length === 2 && hist[0].end === "2025-03-09" && hist[1].end === null, "history has exactly 2 rows", hist);
	const past = await proto({ date: "2025-03-05" });
	want(medOf(past, "Vitamin D")?.dose === 1000, "03-05 still shows the old dose 1000", past);
	const up = past.upcoming.find((r) => r.name === "Vitamin D");
	want(up?.upcoming === true && up.dose === 2000 && up.start === "2025-03-10", "03-05 flags the 2000 row as upcoming", past.upcoming);
	want(medOf(await proto({ date: "2025-03-15" }), "Vitamin D")?.dose === 2000, "03-15 shows 2000");
	const n = await upd({ name: "Vitamin D", notes: "with lunch", start: "2025-03-10" });
	want(n.data.status === "updated" && n.data.row.notes === "with lunch" && (await proto({ name: "Vitamin D", history: true })).rows.length === 2, "notes-only change edits the row, no new row", n.data);
	const bad = await upd({ name: "Vitamin D", days: ["Mon"], every_n_days: 3 });
	want(bad.isError, "days and every_n_days together refused", bad.data);
	const nodose = await upd({ name: "Brand New", unit: "mg" });
	want(nodose.isError, "new medication without dose refused", nodose.data);
	return "create; idempotent add; dose change = new row (old ends day before, carry-over); idempotent change; past day keeps old dose; upcoming flagged; notes edit in place; bad input refused";
});

await check("med_stop_restart", async () => {
	await upd({ name: "Magnesium", dose: 400, unit: "mg", start: "2025-03-01" });
	const st = await upd({ name: "Magnesium", stop: true, end: "2025-03-10" });
	want(st.data.status === "stopped" && st.data.last_day === "2025-03-10", "stop with last day 03-10", st.data);
	const st2 = await upd({ name: "Magnesium", stop: true, end: "2025-03-10" });
	want(st2.data.status === "already_stopped", "stop again is already_stopped", st2.data);
	const mid = await proto({ date: "2025-03-12" });
	want(!medOf(mid, "Magnesium") && mid.stopped?.some((s) => s.name === "Magnesium" && s.last_day === "2025-03-10"), "03-12: not in medications, listed as stopped", mid);
	want(medOf(await proto({ date: "2025-03-05" }), "Magnesium")?.dose === 400, "03-05 still shows 400 mg");
	const rs = await upd({ name: "Magnesium", start: "2025-03-15" });
	want(rs.data.status === "restarted" && rs.data.row.dose === 400 && rs.data.row.unit === "mg" && rs.data.row.end === null, "restart from 03-15 carries 400 mg", rs.data);
	const hist = (await proto({ name: "Magnesium", history: true })).rows;
	want(hist.length === 2 && hist[0].end === "2025-03-10" && hist[1].start === "2025-03-15", "two rows: stopped one and restart", hist);
	want(!medOf(await proto({ date: "2025-03-12" }), "Magnesium"), "the stopped days stay off after the restart");
	const pz = await upd({ name: "Magnesium", dose: 0, start: "2025-03-20" });
	want(pz.data.status === "changed" && pz.data.row.paused === true, "dose 0 = paused (new row)", pz.data);
	const pd = medOf(await proto({ date: "2025-03-21" }), "Magnesium");
	want(pd?.paused === true && pd.due_on_date === 0, "paused day: due 0", pd);
	return "stop sets last day; stop again already_stopped; stopped days off; restart = new row carrying dose; dose 0 paused, not due";
});

await check("med_adherence", async () => {
	await upd({ name: "Creatine", dose: 5, unit: "g", every_n_days: 2, start: "2025-03-01" });
	await upd({ name: "Fish Oil", dose: 1, unit: "capsule", days: ["Mon", "Wed", "Fri"], times_per_day: 2, start: "2025-03-01" });
	const p = medOf(await proto({ date: "2025-03-03" }), "Creatine");
	want(p.every_n_days === 2 && p.due_on_date === 1, "Creatine every 2 days, due on 03-03", p);
	const l1 = await call("log_medication", { name: "creatine", taken_at: "2025-03-01T08:00" });
	want(l1.data.status === "logged" && l1.data.rows[0].dose === 5 && l1.data.rows[0].unit === "g" && l1.data.rows[0].name === "Creatine", "dose without amount takes protocol dose/unit/name", l1.data);
	await call("log_medication", { name: "Creatine", dose: 5, taken_at: "2025-03-03T08:00" });
	await call("log_medication", { name: "Fish Oil", taken_at: "2025-03-03T08:00" });
	await call("log_medication", { name: "Fish Oil", taken_at: "2025-03-03T20:00" });
	await call("log_medication", { name: "Fish Oil", taken_at: "2025-03-05T08:00" });
	const c = (await call("get_med_log", { start_date: "2025-03-01", end_date: "2025-03-07", name: "Creatine" })).data;
	const cd = c.days.filter((d) => d.meds.length).map((d) => `${d.date}:${d.meds[0].status}`).join(" ");
	want(cd === "2025-03-01:taken 2025-03-03:taken 2025-03-05:missed 2025-03-07:missed", "Creatine every-2-days due days and status", cd);
	want(c.summary[0].due === 4 && c.summary[0].taken === 2 && c.summary[0].missed === 2 && c.summary[0].adherence_pct === 50, "Creatine summary 2/4", c.summary);
	const f = (await call("get_med_log", { start_date: "2025-03-01", end_date: "2025-03-07", name: "fish oil" })).data;
	const fd = f.days.filter((d) => d.meds.length).map((d) => `${d.date}:${d.meds[0].due}/${d.meds[0].taken}/${d.meds[0].missed}`).join(" ");
	want(fd === "2025-03-03:2/2/0 2025-03-05:2/1/1 2025-03-07:2/0/2", "Fish Oil Mon/Wed/Fri x2 due/taken/missed", fd);
	want(f.count === 3 && f.doses.every((d) => d.entry_id), "3 doses listed with entry_id", f);
	return `Creatine every 2 days: ${cd}; Fish Oil Mon/Wed/Fri 2x: ${fd}; summary 50%`;
});

let medEntry;
await check("med_duplicate_guard", async () => {
	const a = await call("log_medication", { name: "Vitamin D", taken_at: "2025-03-12T08:00" });
	want(a.data.status === "logged" && a.data.rows[0].dose === 2000, "logged with protocol dose 2000 (row in effect 03-12)", a.data);
	medEntry = a.data.entry_id;
	const b = await call("log_medication", { name: "Vitamin D", taken_at: "2025-03-12T09:30" });
	want(b.data.status === "possible_duplicate" && b.data.written === false && b.data.entry_id === medEntry, "same dose 90 min later -> possible_duplicate", b.data);
	const f = await call("log_medication", { name: "Vitamin D", taken_at: "2025-03-12T09:30", force: true });
	want(f.data.status === "logged", "force writes", f.data);
	const later = await call("log_medication", { name: "Vitamin D", taken_at: "2025-03-12T13:00" });
	want(later.data.status === "logged", "same dose 5 h later is not a duplicate", later.data);
	const other = await call("log_medication", { name: "Vitamin D", dose: 1000, taken_at: "2025-03-12T08:10" });
	want(other.data.status === "logged", "another dose amount is not a duplicate", other.data);
	const e1 = await call("log_medication", { name: "Magnesium", dose: 400, taken_at: "2025-03-02T21:00", entry_id: "chk-med-1" });
	const e2 = await call("log_medication", { name: "Magnesium", dose: 400, taken_at: "2025-03-02T21:00", entry_id: "chk-med-1" });
	want(e1.data.status === "logged" && e2.data.status === "already_logged" && e2.data.written === false, "entry_id retry already_logged", e2.data);
	const fut = await call("log_medication", { name: "Vitamin D", taken_at: "2099-01-01T08:00" });
	want(fut.isError, "future taken_at refused", fut.data);
	const unk = await call("log_medication", { name: "Unlisted Herb", dose: 1, unit: "tab", taken_at: "2025-03-02T08:00" });
	want(unk.data.status === "logged" && unk.data.warnings?.length, "unknown medication logged with a warning", unk.data);
	return "re-send within 2 h -> possible_duplicate (nothing written); force writes; 5 h later and other dose log; entry_id idempotent; future refused";
});

let labA;
await check("bloodwork", async () => {
	const results = [
		{ marker: "CRP", value_text: "<5", unit: "mg/L", ref_high: 5, group: "Inflammation" },
		{ marker: "HbA1c", value: 6.1, unit: "%", ref_low: 4, ref_high: 6 },
		{ marker: "HDL", value_text: "35", unit: "mg/dL", ref_low: 40 },
		{ marker: "LDL", value_text: "130", unit: "mg/dL", ref_high: 100, group: "Lipids" },
	];
	const a = await call("log_bloodwork", { date: "2025-02-10", lab: "Example Lab", results });
	want(a.data.status === "logged" && a.data.markers_written === 4, "4 markers logged in one entry", a.data);
	labA = a.data.entry_id;
	const crp = a.data.rows.find((r) => r.marker === "CRP");
	want(crp.value_text === "<5" && crp.value === 5 && crp.flag === "normal", "'<5' kept as text, value 5, flag normal", crp);
	const fl = Object.fromEntries(a.data.rows.map((r) => [r.marker, r.flag]));
	want(fl.HbA1c === "high" && fl.HDL === "low" && fl.LDL === "high", "flags high/low", fl);
	const re = await call("log_bloodwork", { date: "2025-02-10", lab: "Example Lab", results });
	want(re.data.status === "already_logged" && re.data.written === false && re.data.entry_id === labA, "re-send without entry_id returns the earlier entry", re.data);
	const cnt = (await call("get_bloodwork", { start_date: "2025-02-10", end_date: "2025-02-10" })).data.count;
	want(cnt === 4, "still 4 rows after re-send", cnt);
	const b = await call("log_bloodwork", { date: "2025-04-10", results: [{ marker: "LDL", value: 110, unit: "mg/dL", ref_high: 100 }, { marker: "CRP", value_text: "<1", unit: "mg/L", ref_high: 5 }], entry_id: "chk-lab-2" });
	const b2 = await call("log_bloodwork", { date: "2025-04-10", results: [{ marker: "LDL", value: 110 }], entry_id: "chk-lab-2" });
	want(b.data.status === "logged" && b2.data.status === "already_logged", "entry_id retry already_logged", b2.data);
	const t = (await call("get_bloodwork", { marker: "ldl" })).data;
	want(t.trend?.length === 2 && t.trend[0].value === 130 && t.trend[1].value === 110 && t.change.delta === -20, "LDL trend 130 -> 110", t);
	const all = (await call("get_bloodwork", {})).data;
	const latest = Object.fromEntries(all.latest.map((r) => [r.marker, `${r.value_text}:${r.flag}`]));
	want(all.latest.length === 4 && latest.CRP === "<1:normal" && latest.LDL === "110:high" && latest.HDL === "35:low", "latest per marker with flags", latest);
	const g = (await call("get_bloodwork", { group: "lipids" })).data;
	want(g.count === 1 && g.results[0].marker === "LDL", "group filter", g);
	const bad = await call("log_bloodwork", { date: "2025-02-11", results: [{ marker: "LDL", value_text: "pending" }] });
	want(bad.isError, "no number refused", bad.data);
	return "many markers one entry_id; '<5' text kept, value 5, flag; low/high flags; re-send found, not duplicated; trend + latest; group filter";
});

await check("corrections", async () => {
	const u = await call("update_entry", { kind: "med_log", entry_id: medEntry, changes: { dose: 2500, notes: "corrected" } });
	want(!u.isError && u.data.status === "updated" && u.data.rows[0].dose === 2500, "med_log dose updated", u.data);
	const d = await call("delete_entry", { kind: "med_log", entry_id: medEntry });
	want(d.data.status === "deleted" && d.data.rows_deleted === 1, "med_log deleted", d.data);
	const left = (await call("get_med_log", { start_date: "2025-03-12", end_date: "2025-03-12", name: "Vitamin D" })).data.doses;
	want(!left.some((x) => x.entry_id === medEntry), "deleted dose gone", left);
	const nomark = await call("update_entry", { kind: "bloodwork", entry_id: labA, changes: { value_text: "<3" } });
	want(nomark.isError && /marker/.test(nomark.data.message), "per-marker change without marker refused", nomark.data);
	const vt = await call("update_entry", { kind: "bloodwork", entry_id: labA, marker: "crp", changes: { value_text: "<3" } });
	want(vt.data.status === "updated" && vt.data.rows.length === 1 && vt.data.rows[0].value === 3 && vt.data.rows[0].value_text === "<3", "value_text '<3' sets value 3", vt.data);
	const v = await call("update_entry", { kind: "bloodwork", entry_id: labA, marker: "HbA1c", changes: { value: 5.4 } });
	want(v.data.rows[0].value_text === "5.4" && v.data.rows[0].flag === "normal", "value alone sets value_text, flag recomputed", v.data);
	const lab = await call("update_entry", { kind: "bloodwork", entry_id: labA, changes: { lab: "Other Lab" } });
	want(lab.data.status === "updated" && lab.data.rows_changed === 4, "lab changes the whole entry", lab.data);
	const wrong = await call("update_entry", { kind: "meal", entry_id: "x", marker: "LDL", changes: { kcal: 1 } });
	want(wrong.isError, "marker on kind meal refused", wrong.data);
	const dm = await call("delete_entry", { kind: "bloodwork", entry_id: labA, marker: "HDL" });
	want(dm.data.rows_deleted === 1 && dm.data.rows_left_in_entry === 3, "delete one marker", dm.data);
	const da = await call("delete_entry", { kind: "bloodwork", entry_id: labA });
	want(da.data.rows_deleted === 3, "delete the rest", da.data);
	want((await call("get_bloodwork", { start_date: "2025-02-10", end_date: "2025-02-10" })).data.count === 0, "entry gone");
	return "med_log update + delete; bloodwork per-marker update (value_text<->value in step), whole-entry lab change, marker delete, entry delete";
});

await check("routine_duration", async () => {
	const c = await call("create_routine", { name: "Core", items: [{ exercise: "Plank", sets: 3, duration_s: 60, rest_s: 30 }, { exercise: "Crunch", sets: 3, rep_min: 15 }] });
	want(c.data.status === "created", "create Core", c.data);
	const it = (await call("get_routines", { name: "core" })).data.routines[0].items;
	want(it[0].duration_s === 60 && it[0].sets === 3 && it[1].duration_s === null, "plank 3 x 60 s round trip", it);
	const bad = await call("create_routine", { name: "Bad", items: [{ exercise: "Plank", duration_s: 0 }] });
	want(bad.isError, "duration_s 0 refused", bad.data);
	return "create_routine/get_routines duration_s (plank 3 x 60 s)";
});

// Fixes after the chunk 4 checker (each failed on the old code).
const addD = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const today = (await call("get_med_log", {})).data.today;

await check("med_restart_today", async () => {
	await upd({ name: "Zinc", dose: 15, unit: "mg", start: addD(today, -5) });
	const st = await upd({ name: "Zinc", stop: true, end: today });
	want(st.data.status === "stopped" && st.data.last_day === today, "stop with last day today", st.data);
	want(!medOf(await proto({ date: addD(today, 1) }), "Zinc"), "tomorrow: not in effect after the stop");
	const rs = await upd({ name: "Zinc", start: today });
	want(rs.data.status === "restarted" && rs.data.row.end === null && rs.data.row.dose === 15, "restart from today reopens it", rs.data);
	want(medOf(await proto({ date: addD(today, 1) }), "Zinc")?.dose === 15, "tomorrow: in effect again");
	return "stop end=today then restart from today -> restarted, in effect again";
});

await check("med_every_n_anchor", async () => {
	await upd({ name: "Electrolyte", dose: 1, unit: "tab", every_n_days: 2, start: "2025-03-01" });
	const ch = await upd({ name: "Electrolyte", dose: 2, start: "2025-03-04" });
	want(ch.data.status === "changed", "dose change on a rest day", ch.data);
	const g = (await call("get_med_log", { start_date: "2025-03-01", end_date: "2025-03-08", name: "electrolyte" })).data;
	const due = g.days.filter((d) => d.meds.some((m) => m.due)).map((d) => d.date).join(" ");
	want(due === "2025-03-01 2025-03-03 2025-03-05 2025-03-07", "every 2 days keeps the cycle across the dose change", due);
	want(medOf(await proto({ date: "2025-03-05" }), "Electrolyte")?.due_on_date === 1, "03-05 due (cycle from 03-01)");
	await upd({ name: "Electrolyte", stop: true, end: "2025-03-08" });
	await upd({ name: "Electrolyte", start: "2025-03-12" });
	const g2 = (await call("get_med_log", { start_date: "2025-03-12", end_date: "2025-03-15", name: "Electrolyte" })).data;
	const due2 = g2.days.filter((d) => d.meds.some((m) => m.due)).map((d) => d.date).join(" ");
	want(due2 === "2025-03-12 2025-03-14", "a restart after a stop starts a new cycle", due2);
	return `due ${due}; after restart ${due2}`;
});

await check("med_stop_visible", async () => {
	await upd({ name: "Probiotic", dose: 1, unit: "cap" });
	const st = await upd({ name: "Probiotic", stop: true });
	want(st.data.status === "stopped" && st.data.last_day === today, "stop on the day it started: last day today", st.data);
	const p = await proto({ name: "Probiotic", date: addD(today, 1) });
	want(p.status !== "not_found" && p.stopped?.some((s) => s.name === "Probiotic" && s.last_day === today), "tomorrow: still listed as stopped", p);
	await upd({ name: "Iron", dose: 18, unit: "mg", start: addD(today, 10) });
	const si = await upd({ name: "Iron", stop: true });
	want(si.data.status === "stopped", "planned-only stop", si.data);
	const all = await proto({});
	want(all.stopped?.some((s) => s.name === "Iron") && !all.upcoming.some((u) => u.name === "Iron"), "planned-only stop: listed as stopped, not upcoming", all);
	const again = await upd({ name: "Iron", stop: true });
	want(again.data.status === "already_stopped", "stop again already_stopped", again.data);
	return "stop on start day keeps a row ending today; stopped plan stays listed as stopped";
});

await check("med_backdated_stop", async () => {
	await upd({ name: "Biotin", dose: 10, unit: "mcg", start: "2025-03-01" });
	await upd({ name: "Biotin", dose: 20, start: "2025-03-10" });
	const st = await upd({ name: "Biotin", stop: true, end: "2025-03-05" });
	want(st.isError && /2025-03-10/.test(st.text), "stop before a row that already started refused", st.data);
	const hist = (await proto({ name: "Biotin", history: true })).rows;
	want(hist.length === 2 && hist[1].dose === 20 && hist[1].start === "2025-03-10", "the 03-10 row is kept", hist);
	return "backdated stop does not delete a row that was in force";
});

await check("med_paused_log", async () => {
	const l = await call("log_medication", { name: "Magnesium", taken_at: "2025-03-21T08:00" });
	want(l.data.status === "logged" && l.data.warnings?.some((w) => /paused/.test(w)) && l.data.rows[0].dose === 400, "paused day: logged with last dose 400 and a paused warning", l.data);
	return "log on a paused day -> logged + warning";
});

await check("med_adherence_today", async () => {
	await upd({ name: "Omega", dose: 1, unit: "cap", times_per_day: 2, start: addD(today, -2) });
	for (const d of [addD(today, -2), addD(today, -1)]) for (const t of ["T08:00", "T20:00"]) await call("log_medication", { name: "Omega", taken_at: d + t });
	const s = (await call("get_med_log", { start_date: addD(today, -2), end_date: today, name: "Omega" })).data.summary[0];
	want(s.adherence_pct === 100 && s.left === 2 && s.missed === 0, "doses left today do not lower adherence", s);
	return `due ${s.due}, taken ${s.taken}, left ${s.left}, ${s.adherence_pct}%`;
});

await check("bloodwork_fixes", async () => {
	const p = await call("log_bloodwork", { date: "2025-05-01", results: [{ marker: "Platelets", value_text: "1,234,567", unit: "/uL" }] });
	want(p.data.rows?.[0]?.value === 1234567, "'1,234,567' parses to 1234567", p.data);
	const l = await call("log_bloodwork", { date: "2025-06-01", results: [{ marker: "ldl", value: 95, unit: "mg/dL", ref_high: 100 }] });
	want(l.data.status === "logged" && l.data.rows[0].marker === "LDL", "'ldl' stored with the first-seen spelling LDL", l.data);
	const re = await call("log_bloodwork", { date: "2025-06-01", results: [{ marker: "LDL", value: 95, unit: "mg/dL", ref_high: 100 }] });
	want(re.data.status === "already_logged", "re-send in another case is already_logged", re.data);
	const t = (await call("get_bloodwork", { marker: "Ldl" })).data;
	want(t.trend?.length === 2 && t.trend[1].value === 95, "trend across spellings", t.trend);
	const lat = (await call("get_bloodwork", {})).data.latest.filter((r) => r.marker.toLowerCase() === "ldl");
	want(lat.length === 1 && lat[0].marker === "LDL" && lat[0].value === 95, "one latest LDL, first-seen spelling", lat);
	return "thousands separators; case-insensitive markers with first-seen spelling (dedupe, trend, latest)";
});

// Fixes after the chunk 4 recheck (each failed on the old code).
await check("med_restart_cancelled_plan", async () => {
	await upd({ name: "Folate", dose: 1, unit: "mg", start: addD(today, 14) });
	const st = await upd({ name: "Folate", stop: true });
	want(st.data.status === "stopped", "stop a plan before it begins", st.data);
	const rs = await upd({ name: "Folate" });
	want(rs.data.status === "restarted" && rs.data.row.start === today && rs.data.row.end === null && rs.data.row.dose === 1, "restart today: open-ended row carrying 1 mg", rs.data);
	want(medOf(await proto({ date: addD(today, 30) }), "Folate")?.dose === 1, "in effect a month later (no hidden end)");
	const hist = (await proto({ name: "Folate", history: true })).rows;
	want(hist.length === 1 && hist[0].start === today, "the cancelled plan row is gone", hist);
	return "plan stopped before it began, restarted today -> open-ended, in effect later, cancelled row removed";
});

await check("med_restart_cancelled_start_day", async () => {
	await upd({ name: "Inositol", dose: 2, unit: "g", start: addD(today, 10) });
	await upd({ name: "Inositol", stop: true });
	const rs = await upd({ name: "Inositol", start: addD(today, 10) });
	want(rs.data.status === "restarted" && rs.data.row.start === addD(today, 10) && rs.data.row.end === null, "restart on the cancelled start day takes effect", rs.data);
	want(medOf(await proto({ date: addD(today, 12) }), "Inositol")?.dose === 2, "in effect after that day");
	const all = await proto({});
	want(all.upcoming.some((u) => u.name === "Inositol") && !all.stopped?.some((s) => s.name === "Inositol"), "today: upcoming, not stopped", all);
	return "restart on the cancelled plan's own start day -> restarted, in effect";
});

await check("bloodwork_many_markers", async () => {
	const results = Array.from({ length: 150 }, (_, i) => ({ marker: `Marker ${i + 1}`, value: i + 1, unit: "u" }));
	const r = await call("log_bloodwork", { date: "2025-07-01", results });
	want(!r.isError && r.data.status === "logged" && r.data.markers_written === 150, "150 markers in one entry logged", r.isError ? r.text : r.data.status);
	const again = await call("log_bloodwork", { date: "2025-07-01", results });
	want(again.data.status === "already_logged", "re-send of 150 markers is already_logged", again.isError ? again.text : again.data.status);
	return "150 markers logged (name lookup in chunks of 100); re-send found";
});

process.exit(failedAny());
