// Workout tools: create_routine, get_routines, delete_routine, log_workout, get_workouts, get_exercise_history.
// One logged workout call = one entry_id over many rows of workout_sets (one row per set).
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	addDays, cleanValue, day, DUP_MS, entryDate, ENTRY_ID_RULE, entryIdArg, err, forceArg, fromKg, getSettings, json, localToday, range, round, toKg, unitOf,
	utcAgo, weightUnit, type Kind,
} from "./util";

const SET_TYPES = ["warmup", "normal", "failure", "dropset"] as const;
const SET_COLS = ["set_type", "weight_kg", "reps", "rpe", "duration_s", "distance_m"] as const;
const lc = (x: unknown) => String(x ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export const workoutKind: Kind = {
	table: "workout_sets",
	time: "date",
	multiRow: true,
	fields: {
		date: { col: "date", type: "date", required: true },
		routine: { col: "routine", type: "text" },
		exercise: { col: "exercise", type: "text", required: true },
		set_type: { col: "set_type", type: "enum", values: SET_TYPES, required: true, perRow: true },
		weight: { col: "weight_kg", type: "number", weight: true, min: 0, max: 1000, perRow: true },
		reps: { col: "reps", type: "int", min: 0, max: 1000, perRow: true },
		rpe: { col: "rpe", type: "number", min: 1, max: 10, perRow: true },
		duration_s: { col: "duration_s", type: "int", min: 1, max: 86400, perRow: true },
		distance_m: { col: "distance_m", type: "number", min: 1, max: 1000000, perRow: true },
		notes: { col: "notes", type: "text", perRow: true },
	},
	check: (r) => (r.reps == null && r.duration_s == null && r.distance_m == null
		? `${r.exercise ?? "A set"}${r.set_no ? ` set ${r.set_no}` : ""} needs reps, duration_s or distance_m.` : null),
	show: ({ id, created_at, ...r }, u) => ({ ...r, weight: fromKg(r.weight_kg, u), weight_unit: u }),
};

// --- Showing sets ---

const num = (v: number) => String(round(v, 2));
// One set as text, e.g. "warmup 60 kg × 5", "140 kg × 1 @ RPE 8", "60 s", "5000 m in 1500 s".
export function setText(r: Record<string, any>, u: "kg" | "lb") {
	const parts: string[] = [];
	if (r.weight_kg != null && r.weight_kg > 0) parts.push(`${num(fromKg(r.weight_kg, u)!)} ${u}${r.reps != null ? ` × ${r.reps}` : ""}`);
	else if (r.reps != null) parts.push(`${r.reps} reps`);
	if (r.distance_m != null) parts.push(`${num(r.distance_m)} m`);
	if (r.duration_s != null) parts.push(`${parts.length ? "in " : ""}${r.duration_s} s`);
	if (r.rpe != null) parts.push(`@ RPE ${num(r.rpe)}`);
	return `${r.set_type && r.set_type !== "normal" ? `${r.set_type} ` : ""}${parts.join(" ")}`;
}
// Consecutive identical sets as one line ("5 sets: 120 kg × 8 @ RPE 8"); different sets never merge.
function summary(rows: Record<string, any>[], u: "kg" | "lb") {
	const out: { text: string; n: number }[] = [];
	for (const r of rows) {
		const t = setText(r, u), last = out[out.length - 1];
		if (last && last.text === t) last.n++;
		else out.push({ text: t, n: 1 });
	}
	return out.map((x) => (x.n > 1 ? `${x.n} sets: ${x.text}` : x.text));
}
// A set as get_workouts returns it (nulls left out).
function showSet(r: Record<string, any>, u: "kg" | "lb") {
	const o: Record<string, unknown> = { set_no: r.set_no, set_type: r.set_type };
	if (r.weight_kg != null) o.weight = fromKg(r.weight_kg, u);
	for (const c of ["reps", "rpe", "duration_s", "distance_m", "notes"]) if (r[c] != null) o[c] = r[c];
	o.entry_id = r.entry_id;
	return o;
}
// Exercises of a list of rows (oldest first): grouped by name (case-insensitive) in first-seen order, sets by set_no.
function byExercise(rows: Record<string, any>[]) {
	const m = new Map<string, Record<string, any>[]>();
	for (const r of rows) {
		const k = lc(r.exercise);
		if (!m.has(k)) m.set(k, []);
		m.get(k)!.push(r);
	}
	for (const v of m.values()) v.sort((a, b) => (a.set_no ?? 0) - (b.set_no ?? 0) || a.id - b.id);
	return [...m.values()];
}

// Content of a set, for comparing a call with stored rows.
const sig = (r: Record<string, any>) => JSON.stringify([lc(r.exercise), ...SET_COLS.map((c) => r[c] ?? null)]);
const sameMultiset = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// Epley estimated one-rep max; a single is its own weight.
export const epley = (kg: number, reps: number) => (reps === 1 ? kg : kg * (1 + reps / 30));

// --- Schemas ---

const setSchema = z.object({
	set_type: z.enum(SET_TYPES).optional().describe("warmup | normal (default) | failure (taken to failure) | dropset"),
	weight: z.number().optional().describe("Load in `unit` (barbell total, or one dumbbell); leave out for bodyweight, timed or cardio sets"),
	reps: z.number().int().optional().describe("Reps done"),
	rpe: z.number().optional().describe("Rate of perceived exertion 1-10 (e.g. 8 = two reps left), if the user gives it"),
	duration_s: z.number().int().optional().describe("Seconds, for timed sets (plank) or cardio (a 25 min run = 1500)"),
	distance_m: z.number().optional().describe("Metres, for cardio (5 km = 5000)"),
	notes: z.string().optional(),
});

export function registerWorkoutTools(server: McpServer) {
	server.registerTool("create_routine", {
		description: "Create or replace a routine (a workout template) by name: the name is matched without regard to case; an "
			+ "existing routine's notes and whole item list are replaced. items are in the order they are done; the same exercise "
			+ "may appear more than once (e.g. Squat 1 set x 1 rep @ RPE 8 as a top single, then Squat 5 x 8 back-offs). Per item: "
			+ "sets, rep_min/rep_max (a range like 8-12, or the same number for fixed reps), target_weight in `unit` (default from "
			+ "settings), target_rpe, duration_s (timed items: plank 3 x 60 s = sets 3, duration_s 60), rest_s, notes. A routine is a plan only; log what was done with log_workout.",
		inputSchema: z.object({
			name: z.string().min(1).describe("Routine name, e.g. 'Lower A'"),
			notes: z.string().optional(),
			unit: weightUnit,
			items: z.array(z.object({
				exercise: z.string().min(1),
				sets: z.number().int().optional().describe("Number of sets"),
				rep_min: z.number().int().optional().describe("Reps, or the low end of a range"),
				rep_max: z.number().int().optional().describe("High end of a rep range; default rep_min"),
				target_weight: z.number().optional().describe("Planned load in `unit`"),
				target_rpe: z.number().optional().describe("Planned RPE 1-10"),
				duration_s: z.number().int().optional().describe("Seconds per set for timed items (plank 60 s = 60)"),
				rest_s: z.number().int().optional().describe("Rest between sets, seconds"),
				notes: z.string().optional(),
			})).min(1).max(100).describe("Exercises in order"),
		}),
	}, async ({ name, notes, unit, items }) => {
		const s = await getSettings(), u = unitOf(unit, s), nm = name.trim().replace(/\s+/g, " ");
		if (!nm) return err("name is empty. Nothing written.");
		const rows: unknown[][] = [];
		for (const [i, it] of items.entries()) {
			const at = `item ${i + 1} (${it.exercise})`;
			const repMax = it.rep_max ?? it.rep_min;
			if (!it.exercise.trim()) return err(`item ${i + 1}: exercise is empty. Nothing written.`);
			if (it.sets !== undefined && (it.sets < 1 || it.sets > 50)) return err(`${at}: sets ${it.sets} must be 1 to 50. Nothing written.`);
			if ((it.rep_min !== undefined && (it.rep_min < 1 || it.rep_min > 1000)) || (repMax !== undefined && (repMax < 1 || repMax > 1000))) return err(`${at}: reps must be 1 to 1000. Nothing written.`);
			if (it.rep_min !== undefined && repMax !== undefined && repMax < it.rep_min) return err(`${at}: rep_max ${repMax} is below rep_min ${it.rep_min}. Nothing written.`);
			const kg = it.target_weight === undefined ? null : toKg(it.target_weight, u);
			if (kg !== null && (kg < 0 || kg > 1000)) return err(`${at}: target_weight ${it.target_weight} ${u} is not possible. Nothing written.`);
			if (it.target_rpe !== undefined && (it.target_rpe < 1 || it.target_rpe > 10)) return err(`${at}: target_rpe must be 1 to 10. Nothing written.`);
			if (it.rest_s !== undefined && (it.rest_s < 0 || it.rest_s > 3600)) return err(`${at}: rest_s must be 0 to 3600. Nothing written.`);
			if (it.duration_s !== undefined && (it.duration_s < 1 || it.duration_s > 86400)) return err(`${at}: duration_s must be 1 to 86400. Nothing written.`);
			rows.push([i + 1, it.exercise.trim(), it.sets ?? null, it.rep_min ?? null, repMax ?? null, kg, it.target_rpe ?? null, it.duration_s ?? null, it.rest_s ?? null, it.notes?.trim() || null]);
		}
		const old = await env.DB.prepare("SELECT id, name FROM routines WHERE lower(name) = lower(?)").bind(nm).first<{ id: number; name: string }>();
		const ins = "INSERT INTO routine_items (routine_id, ord, exercise, sets, rep_min, rep_max, target_kg, target_rpe, duration_s, rest_s, notes) ";
		const stmts = old
			? [
				env.DB.prepare("UPDATE routines SET name = ?, notes = ? WHERE id = ?").bind(nm, notes?.trim() || null, old.id),
				env.DB.prepare("DELETE FROM routine_items WHERE routine_id = ?").bind(old.id),
				...rows.map((r) => env.DB.prepare(`${ins}VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(old.id, ...r)),
			]
			: [
				env.DB.prepare("INSERT INTO routines (name, notes) VALUES (?, ?)").bind(nm, notes?.trim() || null),
				...rows.map((r) => env.DB.prepare(`${ins}SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM routines WHERE name = ?`).bind(...r, nm)),
			];
		await env.DB.batch(stmts);
		const [routine] = await loadRoutines(nm, u);
		return json({ status: old ? "replaced" : "created", written: true, routine });
	});

	server.registerTool("get_routines", {
		description: "List the saved routines (workout templates) with their items in order: exercise, sets, rep_min/rep_max, "
			+ "target_weight (in `unit`, default from settings), target_rpe, duration_s (timed items), rest_s, notes. name returns just that routine.",
		inputSchema: z.object({ name: z.string().optional().describe("Only this routine (case-insensitive)"), unit: weightUnit }),
	}, async ({ name, unit }) => {
		const u = unitOf(unit, await getSettings());
		const routines = await loadRoutines(name, u);
		if (name && !routines.length) return err(`No routine named '${name}'. Saved: ${(await loadRoutines(undefined, u)).map((r) => r.name).join(", ") || "none"}.`, { status: "not_found" });
		return json({ unit: u, count: routines.length, routines });
	});

	server.registerTool("delete_routine", {
		description: "Delete a saved routine (template) by name, for good. Logged workouts that name it are kept. Confirm with "
			+ "the user first. Returns the deleted routine, so it can be created again.",
		inputSchema: z.object({ name: z.string().min(1).describe("Routine name (case-insensitive)") }),
	}, async ({ name }) => {
		const u = unitOf(undefined, await getSettings());
		const [routine] = await loadRoutines(name, u);
		if (!routine) return err(`No routine named '${name}'. Nothing deleted.`, { status: "not_found" });
		await env.DB.batch([
			env.DB.prepare("DELETE FROM routine_items WHERE routine_id = ?").bind(routine.id),
			env.DB.prepare("DELETE FROM routines WHERE id = ?").bind(routine.id),
		]);
		return json({ status: "deleted", routine });
	});

	server.registerTool("log_workout", {
		description: "Log sets that were done: one call can hold the whole session or a single set. exercises lists each "
			+ "exercise with its sets IN THE ORDER DONE; the same exercise may appear more than once (e.g. Squat top single "
			+ "1 x 140 kg @ RPE 8, then Squat 5 x 8 back-offs at 120 kg: log every set as its own item, 5 back-offs = 5 sets). "
			+ "Each set: set_type (warmup | normal (default) | failure | dropset), weight in `unit` ('kg' or 'lb', default from "
			+ "settings; leave out for bodyweight), reps, rpe, or duration_s (planks, cardio) and distance_m (runs, rows: 5 km = "
			+ "5000). Each set needs reps, duration_s or distance_m. date = the local day (YYYY-MM-DD, default today, not in the "
			+ "future). Set numbers (set_no) count per exercise per day and continue across calls. Logging set by set is fine: "
			+ "a call with ONE set is always written as the next set, even if it is identical to the last one (3 x 10 at 60 kg "
			+ "sent one set per call = sets 1, 2, 3). routine = the routine name if the user follows one (optional). All sets of "
			+ "a call share one entry_id. Replies: 'logged' (written; rows with set_no); 'already_logged' (this entry_id is stored "
			+ "already: nothing written; differences lists sets that differ); 'possible_duplicate' (only for calls with 2 or more "
			+ "sets: the same sets were logged for that day in the last 2 hours without entry_id: NOT written. If it was a re-send, "
			+ "say it is already logged; if the user really did them all again, call again with force=true). Fix a set with update_entry, "
			+ "remove sets with delete_entry (kind 'workout', entry_id, exercise, set_no). " + ENTRY_ID_RULE,
		inputSchema: z.object({
			date: day.optional().describe("Local day the workout was done, YYYY-MM-DD; default today"),
			routine: z.string().optional().describe("Routine name followed, if any"),
			unit: weightUnit,
			exercises: z.array(z.object({
				exercise: z.string().min(1).describe("Exercise name, e.g. 'Back Squat', 'Plank', 'Run'"),
				sets: z.array(setSchema).min(1).max(100).describe("Sets in the order done"),
			})).min(1).max(50),
			entry_id: entryIdArg,
			force: forceArg,
		}),
	}, async (a) => {
		const s = await getSettings(), u = unitOf(a.unit, s), tz = s.timezone;
		const d = entryDate(a.date, "date", tz);
		if ("error" in d) return err(`${d.error} Nothing written.`);
		const routine = a.routine?.trim().replace(/\s+/g, " ") || null;
		// Validate every set first: one bad set writes nothing.
		const sets: Record<string, any>[] = [];
		for (const e of a.exercises) {
			const ex = e.exercise.trim().replace(/\s+/g, " ");
			if (!ex) return err("An exercise name is empty. Nothing written.");
			for (const [j, x] of e.sets.entries()) {
				const row: Record<string, any> = { date: d.ok, routine, exercise: ex, set_type: x.set_type ?? "normal" };
				for (const f of ["weight", "reps", "rpe", "duration_s", "distance_m", "notes"] as const) {
					if (x[f] === undefined) continue;
					const c = cleanValue(f, workoutKind.fields[f], x[f], u, tz);
					if ("error" in c) return err(`${ex} set ${j + 1}: ${c.error} Nothing written.`);
					row[workoutKind.fields[f].col] = c.ok;
				}
				const bad = workoutKind.check!(row);
				if (bad) return err(`${ex} set ${j + 1}: ${bad} Nothing written.`);
				sets.push(row);
			}
		}
		if (sets.length > 300) return err("More than 300 sets in one call. Split the log. Nothing written.");
		const mine = sets.map(sig);
		const show = (rows: Record<string, any>[]) => rows.map((r) => workoutKind.show(r, u));
		const stored = (id: string) => env.DB.prepare("SELECT * FROM workout_sets WHERE entry_id = ? ORDER BY id").bind(id).all<Record<string, any>>().then((r) => r.results);
		const already = (id: string, rows: Record<string, any>[]) => {
			const left = rows.map(sig), missing: string[] = [];
			sets.forEach((x, i) => { const k = left.indexOf(mine[i]); if (k >= 0) left.splice(k, 1); else missing.push(`${x.exercise} ${setText(x, u)}`); });
			const extra = rows.filter((r) => left.includes(sig(r))).map((r) => `${r.exercise} set ${r.set_no}: ${setText(r, u)}`);
			const differs = missing.length || extra.length;
			return json({
				status: "already_logged", written: false, entry_id: id, rows: show(rows),
				...(differs ? {
					differences: { not_stored: missing, stored_not_sent: extra },
					message: `NOT WRITTEN: entry ${id} already holds other sets. Fix stored sets with update_entry / delete_entry (kind 'workout', entry_id '${id}', exercise, set_no); log sets that are not stored with a new log_workout call holding only those sets and no entry_id.`,
				} : {}),
			});
		};
		if (a.entry_id) {
			const rows = await stored(a.entry_id);
			if (rows.length) return already(a.entry_id, rows);
		}
		const [dayRows, routineRow] = await env.DB.batch<Record<string, any>>([
			env.DB.prepare("SELECT * FROM workout_sets WHERE date = ? ORDER BY id").bind(d.ok),
			env.DB.prepare("SELECT name FROM routines WHERE lower(name) = lower(?)").bind(routine ?? ""),
		]);
		// A single set is always the next set (set-by-set logging); only a re-sent multi-set call is a likely duplicate.
		if (!a.entry_id && !a.force && sets.length > 1) {
			const since = utcAgo(DUP_MS), recent = new Map<string, Record<string, any>[]>();
			for (const r of dayRows.results) if (r.created_at >= since) recent.set(r.entry_id, [...(recent.get(r.entry_id) ?? []), r]);
			for (const [eid, rows] of recent) {
				if (!sameMultiset(rows.map(sig), mine)) continue;
				return json({
					status: "possible_duplicate", written: false, entry_id: eid,
					message: `NOT WRITTEN: the same ${rows.length} sets were logged for ${d.ok} less than 2 hours ago (entry_id '${eid}').`,
					what_to_do: "Do not say it is logged now. If this was a re-send, it is already logged. If the user really did all these sets again, call log_workout again with the same arguments plus force=true.",
					rows: show(rows),
				});
			}
		}
		const id = a.entry_id ?? crypto.randomUUID(), now = utcAgo(0);
		const cols = ["entry_id", "date", "routine", "exercise", "set_no", ...SET_COLS, "notes", "created_at"];
		// One transaction. The first insert skips an entry_id that exists (a concurrent retry); each later insert runs only
		// when the one before it wrote its row (changes() = 1), so an entry is written whole or not at all.
		// set_no is computed inside each insert (next number per exercise for the day), so concurrent calls never share one.
		const val = (c: string) => (c === "set_no" ? "COALESCE((SELECT MAX(set_no) FROM workout_sets WHERE date = ? AND lower(exercise) = lower(?)), 0) + 1" : "?");
		const arg = (c: string, x: Record<string, any>) => (c === "set_no" ? [x.date, x.exercise] : [c === "entry_id" ? id : c === "created_at" ? now : x[c] ?? null]);
		const stmts = sets.map((x, i) => env.DB.prepare(
			`INSERT INTO workout_sets (${cols.join(", ")}) SELECT ${cols.map(val).join(", ")} WHERE ${i === 0 ? "NOT EXISTS (SELECT 1 FROM workout_sets WHERE entry_id = ?)" : "changes() = 1"} RETURNING *`,
		).bind(...cols.flatMap((c) => arg(c, x)), ...(i === 0 ? [id] : [])));
		const res = await env.DB.batch<Record<string, any>>(stmts);
		const rows = res.flatMap((r) => r.results);
		if (!rows.length) return already(id, await stored(id));
		const warnings: string[] = [];
		if (routine && !routineRow.results.length) warnings.push(`'${routine}' is not a saved routine (get_routines lists them). The sets are stored with that routine name anyway; fix it with update_entry if it is a typo.`);
		return json({
			status: "logged", written: true, entry_id: id, date: d.ok, sets_written: rows.length, unit: u,
			exercises: byExercise(rows).map((g) => ({ exercise: g[0].exercise, summary: summary(g, u), set_nos: g.map((r) => r.set_no) })),
			rows: show(rows), ...(warnings.length ? { warnings } : {}),
		});
	});

	server.registerTool("get_workouts", {
		description: "Logged workouts, grouped by date (oldest first), then by exercise in the order first done that day, with "
			+ "every set in order (set_no, set_type, weight in `unit`, reps, rpe, duration_s, distance_m, notes, entry_id). Each "
			+ "exercise also has summary lines: identical consecutive sets merge ('5 sets: 120 kg × 8 @ RPE 8'), different sets "
			+ "never do, so a top single and its back-offs stay separate lines. Filter by start_date/end_date (default the last "
			+ "30 days), exercise and routine (case-insensitive), or entry_id (any date). Up to 5,000 sets.",
		inputSchema: z.object({
			start_date: day.optional().describe("YYYY-MM-DD, inclusive; default 29 days before end_date"),
			end_date: day.optional().describe("YYYY-MM-DD, inclusive; default today"),
			exercise: z.string().optional().describe("Only this exercise"),
			routine: z.string().optional().describe("Only sets logged with this routine"),
			entry_id: z.string().optional().describe("Only this entry (all dates)"),
			unit: weightUnit,
		}),
	}, async (a) => {
		const s = await getSettings(), u = unitOf(a.unit, s);
		const where: string[] = [], args: unknown[] = [];
		let r: { start?: string; end?: string } = {};
		if (a.entry_id) { where.push("entry_id = ?"); args.push(a.entry_id); }
		else {
			const x = range(a.start_date, a.end_date, s.timezone, 30, 3660);
			if ("error" in x) return err(x.error!);
			r = x;
			where.push("date >= ? AND date <= ?"); args.push(x.start, x.end);
		}
		if (a.exercise) { where.push("lower(exercise) = ?"); args.push(lc(a.exercise)); }
		if (a.routine) { where.push("lower(routine) = ?"); args.push(lc(a.routine)); }
		const { results } = await env.DB.prepare(`SELECT * FROM workout_sets WHERE ${where.join(" AND ")} ORDER BY date, id LIMIT 5001`).bind(...args).all<Record<string, any>>();
		const rows = results.slice(0, 5000), days = new Map<string, Record<string, any>[]>();
		for (const x of rows) days.set(x.date, [...(days.get(x.date) ?? []), x]);
		return json({
			...(r.start ? { start_date: r.start, end_date: r.end } : { entry_id: a.entry_id }), unit: u, sets: rows.length, days_count: days.size,
			days: [...days].map(([date, dr]) => ({
				date,
				routines: [...new Set(dr.map((x) => x.routine).filter(Boolean))],
				entry_ids: [...new Set(dr.map((x) => x.entry_id))],
				exercises: byExercise(dr).map((g) => ({ exercise: g[0].exercise, summary: summary(g, u), sets: g.map((x) => showSet(x, u)) })),
			})),
			...(results.length > 5000 ? { truncated: true, message: "Only the first 5,000 sets are shown. Ask for a shorter range for the rest." } : {}),
		});
	});

	server.registerTool("get_exercise_history", {
		description: "Progress per exercise over all logged workouts (warm-up sets are left out everywhere here): last_session "
			+ "(date and its working sets in order), best_e1rm (the set with the highest estimated one-rep max, Epley: weight x "
			+ "(1 + reps/30), a single counts as its weight), heaviest (the heaviest set; more reps break a tie), longest_duration_s "
			+ "and longest_distance_m for timed or cardio sets, and recent_sessions (up to 10, newest first, with each day's best "
			+ "e1rm). exercise picks one exercise (case-insensitive); without it every exercise logged in the last 90 days. "
			+ "Weights in `unit` (default from settings). Use it to suggest the next session's weights.",
		inputSchema: z.object({
			exercise: z.string().optional().describe("Exercise name; default every exercise trained in the last 90 days"),
			unit: weightUnit,
		}),
	}, async ({ exercise, unit }) => {
		const s = await getSettings(), u = unitOf(unit, s);
		const since = addDays(localToday(s.timezone), -89);
		const { results } = exercise
			? await env.DB.prepare("SELECT * FROM workout_sets WHERE lower(exercise) = ? AND set_type <> 'warmup' ORDER BY date, id LIMIT 20000").bind(lc(exercise)).all<Record<string, any>>()
			: await env.DB.prepare("SELECT * FROM workout_sets WHERE set_type <> 'warmup' AND lower(exercise) IN (SELECT lower(exercise) FROM workout_sets WHERE date >= ?) ORDER BY date, id LIMIT 20000")
				.bind(since).all<Record<string, any>>();
		if (exercise && !results.length) {
			const { results: names } = await env.DB.prepare("SELECT exercise, MAX(date) AS last FROM workout_sets GROUP BY lower(exercise) ORDER BY last DESC LIMIT 100").all<{ exercise: string }>();
			return err(`No working sets of '${exercise}' logged. Logged exercises: ${names.map((n) => n.exercise).join(", ") || "none"}.`, { status: "not_found" });
		}
		const w = (kg: number) => fromKg(kg, u);
		const setOut = (r: Record<string, any>) => ({ date: r.date, ...showSet(r, u), text: setText(r, u) });
		const out = byExercise(results).map((all) => {
			const rows = [...all].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.set_no ?? 0) - (b.set_no ?? 0) || a.id - b.id));
			const dates = [...new Set(rows.map((r) => r.date))];
			const loaded = rows.filter((r) => r.weight_kg > 0 && r.reps >= 1);
			const e1 = (r: Record<string, any>) => epley(r.weight_kg, r.reps);
			const best = loaded.reduce<Record<string, any> | null>((b, r) => (!b || e1(r) > e1(b) ? r : b), null);
			const heavy = loaded.reduce<Record<string, any> | null>((b, r) => (!b || r.weight_kg > b.weight_kg || (r.weight_kg === b.weight_kg && r.reps > b.reps) ? r : b), null);
			const maxOf = (c: string) => rows.reduce<Record<string, any> | null>((b, r) => (r[c] != null && (!b || r[c] > b[c]) ? r : b), null);
			const dur = maxOf("duration_s"), dist = maxOf("distance_m");
			const lastDay = dates[dates.length - 1];
			return {
				exercise: rows[rows.length - 1].exercise, sessions: dates.length, first_date: dates[0], last_date: lastDay,
				last_session: { date: lastDay, summary: summary(rows.filter((r) => r.date === lastDay), u), sets: rows.filter((r) => r.date === lastDay).map((r) => showSet(r, u)) },
				best_e1rm: best ? { ...setOut(best), e1rm: w(e1(best)) } : null,
				heaviest: heavy ? setOut(heavy) : null,
				...(dur ? { longest_duration_s: setOut(dur) } : {}),
				...(dist ? { longest_distance_m: setOut(dist) } : {}),
				recent_sessions: dates.slice(-10).reverse().map((dt) => {
					const ds = rows.filter((r) => r.date === dt), dl = ds.filter((r) => r.weight_kg > 0 && r.reps >= 1);
					const top = dl.reduce<Record<string, any> | null>((b, r) => (!b || e1(r) > e1(b) ? r : b), null);
					return { date: dt, working_sets: ds.length, summary: summary(ds, u), ...(top ? { best_e1rm: w(e1(top)), best_set: setText(top, u) } : {}) };
				}),
			};
		});
		return json({ unit: u, ...(exercise ? {} : { since }), exercises: out });
	});
}

type RoutineOut = { id: number; name: string; notes: string | null; items: Record<string, unknown>[] };
async function loadRoutines(name: string | undefined, u: "kg" | "lb"): Promise<RoutineOut[]> {
	const [rs, items] = await env.DB.batch<Record<string, any>>([
		env.DB.prepare(`SELECT * FROM routines ${name ? "WHERE lower(name) = lower(?)" : ""} ORDER BY name`).bind(...(name ? [name.trim().replace(/\s+/g, " ")] : [])),
		env.DB.prepare(`SELECT ri.* FROM routine_items ri JOIN routines r ON r.id = ri.routine_id ${name ? "WHERE lower(r.name) = lower(?)" : ""} ORDER BY ri.routine_id, ri.ord`)
			.bind(...(name ? [name.trim().replace(/\s+/g, " ")] : [])),
	]);
	return rs.results.map((r) => ({
		id: r.id, name: r.name, notes: r.notes,
		items: items.results.filter((i) => i.routine_id === r.id).map((i) => ({
			order: i.ord, exercise: i.exercise, sets: i.sets, rep_min: i.rep_min, rep_max: i.rep_max,
			reps: i.rep_min == null ? null : i.rep_max != null && i.rep_max !== i.rep_min ? `${i.rep_min}-${i.rep_max}` : String(i.rep_min),
			target_weight: fromKg(i.target_kg, u), target_rpe: i.target_rpe, duration_s: i.duration_s, rest_s: i.rest_s, notes: i.notes,
		})),
	}));
}
