// Nutrition tools: log_meal, get_meals, get_nutrition_summary, set_goal, get_goals.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	addDays, cleanValue, day, ENTRY_ID_RULE, entryIdArg, err, forceArg, fromKg, getSettings, json, localTime, localToday, endOf, logOne, range, round, toKg, unitOf, weightUnit,
	type Kind,
} from "./util";

const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"] as const;
// Highest value ONE meal can have; anything above is a typo (a big day is several meals).
const MEAL_NUMS = { kcal: 5000, protein_g: 400, carbs_g: 800, fat_g: 400, fiber_g: 150, sugar_g: 600, sodium_mg: 20000 } as const;
type MealNum = keyof typeof MEAL_NUMS;
const NUM_KEYS = Object.keys(MEAL_NUMS) as MealNum[];

const mealKey = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

// kcal far from 4 P + 4 C + 9 F, or sugar/fiber above carbs: stored, but flagged to check.
function mealWarnings(m: Record<string, any>): string[] {
	const w: string[] = [];
	const { kcal, protein_g: p, carbs_g: c, fat_g: f, fiber_g: fib, sugar_g: sug } = m;
	if ([kcal, p, c, f].every((v) => typeof v === "number")) {
		const est = 4 * p + 4 * c + 9 * f, diff = Math.abs(est - kcal);
		if (diff > 75 && diff > 0.35 * Math.max(kcal, est)) {
			w.push(`kcal ${kcal} does not fit the macros (4 x protein + 4 x carbs + 9 x fat = ${Math.round(est)}). Check for a typo; fix it with update_entry.`);
		}
	}
	if (typeof c === "number" && typeof sug === "number" && sug > c) w.push(`sugar_g ${sug} is more than carbs_g ${c} (sugar is part of carbs).`);
	if (typeof c === "number" && typeof fib === "number" && fib > c) w.push(`fiber_g ${fib} is more than carbs_g ${c} (fiber is part of carbs).`);
	return w;
}

export const mealKind: Kind = {
	table: "meals",
	time: "logged_at",
	fields: {
		description: { col: "description", type: "text", required: true },
		meal_type: { col: "meal_type", type: "enum", values: MEAL_TYPES },
		logged_at: { col: "logged_at", type: "time", required: true },
		...Object.fromEntries(NUM_KEYS.map((k) => [k, { col: k, type: "number" as const, min: 0, max: MEAL_NUMS[k] }])),
		notes: { col: "notes", type: "text" },
	},
	warn: mealWarnings,
	show: ({ id, ...r }) => r,
};

// --- Goals: one row per metric per since date; the latest since <= a day applies. target 0 = goal removed from since on ---

const GOALS = ["kcal", "protein", "carbs", "fat", "fiber", "sugar", "sodium", "weight", "steps", "sleep"] as const;
const NUTRITION_GOALS = ["kcal", "protein", "carbs", "fat", "fiber", "sugar", "sodium"] as const;
const GOAL_UNIT: Record<string, string> = { kcal: "kcal", sodium: "mg", weight: "kg", steps: "steps", sleep: "h", protein: "g", carbs: "g", fat: "g", fiber: "g", sugar: "g" };
// Realistic daily targets (weight in kg); outside = a typo.
const GOAL_RANGE: Record<string, [number, number]> = {
	kcal: [500, 10000], protein: [1, 600], carbs: [1, 1500], fat: [1, 600], fiber: [1, 200], sugar: [1, 600],
	sodium: [100, 20000], weight: [20, 400], steps: [100, 100000], sleep: [1, 16],
};
// Daily total column for each nutrition goal.
const GOAL_COL: Record<string, MealNum> = { kcal: "kcal", protein: "protein_g", carbs: "carbs_g", fat: "fat_g", fiber: "fiber_g", sugar: "sugar_g", sodium: "sodium_mg" };

export type GoalRow = { id: number; metric: string; target: number; since: string };
const allGoals = (until: string) =>
	env.DB.prepare("SELECT id, metric, target, since FROM goals WHERE since <= ? ORDER BY since, id").bind(until).all<GoalRow>().then((r) => r.results);
// Goals in force on day d: per metric the row with the latest since <= d, unless that row removed it (target 0).
export function goalsOn(rows: GoalRow[], d: string) {
	const g: Record<string, GoalRow> = {};
	for (const r of rows) if (r.since <= d) g[r.metric] = r;
	return Object.fromEntries(Object.entries(g).filter(([, r]) => r.target > 0));
}
const showGoal = (r: GoalRow, u: "kg" | "lb") =>
	r.metric === "weight" ? { target: fromKg(r.target, u), unit: u, since: r.since } : { target: r.target, unit: GOAL_UNIT[r.metric], since: r.since };

export function registerNutritionTools(server: McpServer) {
	server.registerTool("log_meal", {
		description: "Log one meal or snack. Always give kcal, protein_g, carbs_g and fat_g: use the user's numbers, a label or "
			+ "published nutrition, else estimate them from the description and portion (an estimate is fine; this server makes no "
			+ "estimates itself). Also estimate fiber_g, sugar_g and sodium_mg when you can (0 when the food has none). "
			+ "logged_at = when it was eaten, local time YYYY-MM-DDTHH:MM in the owner's time zone (get_settings); default now; "
			+ "at most 1 hour ahead. Numbers out of range for one meal (negative, or e.g. kcal over 5000) are refused with nothing "
			+ "written; numbers that do not add up (kcal vs 4P+4C+9F) are stored and come back as warnings to check. "
			+ "Replies: status 'logged' (written, with entry_id); 'already_logged' (this entry_id is stored already; nothing written); "
			+ "'possible_duplicate' (the same description and meal_type within an hour of a meal logged in the last 2 hours; NOT "
			+ "written: if the user really ate it again, call again with force=true). To fix a meal use update_entry, to remove "
			+ "one delete_entry (kind 'meal'). " + ENTRY_ID_RULE,
		inputSchema: z.object({
			description: z.string().describe("What was eaten, with portion, e.g. 'Chicken burrito bowl, double chicken, no rice'"),
			meal_type: z.enum(MEAL_TYPES),
			logged_at: z.string().optional().describe("When it was eaten: local YYYY-MM-DDTHH:MM (24-hour, owner's time zone); default now"),
			kcal: z.number().describe("Calories of the whole meal; estimate if not given"),
			protein_g: z.number().describe("Protein, grams; estimate if not given"),
			carbs_g: z.number().describe("Carbohydrates, grams; estimate if not given"),
			fat_g: z.number().describe("Fat, grams; estimate if not given"),
			fiber_g: z.number().optional().describe("Fiber, grams (part of carbs); 0 if none"),
			sugar_g: z.number().optional().describe("Sugar, grams (part of carbs); 0 if none"),
			sodium_mg: z.number().optional().describe("Sodium in MILLIGRAMS (1 g of salt is about 400 mg sodium)"),
			notes: z.string().optional(),
			entry_id: entryIdArg,
			force: forceArg,
		}),
	}, async (a) => {
		const s = await getSettings(), u = unitOf(undefined, s);
		const cols: Record<string, unknown> = {};
		const given: [string, unknown][] = [
			["description", a.description], ["meal_type", a.meal_type], ["logged_at", a.logged_at], ["notes", a.notes],
			...NUM_KEYS.map((k) => [k, a[k]] as [string, unknown]),
		];
		for (const [f, v] of given) {
			if (v === undefined && f !== "logged_at") continue;
			const c = f === "logged_at" && v === undefined ? { ok: undefined } : cleanValue(f, mealKind.fields[f], v, u, s.timezone);
			if ("error" in c) return err(`${c.error} Nothing written.`);
			cols[f] = c.ok;
		}
		if (cols.logged_at === undefined) cols.logged_at = localTime(s.timezone);
		return logOne({
			kind: "meal", k: mealKind, cols, entryId: a.entry_id, force: a.force, timeGiven: a.logged_at !== undefined, unit: u, tool: "log_meal",
			same: (r) => mealKey(r.description) === mealKey(cols.description) && r.meal_type === cols.meal_type,
		});
	});

	server.registerTool("get_meals", {
		description: "Meals logged between two dates (inclusive, local dates in the owner's time zone), oldest first, each with "
			+ "entry_id, logged_at, meal_type, description and its numbers (null = not recorded). Or pass entry_id for one meal. "
			+ "Default: the last 7 days. Up to 2,000 meals; past that truncated: true says the list is partial.",
		inputSchema: z.object({
			start_date: day.optional().describe("YYYY-MM-DD, inclusive; default 6 days before end_date"),
			end_date: day.optional().describe("YYYY-MM-DD, inclusive; default today"),
			entry_id: z.string().optional().describe("Return only this meal"),
		}),
	}, async ({ start_date, end_date, entry_id }) => {
		if (entry_id) {
			const { results } = await env.DB.prepare("SELECT * FROM meals WHERE entry_id = ? ORDER BY id").bind(entry_id).all<Record<string, any>>();
			return json({ entry_id, count: results.length, meals: results.map(mealKind.show as any) });
		}
		const s = await getSettings(), r = range(start_date, end_date, s.timezone, 7, 3660);
		if ("error" in r) return err(r.error!);
		const { results } = await env.DB.prepare("SELECT * FROM meals WHERE logged_at >= ? AND logged_at < ? ORDER BY logged_at, id LIMIT 2001")
			.bind(r.start, endOf(r.end)).all<Record<string, any>>();
		const truncated = results.length > 2000;
		return json({
			start_date: r.start, end_date: r.end, timezone: s.timezone, count: Math.min(results.length, 2000),
			meals: results.slice(0, 2000).map(mealKind.show as any),
			...(truncated ? { truncated: true, message: "Only the first 2,000 meals are shown. Ask for a shorter range for the rest." } : {}),
		});
	});

	server.registerTool("get_nutrition_summary", {
		description: "Daily nutrition totals for every day between two dates (local dates; days without meals show meals: 0), "
			+ "compared with the goals in force on EACH day (set_goal keeps history, so a goal changed mid-range applies from "
			+ "its since date). Per day: meals, totals {kcal, protein_g, carbs_g, fat_g, fiber_g, sugar_g, sodium_mg} (null = "
			+ "no meal that day recorded it), goals {kcal, protein...: target}, and vs_goal {metric: {total, target, diff, pct}} "
			+ "(diff = total - target; positive = over). daily_average covers finished days with meals (today is left out while it "
			+ "is not over). Default: the last 7 days; at most 366 days.",
		inputSchema: z.object({
			start_date: day.optional().describe("YYYY-MM-DD, inclusive; default 6 days before end_date"),
			end_date: day.optional().describe("YYYY-MM-DD, inclusive; default today"),
		}),
	}, async ({ start_date, end_date }) => {
		const s = await getSettings(), r = range(start_date, end_date, s.timezone, 7);
		if ("error" in r) return err(r.error!);
		const sums = NUM_KEYS.map((k) => `ROUND(SUM(${k}), 1) AS ${k}`).join(", ");
		const [totals, goals] = await env.DB.batch<any>([
			env.DB.prepare(`SELECT substr(logged_at, 1, 10) AS d, COUNT(*) AS meals, ${sums} FROM meals WHERE logged_at >= ? AND logged_at < ? GROUP BY d`)
				.bind(r.start, endOf(r.end)),
			env.DB.prepare("SELECT id, metric, target, since FROM goals WHERE since <= ? ORDER BY since, id").bind(r.end),
		]);
		const byDay = new Map<string, any>((totals.results as any[]).map((x) => [x.d, x]));
		const goalRows = goals.results as GoalRow[];
		const today = localToday(s.timezone);
		const days: Record<string, unknown>[] = [];
		const avgSum: Record<string, number> = {}, avgN: Record<string, number> = {};
		for (let d = r.start; d <= r.end; d = addDays(d, 1)) {
			const t = byDay.get(d);
			const tot = Object.fromEntries(NUM_KEYS.map((k) => [k, t?.[k] ?? null]));
			const g = goalsOn(goalRows, d);
			const target: Record<string, number> = {}, vs: Record<string, unknown> = {};
			for (const m of NUTRITION_GOALS) {
				if (!g[m]) continue;
				target[m] = g[m].target;
				const total = (tot[GOAL_COL[m]] as number | null) ?? 0;
				vs[m] = { total: round(total, 1), target: g[m].target, diff: round(total - g[m].target, 1), pct: Math.round((total / g[m].target) * 100) };
			}
			days.push({ date: d, meals: t?.meals ?? 0, totals: tot, goals: target, vs_goal: vs });
			if (t && d < today) for (const k of NUM_KEYS) if (tot[k] != null) { avgSum[k] = (avgSum[k] ?? 0) + (tot[k] as number); avgN[k] = (avgN[k] ?? 0) + 1; }
		}
		const daily_average = Object.fromEntries(NUM_KEYS.map((k) => [k, avgN[k] ? round(avgSum[k] / avgN[k], 1) : null]));
		return json({
			start_date: r.start, end_date: r.end, timezone: s.timezone, days, days_logged: byDay.size,
			daily_average, average_days: Object.fromEntries(NUM_KEYS.map((k) => [k, avgN[k] ?? 0])),
			...(r.start <= today && today <= r.end ? { today_excluded_from_average: true } : {}),
		});
	});

	server.registerTool("set_goal", {
		description: "Set a daily goal from a date on: kcal, protein/carbs/fat/fiber/sugar (grams), sodium (mg), weight (target "
			+ "body weight, in `unit`), steps, or sleep (hours). History is kept: the goal with the latest since on or before a day "
			+ "applies to that day, so past days keep the goal they had. Setting the same goal and since again overwrites it. "
			+ "target null = no goal from since on. Unrealistic targets (e.g. 25000 kcal) are refused.",
		inputSchema: z.object({
			goal: z.enum(GOALS),
			target: z.number().nullable().describe("Daily target in the goal's unit; null removes the goal from since on"),
			unit: z.string().optional().describe("weight: 'kg' or 'lb' (default from settings). Others: optional, must be the goal's unit (kcal, g, mg, steps, h)"),
			since: day.optional().describe("First day it applies (YYYY-MM-DD); default today"),
		}),
	}, async ({ goal, target, unit, since }) => {
		const s = await getSettings(), from = since ?? localToday(s.timezone);
		let stored = target ?? 0;
		let shownUnit = GOAL_UNIT[goal];
		if (goal === "weight") {
			if (unit !== undefined && unit !== "kg" && unit !== "lb") return err(`The weight goal is in kg or lb, not '${unit}'. Nothing changed.`);
			const u = unitOf(unit as "kg" | "lb" | undefined, s);
			shownUnit = u;
			if (target !== null) stored = toKg(target, u);
		} else if (unit !== undefined && unit.trim().toLowerCase() !== GOAL_UNIT[goal]) {
			return err(`The ${goal} goal is in ${GOAL_UNIT[goal]}, not '${unit}'. Give the target in ${GOAL_UNIT[goal]}. Nothing changed.`);
		}
		const [lo, hi] = GOAL_RANGE[goal];
		if (target !== null && !(stored >= lo && stored <= hi)) {
			const show = (v: number) => (goal === "weight" ? fromKg(v, shownUnit as "kg" | "lb") : v);
			return err(`${goal} target ${target} ${shownUnit} is not realistic: give ${show(lo)} to ${show(hi)} ${shownUnit} a day${target === 0 ? " (to remove the goal use target null)" : ""}. Check for a typo. Nothing changed.`);
		}
		// Overwrite the same metric + since in one transaction.
		const [del] = await env.DB.batch([
			env.DB.prepare("DELETE FROM goals WHERE metric = ? AND since = ?").bind(goal, from),
			env.DB.prepare("INSERT INTO goals (metric, target, since) VALUES (?, ?, ?)").bind(goal, stored, from),
		]);
		const status = target === null ? "removed" : del.meta.changes ? "updated" : "set";
		return json({ status, goal, target, unit: shownUnit, since: from });
	});

	server.registerTool("get_goals", {
		description: "Goals in force on a date (default today): per goal its target, unit and since (the day it started). A goal "
			+ "removed with set_goal target null is left out from that day. history=true also lists every change, oldest first.",
		inputSchema: z.object({
			date: day.optional().describe("YYYY-MM-DD; default today"),
			history: z.boolean().optional().describe("true: also return every goal change"),
			unit: weightUnit,
		}),
	}, async ({ date, history, unit }) => {
		const s = await getSettings(), u = unitOf(unit, s), d = date ?? localToday(s.timezone);
		const rows = await allGoals(history ? "9999-12-31" : d);
		const g = goalsOn(rows, d);
		return json({
			date: d,
			goals: Object.fromEntries(Object.entries(g).map(([m, r]) => [m, showGoal(r, u)])),
			...(history ? { history: rows.map((r) => ({ goal: r.metric, ...(r.target > 0 ? showGoal(r, u) : { target: null, since: r.since, removed: true }) })) } : {}),
		});
	});
}
