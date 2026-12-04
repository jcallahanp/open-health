// Body tools: log_body_reading, get_body_readings, get_daily_metrics.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	cleanValue, day, endOf, ENTRY_ID_RULE, entryIdArg, err, forceArg, fromKg, getSettings, json, localTime, logOne, range, unitOf, weightUnit, type Kind,
} from "./util";

const VALUES = ["weight_kg", "body_fat_pct", "systolic", "diastolic", "pulse"] as const;

export const bodyKind: Kind = {
	table: "body_readings",
	time: "measured_at",
	fields: {
		measured_at: { col: "measured_at", type: "time", required: true },
		weight: { col: "weight_kg", type: "number", weight: true, min: 20, max: 400 },
		body_fat_pct: { col: "body_fat_pct", type: "number", min: 2, max: 75 },
		systolic: { col: "systolic", type: "int", min: 60, max: 260 },
		diastolic: { col: "diastolic", type: "int", min: 30, max: 160 },
		pulse: { col: "pulse", type: "int", min: 25, max: 250 },
		source: { col: "source", type: "text" },
	},
	check: (r) => {
		if (VALUES.every((v) => r[v] == null)) return "A body reading needs at least one of weight, body_fat_pct, systolic + diastolic, pulse.";
		if ((r.systolic == null) !== (r.diastolic == null)) return "Blood pressure needs both systolic and diastolic.";
		if (r.systolic != null && r.diastolic >= r.systolic) return `diastolic ${r.diastolic} must be lower than systolic ${r.systolic}. Check for a typo.`;
		return null;
	},
	// weight_kg is what is stored; weight is the same in the asked unit.
	show: ({ id, created_at, ...r }, u) => ({ ...r, weight: fromKg(r.weight_kg, u), weight_unit: u }),
};

export function registerBodyTools(server: McpServer) {
	server.registerTool("log_body_reading", {
		description: "Log one body reading taken by hand or read off a scale or cuff: weight, body fat %, blood pressure "
			+ "(systolic + diastolic, mmHg) and/or pulse (bpm). Give at least one. weight is in `unit` ('kg' or 'lb'; default "
			+ "from settings.units) and is stored in kg. measured_at = local time YYYY-MM-DDTHH:MM in the owner's time zone; "
			+ "default now. Impossible values (e.g. 1800 lb, systolic 30) are refused with nothing written. "
			+ "Replies: 'logged'; 'already_logged' (same entry_id stored already; nothing written); 'possible_duplicate' (the "
			+ "same values within an hour of a reading logged in the last 2 hours; NOT written; call again with force=true if "
			+ "it was really measured again). Fix with update_entry, remove with delete_entry (kind 'body_reading'). " + ENTRY_ID_RULE,
		inputSchema: z.object({
			weight: z.number().optional().describe("Body weight in `unit`"),
			unit: weightUnit,
			body_fat_pct: z.number().optional().describe("Body fat, percent"),
			systolic: z.number().int().optional().describe("Blood pressure, upper number, mmHg"),
			diastolic: z.number().int().optional().describe("Blood pressure, lower number, mmHg"),
			pulse: z.number().int().optional().describe("Heart rate, beats per minute"),
			measured_at: z.string().optional().describe("Local YYYY-MM-DDTHH:MM (24-hour, owner's time zone); default now"),
			source: z.string().optional().describe("Where it came from, e.g. 'manual', 'scale', 'cuff'; default 'manual'"),
			entry_id: entryIdArg,
			force: forceArg,
		}),
	}, async (a) => {
		const s = await getSettings(), u = unitOf(a.unit, s);
		const cols: Record<string, unknown> = {};
		for (const f of ["measured_at", "weight", "body_fat_pct", "systolic", "diastolic", "pulse", "source"] as const) {
			if (a[f] === undefined) continue;
			const c = cleanValue(f, bodyKind.fields[f], a[f], u, s.timezone);
			if ("error" in c) return err(`${c.error} Nothing written.`);
			cols[bodyKind.fields[f].col] = c.ok;
		}
		cols.measured_at ??= localTime(s.timezone);
		cols.source ??= "manual";
		const bad = bodyKind.check!(cols);
		if (bad) return err(`${bad} Nothing written.`);
		return logOne({
			kind: "body_reading", k: bodyKind, cols, entryId: a.entry_id, force: a.force, timeGiven: a.measured_at !== undefined, unit: u,
			tool: "log_body_reading", same: (r) => VALUES.every((v) => (r[v] ?? null) === (cols[v] ?? null)),
		});
	});

	server.registerTool("get_body_readings", {
		description: "Every body reading (weigh-ins, body fat, blood pressure, pulse) between two local dates, oldest first, each "
			+ "with its local time measured_at, entry_id and source (manual or a wearable). Several per day are possible. "
			+ "weight is in `unit` (default from settings); weight_kg is the stored value. Default: the last 30 days.",
		inputSchema: z.object({
			start_date: day.optional().describe("YYYY-MM-DD, inclusive; default 29 days before end_date"),
			end_date: day.optional().describe("YYYY-MM-DD, inclusive; default today"),
			unit: weightUnit,
		}),
	}, async ({ start_date, end_date, unit }) => {
		const s = await getSettings(), u = unitOf(unit, s), r = range(start_date, end_date, s.timezone, 30, 3660);
		if ("error" in r) return err(r.error!);
		const { results } = await env.DB.prepare("SELECT * FROM body_readings WHERE measured_at >= ? AND measured_at < ? ORDER BY measured_at, id LIMIT 5001")
			.bind(r.start, endOf(r.end)).all<Record<string, any>>();
		return json({
			start_date: r.start, end_date: r.end, timezone: s.timezone, unit: u, count: Math.min(results.length, 5000),
			readings: results.slice(0, 5000).map((x) => bodyKind.show(x, u)),
			...(results.length > 5000 ? { truncated: true, message: "Only the first 5,000 readings are shown. Ask for a shorter range for the rest." } : {}),
		});
	});

	server.registerTool("get_daily_metrics", {
		description: "One row per day between two local dates, oldest first, for days with any data: steps, active_kcal, "
			+ "resting_hr, hrv_ms, sleep_h (deep_h, rem_h, light_h, awake_h), bed_time, wake_time, weight, body_fat_pct, vo2max, "
			+ "source (wearables fill these; null = no data). When the day has no daily weight, weight is the day's latest "
			+ "weigh-in from the body readings (weight_from: 'body_reading'). weight is in `unit` (default from settings). "
			+ "For every single reading with its time use get_body_readings. Default: the last 30 days.",
		inputSchema: z.object({
			start_date: day.optional().describe("YYYY-MM-DD, inclusive; default 29 days before end_date"),
			end_date: day.optional().describe("YYYY-MM-DD, inclusive; default today"),
			unit: weightUnit,
		}),
	}, async ({ start_date, end_date, unit }) => {
		const s = await getSettings(), u = unitOf(unit, s), r = range(start_date, end_date, s.timezone, 30, 3660);
		if ("error" in r) return err(r.error!);
		const [daily, weighs] = await env.DB.batch<Record<string, any>>([
			env.DB.prepare("SELECT * FROM daily_metrics WHERE date >= ? AND date <= ? ORDER BY date").bind(r.start, r.end),
			env.DB.prepare("SELECT substr(measured_at, 1, 10) AS d, weight_kg FROM body_readings WHERE weight_kg IS NOT NULL AND measured_at >= ? AND measured_at < ? ORDER BY measured_at, id")
				.bind(r.start, endOf(r.end)),
		]);
		const latest = new Map<string, number>();
		for (const w of weighs.results) latest.set(w.d, w.weight_kg); // ordered by time: the last one wins
		const days = new Map<string, Record<string, any>>();
		for (const row of daily.results) days.set(row.date, { ...row, weight_from: row.weight_kg != null ? "daily" : null });
		for (const [d, kg] of latest) {
			const row = days.get(d) ?? { date: d };
			if (row.weight_kg == null) Object.assign(row, { weight_kg: kg, weight_from: "body_reading" });
			days.set(d, row);
		}
		const rows = [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1))
			.map(({ updated_at, ...row }) => ({ ...row, weight: fromKg(row.weight_kg ?? null, u), weight_unit: u }));
		return json({ start_date: r.start, end_date: r.end, unit: u, count: rows.length, days: rows });
	});
}
