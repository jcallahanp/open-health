// Demo seed: ~60 days of FAKE data for every table, ending today in the demo time zone, so the demo
// always looks current. Plain JavaScript (no imports) so both the Worker (hosted demo cron) and Node
// (scripts/seed.mjs, `npm run demo`) run the same generator. Deterministic: seeded PRNG streams per
// table and day offsets from today, so two runs on the same day write identical rows and screenshots
// only shift by date.
//
// Persona (invented, no real person): a recreational lifter in their 30s on a 4-day upper/lower
// split (Mon Lower A, Tue Upper, Thu Lower B, Fri Upper), recomp goal (~192 -> ~186 lb, strength
// up), eats 3-4 meals a day, wears a watch, takes Vitamin D, creatine and magnesium, had two blood
// draws six weeks apart.
//
// Change the demo time zone or units: DEMO_TZ / DEMO_UNITS env vars for scripts/seed.mjs, or the
// defaults below (also used by the hosted demo cron).

export const DEMO_DEFAULTS = { timezone: "America/New_York", units: "imperial" };
const DAYS = 60;
// Wiped before seeding (every table of the schema).
const TABLES = ["routine_items", "routines", "meals", "goals", "workout_sets", "body_readings", "daily_metrics", "med_protocol", "med_log", "bloodwork", "ingest_log", "ingest_samples", "settings"];

// --- Small helpers ---

// mulberry32 seeded from a label: one independent stream per table, so changes in one table never
// shift the others.
function rng(label) {
	let a = 2166136261;
	for (let i = 0; i < label.length; i++) a = Math.imul(a ^ label.charCodeAt(i), 16777619);
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const between = (r, a, b) => a + (b - a) * r();
const intIn = (r, a, b) => Math.floor(between(r, a, b + 1));
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const round = (v, p = 0) => Math.round(v * 10 ** p) / 10 ** p;
const round5 = (v) => Math.round(v / 5) * 5;
const pad = (n) => String(n).padStart(2, "0");
// Minutes after midnight as HH:MM (rounded first, so 419.7 is 07:00, not 06:00).
const hm = (min) => { const m = Math.round(min); return `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`; };

export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysApart = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const weekday = (d) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = Mon .. 6 = Sun

// Local time 'YYYY-MM-DDTHH:MM' in a time zone (same format as the tools).
export function localNow(tz, ms = Date.now()) {
	const p = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
			.formatToParts(new Date(ms)).map((x) => [x.type, x.value]),
	);
	return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// A local 'YYYY-MM-DDTHH:MM' in tz as a real UTC timestamp 'YYYY-MM-DDTHH:MM:SSZ' (ingest_log.received_at is shown in
// local time on the dashboard).
function utcOf(local, tz) {
	const guess = Date.parse(`${local}:00Z`), off = Date.parse(`${localNow(tz, guess)}:00Z`) - guess;
	return new Date(guess - off).toISOString().slice(0, 19) + "Z";
}

const lit = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
function inserts(table, rows) {
	if (!rows.length) return [];
	const cols = Object.keys(rows[0]), out = [];
	for (let i = 0; i < rows.length; i += 100) {
		const vals = rows.slice(i, i + 100).map((r) => `(${cols.map((c) => lit(r[c])).join(", ")})`);
		out.push(`INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(", ")}) VALUES\n${vals.join(",\n")};`);
	}
	return out;
}

// --- The generator ---

// SQL statements (wipe, then inserts) for the demo database.
// now: local 'YYYY-MM-DDTHH:MM' in the demo time zone; entries later than now (today) are left out.
export function demoSeed({ now, timezone = DEMO_DEFAULTS.timezone, units = DEMO_DEFAULTS.units }) {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(now)) throw new Error(`now '${now}' must be local YYYY-MM-DDTHH:MM`);
	if (units !== "metric" && units !== "imperial") throw new Error(`units '${units}' must be metric or imperial`);
	const today = now.slice(0, 10), start = addDays(today, -(DAYS - 1));
	const dates = Array.from({ length: DAYS }, (_, i) => addDays(start, i));
	const done = (d, t) => `${d}T${t}` <= now; // happened by now
	// created_at for seeded rows: the entry's local time as a real UTC timestamp (like rows the tools write).
	const created = (d, t) => utcOf(`${d}T${t}`, timezone);
	const kg = (lb) => round(lb * 0.45359237, 2);
	// Loads are planned in lb (round plates) for imperial, in kg (2.5 kg steps) for metric.
	const load = (lb) => (units === "imperial" ? kg(lb) : round(Math.round((lb * 0.45359237) / 2.5) * 2.5, 2));

	const out = TABLES.map((t) => `DELETE FROM ${t};`);
	out.push(...inserts("settings", [
		{ key: "timezone", value: timezone },
		{ key: "units", value: units },
		{ key: "demo_seeded_on", value: today },
	]));

	// --- Goals (one change mid-range) ---
	const mid = addDays(start, 30);
	out.push(...inserts("goals", [
		...[["kcal", 2500], ["protein", 180], ["carbs", 270], ["fat", 75], ["fiber", 30], ["steps", 9000], ["sleep", 7.5], ["weight", kg(184)]]
			.map(([metric, target]) => ({ metric, target, since: start })),
		{ metric: "kcal", target: 2350, since: mid },
		{ metric: "carbs", target: 235, since: mid },
	]));

	// --- Sleep, computed first: the morning events of each day (weigh-in, breakfast, morning supplement) happen after
	// that day's wake time. Minutes after midnight of the day before (bed time is the evening before). ---
	function sleepOf(i) {
		const d = dates[i], r = rng(`metrics-${i}`), weekend = weekday(d) >= 5;
		// Bed time is the evening before; later after Fri and Sat.
		const bedMin = (weekday(addDays(d, -1)) >= 4 && weekday(addDays(d, -1)) <= 5 ? 23 * 60 + 35 : 22 * 60 + 50) + 20 * gauss(r);
		const asleep = Math.max(5.4, Math.min(8.9, (weekend ? 7.6 : 7.0) + 0.45 * gauss(r)));
		const awake = round(between(r, 0.3, 0.7), 2);
		const deep = round(asleep * between(r, 0.14, 0.2), 2), rem = round(asleep * between(r, 0.2, 0.25), 2);
		const light = round(asleep - deep - rem, 2);
		return { r, bedMin, awake, deep, rem, light, wakeMin: bedMin + (asleep + awake) * 60 };
	}
	// Wake time of day i in minutes after its own midnight.
	const wakeOn = dates.map((_, i) => sleepOf(i).wakeMin - 1440);

	// --- Training: weeks from the Monday on or before start; the 4th-last week is a deload ---
	const firstMon = addDays(start, -weekday(start));
	const weekOf = (d) => Math.floor(daysApart(firstMon, d) / 7);
	const deloadW = weekOf(today) - 3;
	const eff = (w) => w - (w > deloadW ? 1 : 0); // progression steps (the deload week adds none)
	const tops = (e) => ({ squat: 295 + 5 * e, bench: round5(205 + 2.5 * e), dead: 385 + 5 * e });
	const every = (e, n) => Math.floor(e / n);
	const plank = (e) => 45 + 5 * every(e, 2);

	// Main lift block: warm-ups, top single @ RPE ~8, back-offs. Deload: an easy single at ~90% (intensity kept, so every
	// week has a heavy day and the dashboard's like-for-like lift change has singles in both windows), lighter back-offs.
	function mainLift(r, name, top, backPct, backSets, deload) {
		const sets = [{ exercise: name, set_type: "warmup", lb: 45, reps: 10 }];
		const single = deload ? round5(top * 0.9) : top;
		for (const [pct, reps] of [[0.4, 5], [0.55, 5], [0.7, 3], [0.8, 2], [0.9, 1]]) {
			const w = round5(top * pct);
			if (w > 45 && w < single) sets.push({ exercise: name, set_type: "warmup", lb: w, reps });
		}
		const x = r();
		sets.push({ exercise: name, set_type: "normal", lb: single, reps: 1, rpe: deload ? 6.5 : x < 0.12 ? 8.5 : x < 0.24 ? 7.5 : 8, notes: deload ? "easy single" : "top single" });
		const back = round5(top * (deload ? 0.65 : backPct));
		for (let s = 0; s < backSets; s++) sets.push({ exercise: name, set_type: "normal", lb: back, reps: 5, rpe: deload ? 6 : [7, 7.5, 8][Math.min(s, 2)] });
		return sets;
	}
	// Accessory: n sets of reps (the last set sometimes one short), lighter and one set fewer in a deload.
	function acc(r, name, lb, n, reps, deload, extra = {}) {
		const sets = [];
		const k = deload ? n - 1 : n;
		for (let s = 0; s < k; s++) {
			const rr = s === k - 1 && !deload && r() < 0.3 ? reps - 1 : reps;
			sets.push({ exercise: name, set_type: "normal", lb: lb == null ? null : deload ? round5(lb * 0.8) : lb, reps: rr, ...extra });
		}
		return sets;
	}
	const sessions = {
		"Lower A": (r, e, dl) => [
			...mainLift(r, "Squat", tops(e).squat, 0.8, 3, dl),
			...acc(r, "Romanian Deadlift", 225 + 5 * every(e, 2), 3, 8, dl),
			...acc(r, "Leg Press", 360 + 10 * every(e, 2), 3, 12, dl),
			...acc(r, "Standing Calf Raise", 180, 3, 15, dl),
			...Array.from({ length: dl ? 2 : 3 }, () => ({ exercise: "Plank", set_type: "normal", duration_s: plank(e) })),
		],
		Upper: (r, e, dl) => [
			...mainLift(r, "Bench Press", tops(e).bench, 0.82, 3, dl),
			...acc(r, "Barbell Row", 165 + 5 * every(e, 2), 4, 8, dl),
			...acc(r, "Overhead Press", 105 + 5 * every(e, 3), 3, 8, dl),
			...[8, 7, 6].slice(0, dl ? 2 : 3).map((reps) => ({ exercise: "Pull-up", set_type: "normal", lb: null, reps: reps + (e > 4 ? 1 : 0) })),
			...acc(r, "Dumbbell Curl", 30, 3, 12, dl),
			...acc(r, "Triceps Pushdown", 60 + 5 * every(e, 3), 3, 12, dl),
		],
		"Lower B": (r, e, dl) => [
			...mainLift(r, "Deadlift", tops(e).dead, 0.8, 2, dl),
			...acc(r, "Front Squat", 185 + 5 * every(e, 2), 3, 6, dl),
			...acc(r, "Bulgarian Split Squat", 50 + 5 * every(e, 3), 3, 8, dl, { notes: "dumbbells, each hand; per leg" }),
			...acc(r, "Lying Leg Curl", 90 + 5 * every(e, 3), 3, 12, dl),
			...acc(r, "Hanging Leg Raise", null, 3, 12, dl),
		],
	};
	const plan = { 0: "Lower A", 1: "Upper", 3: "Lower B", 4: "Upper" };

	// Routines: the plan as it stands now (current targets).
	const eNow = eff(weekOf(today)), tNow = tops(eNow);
	const routines = [
		{ id: 1, name: "Lower A", notes: "Squat day. Top single @ RPE 8, then back-offs at ~80%. Warm up with the bar and ramp sets." },
		{ id: 2, name: "Upper", notes: "Bench day, twice a week. Top single @ RPE 8, back-offs at ~82%." },
		{ id: 3, name: "Lower B", notes: "Deadlift day. Top single @ RPE 8, two back-off sets." },
	];
	const item = (routine_id, ord, exercise, sets, rep_min, rep_max, lb, rpe, rest_s, notes = null, duration_s = null) =>
		({ routine_id, ord, exercise, sets, rep_min, rep_max, target_kg: lb == null ? null : load(lb), target_rpe: rpe, duration_s, rest_s, notes });
	const items = [
		item(1, 1, "Squat", 1, 1, 1, tNow.squat, 8, 240, "top single"),
		item(1, 2, "Squat", 3, 5, 5, round5(tNow.squat * 0.8), 7.5, 180, "back-offs"),
		item(1, 3, "Romanian Deadlift", 3, 8, 10, 225 + 5 * every(eNow, 2), 7, 150),
		item(1, 4, "Leg Press", 3, 10, 12, 360 + 10 * every(eNow, 2), 8, 120),
		item(1, 5, "Standing Calf Raise", 3, 12, 15, 180, null, 90),
		item(1, 6, "Plank", 3, null, null, null, null, 60, null, plank(eNow)),
		item(2, 1, "Bench Press", 1, 1, 1, tNow.bench, 8, 240, "top single"),
		item(2, 2, "Bench Press", 3, 5, 5, round5(tNow.bench * 0.82), 7.5, 180, "back-offs"),
		item(2, 3, "Barbell Row", 4, 8, 8, 165 + 5 * every(eNow, 2), 7, 120),
		item(2, 4, "Overhead Press", 3, 6, 8, 105 + 5 * every(eNow, 3), 8, 120),
		item(2, 5, "Pull-up", 3, 6, 10, null, 8, 120, "bodyweight"),
		item(2, 6, "Dumbbell Curl", 3, 10, 12, 30, null, 60),
		item(2, 7, "Triceps Pushdown", 3, 10, 12, 60 + 5 * every(eNow, 3), null, 60),
		item(3, 1, "Deadlift", 1, 1, 1, tNow.dead, 8, 240, "top single"),
		item(3, 2, "Deadlift", 2, 5, 5, round5(tNow.dead * 0.8), 7.5, 180, "back-offs"),
		item(3, 3, "Front Squat", 3, 6, 6, 185 + 5 * every(eNow, 2), 7, 150),
		item(3, 4, "Bulgarian Split Squat", 3, 8, 10, 50 + 5 * every(eNow, 3), null, 90, "dumbbells, each hand"),
		item(3, 5, "Lying Leg Curl", 3, 10, 12, 90 + 5 * every(eNow, 3), null, 90),
		item(3, 6, "Hanging Leg Raise", 3, 10, 15, null, null, 60),
	];
	out.push(...inserts("routines", routines), ...inserts("routine_items", items));

	const rw = rng("workouts"), sets = [], trained = new Set();
	dates.forEach((d, i) => {
		const r = rng(`workout-${i}`); // per day, so a skipped day never shifts the others
		const name = plan[weekday(d)];
		// A few skipped sessions, only on Fridays (the second Upper day): each main lift keeps one session a week.
		const miss = rw() < 0.15 && weekday(d) === 4;
		if (!name || miss || i < 2 || !done(d, "19:00")) return;
		const w = weekOf(d), dl = w === deloadW;
		trained.add(d);
		const setNo = {};
		for (const s of sessions[name](r, eff(w), dl)) {
			setNo[s.exercise] = (setNo[s.exercise] ?? 0) + 1;
			sets.push({
				entry_id: `demo-workout-${i}`, date: d, routine: name, exercise: s.exercise, set_no: setNo[s.exercise], set_type: s.set_type,
				weight_kg: s.lb == null ? null : load(s.lb), reps: s.reps ?? null, rpe: s.rpe ?? null, duration_s: s.duration_s ?? null,
				distance_m: null, notes: s.notes ?? (dl && s.set_type === "normal" && s.exercise !== "Plank" ? "deload week" : null), created_at: created(d, "18:30"),
			});
		}
	});
	out.push(...inserts("workout_sets", sets));

	// --- Meals: 3-4 a day, some meals missing, two days not logged ---
	const M = (description, p, c, f, fib, sug, na) => ({ description, p, c, f, fib, sug, na });
	const foods = {
		breakfast: [
			M("Greek yogurt, granola, blueberries", 32, 55, 12, 5, 28, 120),
			M("3 eggs, 2 slices sourdough toast, half an avocado", 26, 38, 28, 7, 3, 520),
			M("Oatmeal with whey, banana, peanut butter", 38, 78, 14, 9, 24, 180),
			M("Egg white omelette with spinach and feta, toast", 34, 30, 10, 4, 4, 610),
			M("Protein pancakes with berries and maple syrup", 36, 62, 9, 5, 22, 450),
		],
		lunch: [
			M("Chicken burrito bowl (rice, black beans, salsa)", 48, 85, 18, 12, 6, 1250),
			M("Turkey sandwich on whole wheat, apple", 38, 68, 12, 9, 20, 1100),
			M("Tuna salad wrap, side salad", 42, 45, 20, 6, 5, 980),
			M("Beef chili with cornbread", 40, 70, 22, 11, 12, 1320),
			M("Chicken caesar salad", 45, 20, 28, 4, 4, 1050),
			M("Sushi: salmon roll and edamame", 34, 82, 14, 6, 10, 1400),
		],
		dinner: [
			M("Salmon, jasmine rice, broccoli", 45, 70, 22, 5, 3, 480),
			M("Lean beef pasta bolognese", 50, 95, 20, 8, 12, 820),
			M("Chicken stir-fry with noodles and vegetables", 48, 80, 16, 6, 14, 1180),
			M("Steak, baked potato, green beans", 55, 60, 25, 8, 5, 560),
			M("Shrimp tacos (3) with slaw", 38, 62, 20, 7, 8, 1020),
			M("Turkey meatballs, marinara, roasted potatoes", 46, 66, 18, 7, 11, 940),
		],
		weekend: [M("Pizza night (3 slices) and a side salad", 36, 105, 33, 6, 10, 1900), M("Burger and sweet potato fries", 42, 88, 38, 8, 12, 1450)],
		snack: [
			M("Protein shake (whey, milk)", 40, 15, 5, 0, 13, 260),
			M("Cottage cheese and pineapple", 28, 22, 5, 1, 18, 700),
			M("Rice cakes with peanut butter", 10, 28, 16, 3, 2, 180),
			M("Beef jerky and an apple", 15, 27, 2, 4, 20, 590),
			M("Protein bar", 20, 24, 8, 5, 6, 220),
		],
	};
	const rm = rng("meals"), meals = [];
	const skipDays = new Set([17, 38]);
	let mealN = 0;
	dates.forEach((d, i) => {
		const r = rng(`meals-${i}`);
		const missing = rm() < 0.14 ? pick(r, ["breakfast", "lunch", "snack"]) : null;
		if (skipDays.has(i)) return;
		const wd = weekday(d);
		const day = [
			["breakfast", wakeOn[i] + between(r, 30, 70), pick(r, foods.breakfast)],
			["lunch", between(r, 12 * 60, 13 * 60 + 20), pick(r, foods.lunch)],
			["snack", between(r, 15 * 60 + 20, 16 * 60 + 40), pick(r, foods.snack)],
			["dinner", between(r, 18 * 60 + 20, 19 * 60 + 50), wd >= 5 && r() < 0.5 ? pick(r, foods.weekend) : pick(r, foods.dinner)],
		];
		if (r() < 0.35) day.push(["snack", between(r, 20 * 60 + 45, 21 * 60 + 40), pick(r, foods.snack)]);
		if (trained.has(d)) day.push(["snack", between(r, 17 * 60 + 50, 18 * 60 + 15), foods.snack[0], "after training"]);
		day.sort((a, b) => a[1] - b[1]);
		for (const [type, min, f, notes = null] of day) {
			const s = between(r, 0.9, 1.12), t = hm(min);
			if (type === missing || !done(d, t)) continue;
			const p = round(f.p * s), c = round(f.c * s), fat = round(f.f * s);
			meals.push({
				entry_id: `demo-meal-${++mealN}`, logged_at: `${d}T${t}`, meal_type: type, description: f.description,
				kcal: round(4 * p + 4 * c + 9 * fat + between(r, -15, 15)), protein_g: p, carbs_g: c, fat_g: fat,
				fiber_g: round(f.fib * s), sugar_g: round(f.sug * s), sodium_mg: round(f.na * s, -1), notes, created_at: created(d, t),
			});
		}
	});
	out.push(...inserts("meals", meals));

	// --- Body readings: morning weigh-ins (slow downward trend + noise), some BP readings ---
	const rb = rng("body"), body = [];
	let bodyN = 0;
	dates.forEach((d, i) => {
		const x = i / (DAYS - 1), r = rng(`body-${i}`);
		const t = hm(wakeOn[i] + between(r, 4, 20)); // soon after waking
		const weigh = rb() < 0.86 || i >= DAYS - 2;
		if (weigh && done(d, t)) {
			const lb = 191.8 - 6.2 * x + 0.6 * gauss(r) + 0.4 * Math.sin(i * 0.9);
			body.push({ entry_id: `demo-body-${++bodyN}`, measured_at: `${d}T${t}`, weight_kg: kg(lb), body_fat_pct: round(18.6 - 1.5 * x + 0.35 * gauss(r), 1), systolic: null, diastolic: null, pulse: null, source: "scale", created_at: created(d, t) });
		}
		const bt = hm(between(r, 20 * 60 + 15, 21 * 60 + 15));
		if (i % 5 === 2 && done(d, bt)) {
			body.push({ entry_id: `demo-body-${++bodyN}`, measured_at: `${d}T${bt}`, weight_kg: null, body_fat_pct: null, systolic: intIn(r, 114, 128), diastolic: intIn(r, 71, 81), pulse: intIn(r, 58, 68), source: "cuff", created_at: created(d, bt) });
		}
	});
	out.push(...inserts("body_readings", body));

	// --- Daily metrics from a wearable: weekly rhythm + noise, a few days missing ---
	const metrics = [], gapDays = new Set([11, 29, 44]);
	dates.forEach((d, i) => {
		if (gapDays.has(i)) return;
		const x = i / (DAYS - 1), wd = weekday(d), lift = trained.has(d), weekend = wd >= 5;
		const { r, bedMin, awake, deep, rem, light, wakeMin } = sleepOf(i);
		const wake = hm(wakeMin);
		if (!done(d, wake)) return;
		let steps = (weekend ? (wd === 5 ? 11500 : 6800) : 8600) + (lift ? 1200 : 0) + 1700 * gauss(r);
		steps = Math.max(2500, steps);
		// Today: only the part of the day so far.
		if (d === today) {
			const nowMin = Number(now.slice(11, 13)) * 60 + Number(now.slice(14, 16));
			steps *= Math.max(0, Math.min(1, (nowMin - wakeMin + 1440 * (wakeMin >= 1440 ? 1 : 0)) / (15 * 60)));
		}
		const hard = trained.has(addDays(d, -1)), deloadDay = weekOf(d) === deloadW;
		metrics.push({
			date: d, steps: Math.round(steps), active_kcal: round(steps * 0.042 + (lift ? 290 : 0) + 40 * gauss(r)),
			resting_hr: round(58.5 - 3 * x + (hard ? 1.5 : 0) + 1.2 * gauss(r)), hrv_ms: round(56 + 7 * x - (hard ? 5 : 0) + (deloadDay ? 6 : 0) + 4.5 * gauss(r)),
			sleep_h: round(deep + rem + light, 2), deep_h: deep, rem_h: rem, light_h: light, awake_h: awake,
			bed_time: hm((bedMin + 1440) % 1440), wake_time: wake, weight_kg: null, body_fat_pct: null,
			vo2max: wd === 6 ? round(44.2 + 0.8 * x + 0.3 * gauss(r), 1) : null, source: "wearable", updated_at: created(d, "09:00"),
		});
	});
	out.push(...inserts("daily_metrics", metrics));

	// --- Medications: three generic supplements, one dose change; mostly taken. Every plan starts on the first
	// seeded day, so the log covers every scheduled day (adherence over 90 days is not diluted by unlogged days). ---
	const creatineStart = start, creatineChange = addDays(start, 25);
	out.push(...inserts("med_protocol", [
		{ name: "Vitamin D3", dose: 2000, unit: "IU", schedule: null, days: null, start, end: null, notes: "with breakfast", stopped: 0 },
		{ name: "Creatine", dose: 3, unit: "g", schedule: null, days: "every 2 days", start: creatineStart, end: addDays(creatineChange, -1), notes: "with lunch", stopped: 0 },
		{ name: "Creatine", dose: 5, unit: "g", schedule: null, days: "every 2 days", start: creatineChange, end: null, notes: "with lunch", stopped: 0 },
		{ name: "Magnesium glycinate", dose: 200, unit: "mg", schedule: null, days: "Mon,Tue,Wed,Thu,Fri", start, end: null, notes: "before bed", stopped: 0 },
	]));
	const medlog = [];
	let medN = 0;
	dates.forEach((d, i) => {
		const r = rng(`meds-${i}`), lastWeek = i >= DAYS - 7;
		const due = [
			["Vitamin D3", 2000, "IU", wakeOn[i] + between(r, 35, 80)], // with breakfast, after waking
			...(daysApart(creatineStart, d) % 2 === 0 ? [["Creatine", d >= creatineChange ? 5 : 3, "g", between(r, 12 * 60 + 5, 13 * 60 + 20)]] : []),
			...(weekday(d) <= 4 ? [["Magnesium glycinate", 200, "mg", between(r, 21 * 60 + 20, 22 * 60 + 20)]] : []),
		];
		for (const [name, dose, unit, min] of due) {
			const miss = r() < 0.1;
			// The last 7 days (what get_med_log shows by default) miss exactly one Vitamin D dose.
			if (lastWeek ? name === "Vitamin D3" && i === DAYS - 4 : miss) continue;
			const t = hm(min);
			if (!done(d, t)) continue;
			medlog.push({ entry_id: `demo-med-${++medN}`, taken_at: `${d}T${t}`, name, dose, unit, notes: null, created_at: created(d, t) });
		}
	});
	out.push(...inserts("med_log", medlog));

	// --- Bloodwork: two draws ~6 weeks apart; LDL flagged high, hs-CRP printed as "<0.3" ---
	const draws = [[addDays(today, -49), 1], [addDays(today, -7), 2]];
	const markers = [
		// marker, unit, ref_low, ref_high, group, [draw 1, draw 2]
		["Total Cholesterol", "mg/dL", 100, 199, "Lipids", ["196", "188"]],
		["LDL", "mg/dL", 0, 99, "Lipids", ["124", "112"]],
		["HDL", "mg/dL", 40, 90, "Lipids", ["52", "55"]],
		["Triglycerides", "mg/dL", 0, 149, "Lipids", ["98", "84"]],
		["Glucose", "mg/dL", 70, 99, "Metabolic", ["91", "88"]],
		["HbA1c", "%", 4, 5.6, "Metabolic", ["5.3", "5.2"]],
		["ALT", "U/L", 7, 55, "Liver", ["31", "27"]],
		["AST", "U/L", 8, 48, "Liver", ["29", "33"]],
		["Creatinine", "mg/dL", 0.7, 1.3, "Kidney", ["1.08", "1.16"]],
		["TSH", "mIU/L", 0.4, 4.5, "Thyroid", ["1.9", "2.1"]],
		["Vitamin D, 25-OH", "ng/mL", 30, 100, "Vitamins", ["34", "41"]],
		["hs-CRP", "mg/L", 0, 3, "Inflammation", ["0.9", "<0.3"]],
	];
	const labs = [];
	for (const [d, n] of draws) {
		for (const [marker, unit, ref_low, ref_high, grp, vals] of markers) {
			const text = vals[n - 1];
			labs.push({ entry_id: `demo-labs-${n}`, date: d, marker, value: Number(text.replace(/^[<>]/, "")), value_text: text, unit, ref_low, ref_high, lab: "Demo Lab", grp, created_at: created(d, "08:00") });
		}
	}
	out.push(...inserts("bloodwork", labs));

	// --- Ingest log: the wearable's daily sync over the last two weeks ---
	const ingest = [];
	dates.slice(-14).forEach((d, k) => {
		const r = rng(`ingest-${k}`), t = hm(between(r, 7 * 60 + 30, 8 * 60 + 30));
		if (!done(d, t)) return;
		ingest.push({ received_at: utcOf(`${d}T${t}`, timezone), source: "health_connect", records: intIn(r, 9, 16), error: k === 5 ? "partial: sleep stages missing, retried" : null });
	});
	out.push(...inserts("ingest_log", ingest));

	return out;
}
