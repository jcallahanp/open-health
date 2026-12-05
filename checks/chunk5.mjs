// Chunk 5: the tools on the seeded demo database (src/demo-seed.js via scripts/seed.mjs).
// Usage: node checks/chunk5.mjs <base url> <today YYYY-MM-DD>   (a local wrangler dev with LOCAL_NO_AUTH=1 on a freshly
// seeded database). Prints one PASS/FAIL line per check; exit 1 on any FAIL.
import { addDays } from "../src/demo-seed.js";
import { check, client, failedAny, want } from "./lib.mjs";

const [BASE, TODAY] = process.argv.slice(2);
if (!BASE || !TODAY) { console.error("usage: node checks/chunk5.mjs <base url> <today>"); process.exit(2); }
const { init, call } = client(BASE);
await init();
const get = async (name, args = {}) => {
	const r = await call(name, args);
	if (r.isError) throw new Error(`${name} failed: ${r.text.slice(0, 300)}`);
	return r.data;
};

await check("seed_settings", async () => {
	const s = await get("get_settings");
	want(s.timezone === "America/New_York" && s.units === "imperial", "demo settings America/New_York + imperial", s);
	const g = await get("get_goals", { history: true });
	const kcal = g.history.filter((h) => h.goal === "kcal");
	want(kcal.length === 2 && kcal[1].since > kcal[0].since && kcal[1].target !== kcal[0].target, "kcal goal changes once mid-range", kcal);
	want(g.goals.weight?.unit === "lb" && g.goals.protein?.target > 0, "weight goal in lb, protein goal set", g.goals);
	return `tz ${s.timezone}, units ${s.units}; kcal goal ${kcal[0].target} -> ${kcal[1].target} from ${kcal[1].since}`;
});

await check("seed_nutrition", async () => {
	const n = await get("get_nutrition_summary", {});
	want(n.days.length === 7 && n.end_date === TODAY, "last 7 days ending today", { start: n.start_date, end: n.end_date });
	const past = n.days.filter((d) => d.date < TODAY && d.meals > 0);
	want(past.length >= 4, "at least 4 of the 6 past days have meals", n.days.map((d) => d.meals));
	const avg = (k) => past.reduce((s, d) => s + d.totals[k], 0) / past.length;
	const kcal = avg("kcal"), protein = avg("protein_g");
	want(kcal > 1600 && kcal < 3200 && protein > 120 && protein < 260, "plausible daily averages", { kcal, protein });
	want(past.every((d) => d.meals >= 2 && d.meals <= 6 && d.vs_goal?.kcal?.target > 0), "2-6 meals a logged day, each compared with the kcal goal", past);
	return `${past.length} logged past days, avg ${Math.round(kcal)} kcal / ${Math.round(protein)} g protein, vs_goal present`;
});

await check("seed_lifts", async () => {
	const h = (await get("get_exercise_history", { exercise: "Squat" })).exercises[0];
	const s = [...h.recent_sessions].reverse(); // oldest first
	want(s.length >= 5, "at least 5 squat sessions", s.length);
	const tops = s.filter((x) => /× 1 @ RPE (7\.5|8|8\.5)$/.test(x.best_set ?? ""));
	want(tops.length >= 4 && tops[tops.length - 1].best_e1rm > tops[0].best_e1rm, "top singles go up", tops.map((x) => x.best_set));
	want(s.some((x) => /× 1 @ RPE 6\.5$/.test(x.best_set ?? "")), "a deload session (easy single @ RPE 6.5, lighter back-offs)", s.map((x) => x.best_set));
	want(h.last_date >= addDays(TODAY, -10), "squatted in the last 10 days", h.last_date);
	const w = await get("get_workouts", { start_date: addDays(TODAY, -13), end_date: TODAY });
	want(w.days_count >= 6 && w.days_count <= 8, "~4 workouts a week (6-8 in 14 days)", w.days_count);
	const lastDay = w.days[w.days.length - 1].date;
	want(lastDay >= addDays(TODAY, -6), "latest workout within the last week", lastDay);
	const all = w.days.flatMap((d) => d.exercises.flatMap((e) => e.sets));
	want(all.some((x) => x.set_type === "warmup") && all.some((x) => x.duration_s) && all.some((x) => x.rpe === 8 && x.reps === 1), "warm-ups, timed plank and top singles @ RPE 8 logged", undefined);
	const r = await get("get_routines");
	want(r.routines?.length === 3 && r.routines.some((x) => x.items.some((i) => i.duration_s)), "3 routines, one with a timed item", r.routines?.map((x) => x.name));
	return `squat top single ${tops[0].best_set} -> ${tops[tops.length - 1].best_set}; ${w.days_count} workouts in 14 days, latest ${lastDay}; routines ${r.routines.map((x) => x.name).join(", ")}`;
});

await check("seed_meds", async () => {
	const m = await get("get_med_log", {});
	want(m.summary.length === 3, "3 supplements", m.summary.map((x) => x.name));
	want(m.summary.every((x) => x.adherence_pct >= 70 && x.adherence_pct <= 100), "adherence 70-100% each (last 7 days)", m.summary);
	const yday = m.days.find((d) => d.date === addDays(TODAY, -1));
	want(yday?.meds.length >= 1, "doses yesterday", yday);
	const long = await get("get_med_log", { start_date: addDays(TODAY, -59), end_date: TODAY });
	want(long.summary.some((x) => x.missed > 0), "some misses over 60 days", long.summary);
	const c = await get("get_med_protocol", { name: "Creatine", history: true });
	want(c.rows.length === 2 && c.rows[0].dose !== c.rows[1].dose && c.rows.every((x) => x.every_n_days === 2), "creatine every 2 days with one dose change", c.rows);
	return m.summary.map((x) => `${x.name} ${x.adherence_pct}%`).join(", ") + `; 60 days: ${long.summary.map((x) => `${x.missed} missed`).join(", ")}`;
});

await check("seed_labs", async () => {
	const b = await get("get_bloodwork", {});
	const dates = [...new Set(b.results.map((r) => r.date))];
	want(dates.length === 2, "two draws", dates);
	const gap = (Date.parse(dates[1]) - Date.parse(dates[0])) / 86400000;
	want(gap >= 35 && gap <= 49, "~6 weeks apart", gap);
	want(b.latest.length >= 10, "10+ markers", b.latest.length);
	const high = b.latest.filter((r) => r.flag === "high"), lt = b.latest.filter((r) => String(r.value_text).startsWith("<"));
	want(high.length === 1 && lt.length === 1, "latest: exactly one high and one '<' value", { high, lt });
	want(b.latest.every((r) => r.ref_high != null), "reference ranges on every marker");
	return `${dates.join(" & ")}; high: ${high[0].marker} ${high[0].value_text}; '<': ${lt[0].marker} ${lt[0].value_text}`;
});

await check("seed_body", async () => {
	const br = await get("get_body_readings", { start_date: addDays(TODAY, -59), end_date: TODAY });
	const rows = br.readings ?? br.rows ?? [];
	const w = rows.filter((r) => r.weight != null), bp = rows.filter((r) => r.systolic != null);
	want(w.length >= 40 && bp.length >= 5, "weigh-ins most mornings and some BP readings", { weigh: w.length, bp: bp.length });
	const mean = (a) => a.reduce((s, r) => s + r.weight, 0) / a.length;
	const first = mean(w.slice(0, 10)), last = mean(w.slice(-10));
	want(last < first - 2 && last > first - 12, "slow downward weight trend (lb)", { first, last });
	const dm = await get("get_daily_metrics", { start_date: addDays(TODAY, -59), end_date: TODAY });
	const wd = dm.days.filter((d) => d.source === "wearable");
	want(wd.length >= 50 && wd.length < 60, "wearable days with a few missing", wd.length);
	want(wd.every((d) => d.steps > 0 && d.sleep_h > 4 && d.resting_hr > 40 && d.hrv_ms > 15), "steps, sleep, resting HR and HRV every day", undefined);
	return `${w.length} weigh-ins (${first.toFixed(1)} -> ${last.toFixed(1)} lb), ${bp.length} BP; ${wd.length} wearable days`;
});

process.exit(failedAny());
