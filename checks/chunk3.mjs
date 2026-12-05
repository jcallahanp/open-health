// Chunk 3 round trips: routines, workout logging, history, corrections, plus calendar-date validation.
// Usage: node checks/chunk3.mjs <base url>   (a local wrangler dev with LOCAL_NO_AUTH=1 and a fresh database).
// Prints one PASS/FAIL line per check; exit 1 on any FAIL. All data is fake; dates are fixed in April 2025.
import { check, client, failedAny, near, want } from "./lib.mjs";

const BASE = process.argv[2];
if (!BASE) { console.error("usage: node checks/chunk3.mjs <base url>"); process.exit(2); }
const { init, call } = client(BASE);
await init();

const D1 = "2025-04-07", D2 = "2025-04-10";
const day = async (date, extra = {}) => (await call("get_workouts", { start_date: date, end_date: date, ...extra })).data;
const exOf = (d, name) => d.days[0]?.exercises.find((e) => e.exercise.toLowerCase() === name.toLowerCase());
const ids = {};

// Session 1, first call (kg): warm-ups, a top single @ RPE 8, then 5 x 8 back-offs of the SAME exercise, a dropset chain,
// a timed plank and a 5 km run.
const S1 = {
	date: D1, routine: "Lower A", unit: "kg",
	exercises: [
		{ exercise: "Back Squat", sets: [
			{ set_type: "warmup", weight: 60, reps: 5 }, { set_type: "warmup", weight: 100, reps: 3 },
			{ weight: 140, reps: 1, rpe: 8 },
		] },
		{ exercise: "Back Squat", sets: Array.from({ length: 5 }, () => ({ weight: 120, reps: 8, rpe: 8 })) },
		{ exercise: "Leg Press", sets: [
			{ weight: 200, reps: 10, rpe: 9 }, { set_type: "dropset", weight: 150, reps: 8 }, { set_type: "dropset", weight: 100, reps: 8 },
		] },
		{ exercise: "Plank", sets: [{ duration_s: 60 }, { duration_s: 45, set_type: "failure" }] },
		{ exercise: "Run", sets: [{ distance_m: 5000, duration_s: 1500, notes: "easy pace" }] },
	],
};
// Session 1, second call the same day (lb): set numbers continue.
const S1b = {
	date: D1, routine: "Lower A", unit: "lb",
	exercises: [
		{ exercise: "back squat", sets: [{ weight: 225, reps: 5 }] },
		{ exercise: "Romanian Deadlift", sets: [{ weight: 225, reps: 8 }, { weight: 225, reps: 8 }, { weight: 225, reps: 8, rpe: 9 }] },
	],
};
// Session 2 (kg) with entry_id: a heavy warm-up that must not count, the best e1RM set, a failure set.
const S2 = {
	date: D2, routine: "Lower A", unit: "kg", entry_id: "chk-wo-2",
	exercises: [
		{ exercise: "Back Squat", sets: [
			{ set_type: "warmup", weight: 180, reps: 1 }, { weight: 130, reps: 6, rpe: 8.5 }, { set_type: "failure", weight: 125, reps: 4 },
		] },
		{ exercise: "Run", sets: [{ distance_m: 3000, duration_s: 960 }] },
	],
};

await check("routines", async () => {
	const items = [
		{ exercise: "Back Squat", sets: 1, rep_min: 1, target_weight: 140, target_rpe: 8, rest_s: 240, notes: "top single" },
		{ exercise: "Back Squat", sets: 5, rep_min: 8, target_weight: 120, rest_s: 150, notes: "back-offs" },
		{ exercise: "Romanian Deadlift", sets: 3, rep_min: 8, rep_max: 10, target_weight: 100 },
		{ exercise: "Plank", sets: 2, notes: "60 s" },
	];
	const c = await call("create_routine", { name: "Lower A", unit: "kg", items });
	want(!c.isError && c.data.status === "created" && c.data.routine.items.length === 4, "create Lower A with 4 items", c.data);
	const g = (await call("get_routines", { name: "lower a" })).data.routines[0];
	const it = g.items;
	want(it.map((x) => x.exercise).join() === "Back Squat,Back Squat,Romanian Deadlift,Plank" && it.map((x) => x.order).join() === "1,2,3,4", "items in order, squat twice", it);
	want(it[0].reps === "1" && it[0].target_rpe === 8 && it[0].target_weight === 140 && it[1].sets === 5 && it[1].reps === "8" && it[2].reps === "8-10" && it[3].target_weight === null, "item fields round trip", it);
	const lb = (await call("get_routines", { name: "Lower A", unit: "lb" })).data.routines[0].items;
	want(near(lb[0].target_weight, 308.6), "140 kg target shown as 308.6 lb", lb[0]);
	const up = await call("create_routine", { name: "LOWER A", unit: "lb", items: [{ exercise: "Front Squat", sets: 3, rep_min: 5, target_weight: 185 }] });
	want(up.data.status === "replaced" && up.data.routine.items.length === 1 && up.data.routine.items[0].target_weight === 185, "same name (other case) replaces; reply in the unit given", up.data);
	const kg = (await call("get_routines", { name: "lower a" })).data.routines[0].items[0];
	want(near(kg.target_weight, 83.9), "185 lb stored, read back as 83.9 kg (metric default)", kg);
	const all = (await call("get_routines", {})).data;
	want(all.count === 1, "still one routine after upsert", all);
	await call("create_routine", { name: "Lower A", unit: "kg", items });
	const tmp = await call("create_routine", { name: "Upper B", items: [{ exercise: "Bench Press", sets: 3, rep_min: 5 }] });
	want(tmp.data.status === "created", "create Upper B", tmp.data);
	const del = await call("delete_routine", { name: "upper b" });
	want(!del.isError && del.data.status === "deleted" && del.data.routine.items.length === 1, "delete Upper B returns it", del.data);
	const gone = await call("get_routines", { name: "Upper B" });
	want(gone.isError && gone.data.status === "not_found", "deleted routine not found", gone.data);
	const bad = await call("create_routine", { name: "Bad", items: [{ exercise: "Curl", rep_min: 12, rep_max: 8 }] });
	want(bad.isError && /Nothing written/.test(bad.data.message) && (await call("get_routines", {})).data.count === 1, "rep_max < rep_min refused, nothing written", bad.data);
	return "create (squat twice: top single + 5x8), read in order, lb display, case-insensitive upsert replaces items, delete, bad range refused";
});

await check("log_workout", async () => {
	const a = await call("log_workout", S1);
	want(!a.isError && a.data.status === "logged" && a.data.sets_written === 14, "session 1 call 1: 14 sets logged", a.data);
	ids.s1 = a.data.entry_id;
	want(a.data.rows.every((r) => r.entry_id === ids.s1), "all sets share one entry_id", a.data.rows);
	const sq = a.data.rows.filter((r) => r.exercise === "Back Squat");
	want(sq.map((r) => r.set_no).join() === "1,2,3,4,5,6,7,8" && sq[0].set_type === "warmup" && sq[2].set_type === "normal", "squat set_no 1..8 across both items", sq);
	const b = await call("log_workout", S1b);
	want(b.data.status === "logged" && b.data.sets_written === 4, "session 1 call 2 (lb): 4 sets", b.data);
	ids.s1b = b.data.entry_id;
	const bsq = b.data.rows.find((r) => r.exercise === "back squat");
	want(bsq.set_no === 9 && near(bsq.weight_kg, 102.06, 0.01) && bsq.weight === 225 && bsq.weight_unit === "lb", "squat set_no continues at 9; 225 lb stored 102.06 kg", bsq);
	want(b.data.rows.filter((r) => r.exercise === "Romanian Deadlift").map((r) => r.set_no).join() === "1,2,3", "RDL starts at 1", b.data.rows);
	const c = await call("log_workout", S2);
	want(c.data.status === "logged" && c.data.entry_id === "chk-wo-2" && c.data.sets_written === 4, "session 2 with entry_id", c.data);
	const bad = await call("log_workout", { date: D2, exercises: [{ exercise: "Curl", sets: [{ weight: 20, reps: 10 }, { weight: 20 }] }] });
	want(bad.isError && /needs reps, duration_s or distance_m/.test(bad.data.message), "a set without reps/duration/distance refused", bad.data);
	const routineWarn = await call("log_workout", { date: D2, routine: "Push Day", exercises: [{ exercise: "Dip", sets: [{ reps: 12 }] }] });
	want(routineWarn.data.status === "logged" && routineWarn.data.warnings?.length === 1, "unknown routine name: logged with a warning", routineWarn.data);
	await call("delete_entry", { kind: "workout", entry_id: routineWarn.data.entry_id });
	return "14 + 4 + 4 sets; one entry_id per call; set_no continues across calls (squat 9, RDL 1); lb stored as kg; set without reps refused; unknown routine warns";
});

await check("get_workouts", async () => {
	const d = await day(D1);
	want(d.days.length === 1 && d.sets === 18, "18 sets on day 1", d);
	const day1 = d.days[0];
	want(day1.exercises.map((e) => e.exercise).join() === "Back Squat,Leg Press,Plank,Run,Romanian Deadlift", "exercises in first-done order, squat grouped once", day1.exercises.map((e) => e.exercise));
	want(day1.entry_ids.length === 2 && day1.routines.join() === "Lower A", "two entries, routine Lower A", day1);
	const sq = exOf(d, "Back Squat");
	want(sq.sets.map((s) => s.set_no).join() === "1,2,3,4,5,6,7,8,9", "squat sets 1..9 in order", sq.sets);
	const sum = sq.summary;
	want(JSON.stringify(sum) === JSON.stringify(["warmup 60 kg × 5", "warmup 100 kg × 3", "140 kg × 1 @ RPE 8", "5 sets: 120 kg × 8 @ RPE 8", "102.1 kg × 5"]),
		"summary keeps top single and back-offs apart (no '6x1'-style merge)", sum);
	const lp = exOf(d, "Leg Press").summary;
	want(lp.join(" | ") === "200 kg × 10 @ RPE 9 | dropset 150 kg × 8 | dropset 100 kg × 8", "dropset chain", lp);
	const pl = exOf(d, "Plank");
	want(pl.sets[0].duration_s === 60 && pl.sets[0].weight === undefined && pl.summary.join() === "60 s,failure 45 s", "timed plank", pl);
	const run = exOf(d, "Run");
	want(run.sets[0].distance_m === 5000 && run.sets[0].duration_s === 1500 && run.sets[0].notes === "easy pace" && run.summary[0] === "5000 m in 1500 s", "5 km run with time", run);
	const lb = await day(D1, { unit: "lb", exercise: "romanian deadlift" });
	const rdl = lb.days[0].exercises;
	want(rdl.length === 1 && rdl[0].sets.every((s) => s.weight === 225) && rdl[0].summary.join(" | ") === "2 sets: 225 lb × 8 | 225 lb × 8 @ RPE 9", "exercise filter + lb display", rdl);
	const byEntry = (await call("get_workouts", { entry_id: "chk-wo-2" })).data;
	want(byEntry.sets === 4 && byEntry.days[0].date === D2, "entry_id filter", byEntry);
	const range = (await call("get_workouts", { start_date: D1, end_date: D2, routine: "lower a" })).data;
	want(range.days.map((x) => x.date).join() === `${D1},${D2}` && range.sets === 22, "range + routine filter, grouped by date", range);
	return "grouped by date then exercise; squat 1..9 with summary [warmups, 140x1 @8, 5 sets 120x8 @8, 102.1x5]; dropsets; plank; run; filters";
});

await check("history", async () => {
	const h = (await call("get_exercise_history", { exercise: "BACK SQUAT" })).data.exercises[0];
	want(h.sessions === 2 && h.first_date === D1 && h.last_date === D2, "2 sessions", h);
	want(h.best_e1rm.date === D2 && h.best_e1rm.weight === 130 && h.best_e1rm.reps === 6 && h.best_e1rm.e1rm === 156, "best e1RM = 130 x 6 (156), not the 180 warm-up", h.best_e1rm);
	want(h.heaviest.weight === 140 && h.heaviest.reps === 1 && h.heaviest.date === D1, "heaviest = 140 x 1 (warm-up 180 excluded)", h.heaviest);
	want(h.last_session.date === D2 && h.last_session.sets.length === 2 && h.last_session.sets.every((s) => s.set_type !== "warmup"), "last session: 2 working sets, no warm-up", h.last_session);
	want(h.recent_sessions.length === 2 && h.recent_sessions[0].date === D2 && h.recent_sessions[1].best_e1rm === 152 && h.recent_sessions[1].working_sets === 7, "recent: day 1 best 120x8 = 152, 7 working sets", h.recent_sessions);
	const lb = (await call("get_exercise_history", { exercise: "Back Squat", unit: "lb" })).data.exercises[0];
	want(near(lb.best_e1rm.e1rm, 343.9) && near(lb.heaviest.weight, 308.6), "in lb: e1RM 343.9, heaviest 308.6", lb);
	const run = (await call("get_exercise_history", { exercise: "run" })).data.exercises[0];
	want(run.best_e1rm === null && run.longest_distance_m.distance_m === 5000 && run.longest_duration_s.duration_s === 1500, "run: no e1RM, longest 5000 m / 1500 s", run);
	const none = await call("get_exercise_history", { exercise: "Snatch" });
	want(none.isError && none.data.status === "not_found" && /Back Squat/.test(none.data.message), "unknown exercise -> not_found listing logged ones", none.data);
	return "squat best e1RM 130x6=156 (D2), heaviest 140x1, warm-ups (180 kg) excluded; lb; run distance/duration; unknown -> not_found";
});

await check("idempotent", async () => {
	const r = await call("log_workout", S2);
	want(!r.isError && r.data.status === "already_logged" && r.data.written === false && r.data.rows.length === 4 && !r.data.differences, "same entry_id + same sets -> already_logged", r.data);
	const shuffled = { ...S2, exercises: [...S2.exercises].reverse() };
	want((await call("log_workout", shuffled)).data.status === "already_logged", "same sets in another order -> already_logged");
	const diff = await call("log_workout", { ...S2, exercises: [{ exercise: "Back Squat", sets: [{ weight: 135, reps: 6 }] }] });
	want(diff.data.status === "already_logged" && diff.data.written === false && diff.data.differences.not_stored.length === 1 && diff.data.differences.stored_not_sent.length === 4, "other sets with the same entry_id: nothing written, differences listed", diff.data);
	want((await day(D2)).sets === 4, "still 4 sets on day 2");
	const race = { date: D2, entry_id: "chk-wo-race", exercises: [{ exercise: "Lunge", sets: [{ weight: 20, reps: 10 }, { weight: 20, reps: 10 }, { weight: 20, reps: 10 }] }] };
	const both = await Promise.all([call("log_workout", race), call("log_workout", race)]);
	const st = both.map((x) => x.data.status).sort().join();
	want(st === "already_logged,logged" && (await call("get_workouts", { entry_id: "chk-wo-race" })).data.sets === 3, "two concurrent sends with one entry_id: one write of 3 sets", both.map((x) => x.data));
	await call("delete_entry", { kind: "workout", entry_id: "chk-wo-race" });
	return "retry with entry_id (any order) -> already_logged, nothing written; different sets -> differences, nothing written; concurrent sends write once";
});

await check("duplicate", async () => {
	const r = await call("log_workout", S1);
	want(r.data.status === "possible_duplicate" && r.data.written === false && r.data.entry_id === ids.s1, "re-send of session 1 -> possible_duplicate naming its entry", r.data);
	want((await day(D1)).sets === 18, "nothing written");
	const f = await call("log_workout", { ...S1, force: true });
	want(f.data.status === "logged" && f.data.sets_written === 14 && f.data.rows.find((x) => x.exercise === "Back Squat").set_no === 10, "force=true writes (squat continues at 10)", f.data);
	const del = await call("delete_entry", { kind: "workout", entry_id: f.data.entry_id });
	want(del.data.status === "deleted" && del.data.rows_deleted === 14, "delete the forced copy (14 rows)", del.data);
	const one = { date: D2, exercises: [{ exercise: "Pull-up", sets: [{ reps: 10 }] }] };
	const p = [await call("log_workout", one), await call("log_workout", one), await call("log_workout", one)];
	want(p.every((x) => x.data.status === "logged") && p.map((x) => x.data.rows[0].set_no).join() === "1,2,3", "set by set: three identical single-set calls -> sets 1,2,3, no force", p.map((x) => x.data));
	const other = await call("log_workout", { date: D2, exercises: [{ exercise: "Pull-up", sets: [{ reps: 8 }] }] });
	want(other.data.status === "logged" && other.data.rows[0].set_no === 4, "a different set logs as set 4", other.data);
	const two = { date: D2, exercises: [{ exercise: "Chin-up", sets: [{ reps: 8 }, { reps: 8 }] }] };
	const t1 = await call("log_workout", two), t2 = await call("log_workout", two);
	want(t1.data.status === "logged" && t2.data.status === "possible_duplicate" && t2.data.written === false && t2.data.entry_id === t1.data.entry_id, "re-sent identical 2-set call -> possible_duplicate", t2.data);
	const conc = await Promise.all([call("log_workout", { date: D2, exercises: [{ exercise: "Dip", sets: [{ reps: 12 }] }] }), call("log_workout", { date: D2, exercises: [{ exercise: "Dip", sets: [{ reps: 12 }] }] })]);
	const cn = conc.map((x) => x.data.rows?.[0]?.set_no).sort().join();
	want(conc.every((x) => x.data.status === "logged") && cn === "1,2", "two concurrent single-set calls -> distinct set_no 1,2", conc.map((x) => x.data));
	for (const e of [...p, other, t1, ...conc]) await call("delete_entry", { kind: "workout", entry_id: e.data.entry_id });
	want((await day(D2)).sets === 4, "day 2 back to 4 sets");
	return "multi-set re-send -> possible_duplicate (nothing written); force writes; 3 identical single sets -> 1,2,3; concurrent singles -> distinct set_no";
});

await check("update_entry", async () => {
	const top = await call("update_entry", { kind: "workout", entry_id: ids.s1, exercise: "back squat", set_no: 3, changes: { weight: 142.5, rpe: 8.5 }, unit: "kg" });
	want(!top.isError && top.data.status === "updated" && top.data.rows_changed === 1 && top.data.rows[0].weight_kg === 142.5 && top.data.rows[0].set_no === 3, "one set changed by exercise + set_no", top.data);
	const sq = exOf(await day(D1), "Back Squat");
	want(sq.summary[2] === "142.5 kg × 1 @ RPE 8.5" && sq.summary[3] === "5 sets: 120 kg × 8 @ RPE 8", "only the top single changed", sq.summary);
	const many = await call("update_entry", { kind: "workout", entry_id: ids.s1, changes: { reps: 5 } });
	want(many.isError && /set_no/.test(many.data.message), "a set field without set_no is refused", many.data);
	const rename = await call("update_entry", { kind: "workout", entry_id: ids.s1, changes: { exercise: "Hack Squat" } });
	want(rename.isError, "rename without exercise on a multi-exercise entry refused", rename.data);
	const lp = await call("update_entry", { kind: "workout", entry_id: ids.s1, exercise: "Leg Press", changes: { exercise: "Hack Squat" } });
	want(lp.data.status === "updated" && lp.data.rows_changed === 3, "rename the 3 Leg Press sets", lp.data);
	const rt = await call("update_entry", { kind: "workout", entry_id: "chk-wo-2", changes: { routine: "Lower B", date: "2025-04-09" } });
	want(rt.data.status === "updated" && rt.data.rows_changed === 4 && rt.data.rows.every((r) => r.date === "2025-04-09" && r.routine === "Lower B"), "routine + date for the whole entry", rt.data);
	const back = await call("update_entry", { kind: "workout", entry_id: "chk-wo-2", changes: { date: D2 } });
	want(back.data.status === "updated", "date back", back.data);
	const x = await call("log_workout", { date: "2025-04-09", entry_id: "chk-wo-move", exercises: [{ exercise: "Back Squat", sets: [{ weight: 100, reps: 5 }, { weight: 100, reps: 5 }] }] });
	want(x.data.rows.map((r) => r.set_no).join() === "1,2", "squat sets 1,2 on 04-09", x.data);
	const mv = await call("update_entry", { kind: "workout", entry_id: "chk-wo-move", changes: { date: D2 } });
	const sqD2 = exOf(await day(D2), "Back Squat").sets.map((s) => s.set_no).join();
	want(mv.data.status === "updated" && mv.data.rows.map((r) => r.set_no).join() === "4,5" && mv.data.renumbered?.length === 2 && sqD2 === "1,2,3,4,5", "date move onto a day with 3 squat sets renumbers to 4,5", [mv.data, sqD2]);
	const rn = await call("update_entry", { kind: "workout", entry_id: "chk-wo-move", exercise: "Back Squat", changes: { exercise: "Front Squat" } });
	want(rn.data.rows.map((r) => r.set_no).join() === "1,2", "rename to a new exercise renumbers to 1,2", rn.data);
	await call("delete_entry", { kind: "workout", entry_id: "chk-wo-move" });
	const clr = await call("update_entry", { kind: "workout", entry_id: ids.s1, exercise: "Plank", set_no: 1, changes: { duration_s: null } });
	want(clr.isError && /needs reps, duration_s or distance_m/.test(clr.data.message), "clearing the plank's only measure refused", clr.data);
	const rpe = await call("update_entry", { kind: "workout", entry_id: ids.s1, exercise: "Plank", set_no: 1, changes: { rpe: 11 } });
	want(rpe.isError, "rpe 11 refused", rpe.data);
	const future = await call("update_entry", { kind: "workout", entry_id: ids.s1, changes: { date: "2099-01-01" } });
	want(future.isError, "future date refused", future.data);
	const none = await call("update_entry", { kind: "workout", entry_id: ids.s1, exercise: "Back Squat", set_no: 42, changes: { reps: 2 } });
	want(none.isError && none.data.status === "not_found", "unknown set -> not_found", none.data);
	const mealSel = await call("update_entry", { kind: "meal", entry_id: ids.s1, exercise: "x", changes: { kcal: 1 } });
	want(mealSel.isError, "kind meal never touches a workout entry", mealSel.data);
	return "one set by exercise+set_no; set field on many sets refused; rename one exercise; date/routine for whole entry; date move/rename renumber; bounds and row check";
});

await check("delete_entry", async () => {
	const one = await call("delete_entry", { kind: "workout", entry_id: ids.s1, exercise: "Plank", set_no: 2 });
	want(one.data.status === "deleted" && one.data.rows_deleted === 1 && one.data.rows_left_in_entry === 13 && one.data.rows[0].duration_s === 45, "one plank set deleted", one.data);
	want(exOf(await day(D1), "Plank").sets.length === 1, "plank has 1 set left");
	const ex = await call("delete_entry", { kind: "workout", entry_id: ids.s1b, exercise: "Romanian Deadlift" });
	want(ex.data.rows_deleted === 3 && ex.data.rows_left_in_entry === 1, "all RDL sets of the entry deleted", ex.data);
	const all = await call("delete_entry", { kind: "workout", entry_id: "chk-wo-2" });
	want(all.data.status === "deleted" && all.data.rows_deleted === 4, "whole entry deleted", all.data);
	const again = await call("delete_entry", { kind: "workout", entry_id: "chk-wo-2" });
	want(again.isError && again.data.status === "not_found", "second delete -> not_found", again.data);
	const h = (await call("get_exercise_history", { exercise: "Back Squat" })).data.exercises[0];
	want(h.sessions === 1 && h.best_e1rm.e1rm === 152 && h.heaviest.weight === 142.5, "history follows deletes and corrections", h);
	return "one set, one exercise of an entry, a whole entry; not_found on repeat; history follows";
});

await check("dates", async () => {
	const cases = [
		["set_goal since 2026-02-30", "set_goal", { goal: "kcal", target: 2000, since: "2026-02-30" }],
		["get_goals 2026-02-30", "get_goals", { date: "2026-02-30" }],
		["get_meals 2025-02-29", "get_meals", { start_date: "2025-02-29", end_date: "2025-03-01" }],
		["get_nutrition_summary 2025-04-31", "get_nutrition_summary", { start_date: "2025-04-01", end_date: "2025-04-31" }],
		["get_body_readings 2025-13-01", "get_body_readings", { end_date: "2025-13-01" }],
		["log_workout 2026-02-30", "log_workout", { date: "2026-02-30", exercises: [{ exercise: "Squat", sets: [{ reps: 5 }] }] }],
		["get_workouts 2025-06-31", "get_workouts", { start_date: "2025-06-31" }],
		["update_entry workout date 2025-02-30", "update_entry", { kind: "workout", entry_id: ids.s1, changes: { date: "2025-02-30" } }],
	];
	for (const [what, tool, args] of cases) {
		const r = await call(tool, args);
		want(r.isError && /date/i.test(r.text), `${what} refused`, r.text);
	}
	want((await call("get_goals", {})).data.goals.kcal === undefined, "no goal written");
	const leap = await call("get_goals", { date: "2024-02-29" });
	want(!leap.isError && leap.data.date === "2024-02-29", "2024-02-29 (leap day) accepted", leap.data);
	return `${cases.length} impossible calendar dates refused across tools; leap day 2024-02-29 accepted`;
});

await check("bounds", async () => {
	const base = { date: D2, exercises: [{ exercise: "Bench Press", sets: [{ weight: 100, reps: 5 }] }] };
	const cases = [
		["future date", { ...base, date: "2099-01-01" }],
		["reps -1", { ...base, exercises: [{ exercise: "Bench Press", sets: [{ weight: 100, reps: -1 }] }] }],
		["rpe 12", { ...base, exercises: [{ exercise: "Bench Press", sets: [{ weight: 100, reps: 5, rpe: 12 }] }] }],
		["weight 3000 lb", { ...base, unit: "lb", exercises: [{ exercise: "Bench Press", sets: [{ weight: 3000, reps: 5 }] }] }],
		["one bad set of three", { ...base, exercises: [{ exercise: "Bench Press", sets: [{ weight: 100, reps: 5 }, { weight: 100, reps: 5 }, { weight: -5, reps: 5 }] }] }],
	];
	for (const [what, args] of cases) {
		const r = await call("log_workout", args);
		want(r.isError && r.data.status === "error" && /Nothing written/.test(r.data.message), `${what} refused, nothing written`, r.data);
	}
	want(!exOf(await day(D2), "Bench Press"), "no bench sets written");
	return `${cases.length} bad workouts refused whole (isError, nothing written)`;
});

process.exit(failedAny());
