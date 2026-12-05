// Medication tools: get_med_protocol, update_med_protocol, log_medication, get_med_log.
// med_protocol keeps several rows per medication over time: the row with start <= day <= end (no end = open)
// applies; the latest start wins. A dose or schedule change starts a new row, so past days keep the old dose.
// Columns: schedule = times per day (empty = 1); days = empty (daily), 'Mon,Wed,Fri' or 'every N days' (counted from
// the start of the unbroken run of rows, see anchorOf); stopped = 1 on a row ended by a stop (migration 0004).
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	addDays, cleanValue, day, endOf, ENTRY_ID_RULE, entryIdArg, err, forceArg, getSettings, json, localTime, localToday, logOne, range, unitOf, type Kind,
} from "./util";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
type Row = Record<string, any>;
const norm = (x: unknown) => String(x ?? "").trim().replace(/\s+/g, " ");
export const lc = (x: unknown) => norm(x).toLowerCase();

export const medKind: Kind = {
	table: "med_log",
	time: "taken_at",
	fields: {
		taken_at: { col: "taken_at", type: "time", required: true },
		name: { col: "name", type: "text", required: true },
		dose: { col: "dose", type: "number", min: 0, max: 1000000 },
		unit: { col: "unit", type: "text" },
		notes: { col: "notes", type: "text" },
	},
	show: ({ id, created_at, ...r }) => r,
};

// --- Schedules ---

const weekday = (d: string) => WEEKDAYS[(new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7];
const daysApart = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
function parseDays(v: unknown): { weekdays: string[] | null; every: number | null } {
	const s = norm(v);
	if (!s) return { weekdays: null, every: null };
	const m = /^every (\d+) days$/.exec(s);
	return m ? { weekdays: null, every: Number(m[1]) } : { weekdays: s.split(","), every: null };
}
// The days column from the call's days / every_n_days; undefined when neither is given.
function daysCol(days?: string[], every?: number): string | null | undefined {
	if (every !== undefined && every > 1) return `every ${every} days`;
	if (days !== undefined) {
		const set = WEEKDAYS.filter((w) => days.includes(w));
		return set.length && set.length < 7 ? set.join(",") : null;
	}
	return every === 1 ? null : undefined;
}
const timesOf = (r: Row) => (Number(r.schedule) >= 1 ? Number(r.schedule) : 1);
// Intakes due on day d under row r (0 = not due: paused, another weekday, or not an every-N day).
// anchor = the first day of the every-N cycle (anchorOf).
export function dueOn(r: Row, d: string, anchor: string = r.start) {
	if (r.dose === 0) return 0;
	const { weekdays, every } = parseDays(r.days);
	if (weekdays && !weekdays.includes(weekday(d))) return 0;
	if (every && daysApart(anchor, d) % every !== 0) return 0;
	return timesOf(r);
}
// A row that was never in effect: a planned row cancelled by a stop keeps end = start - 1.
const empty = (r: Row) => r.end != null && r.end < r.start;
// The every-N cycle anchor of row r: the start of the earliest row in its unbroken run (each row ends the day before the
// next, same days column, no stop between), so a dose change or pause keeps the cycle; a stop or a gap starts a new one.
export function anchorOf(rows: Row[], r: Row) {
	let a = r;
	for (;;) {
		const prev = rows.find((x) => x !== a && !x.stopped && x.end === addDays(a.start, -1) && (x.days ?? null) === (a.days ?? null));
		if (!prev) return a.start;
		a = prev;
	}
}
const applies = (r: Row, d: string) => r.start <= d && (r.end == null || r.end >= d);
// The row in effect on d: the latest start among the rows that apply.
export const inEffect = (rows: Row[], d: string) =>
	rows.filter((r) => applies(r, d)).sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : b.id - a.id))[0];

function showRow(r: Row, anchor: string = r.start) {
	const { weekdays, every } = parseDays(r.days), times = timesOf(r);
	const when = every ? `every ${every} days (from ${anchor})` : weekdays ? weekdays.join(", ") : "daily";
	return {
		id: r.id, name: r.name, dose: r.dose, unit: r.unit, times_per_day: times, days: weekdays, every_n_days: every,
		schedule: `${times > 1 ? `${times} x ` : ""}${when}`, start: r.start, end: r.end, notes: r.notes, ...(r.dose === 0 ? { paused: true } : {}), ...(r.stopped ? { stopped: true } : {}),
	};
}

const protocolRows = (name?: string) => (name
	? env.DB.prepare("SELECT * FROM med_protocol WHERE lower(name) = ? ORDER BY start, id").bind(lc(name))
	: env.DB.prepare("SELECT * FROM med_protocol ORDER BY lower(name), start, id")).all<Row>().then((r) => r.results);
export const byName = (rows: Row[]) => {
	const m = new Map<string, Row[]>();
	for (const r of rows) m.set(lc(r.name), [...(m.get(lc(r.name)) ?? []), r]);
	return m;
};

export function registerMedTools(server: McpServer) {
	server.registerTool("get_med_protocol", {
		description: "The medication protocol on a date (default today): per medication the row in effect: name, dose (amount per "
			+ "intake), unit, times_per_day, days (weekdays; null = daily) or every_n_days (counted from the first day of the "
			+ "unbroken run: a dose change keeps the cycle, a stop and restart starts a new one), "
			+ "schedule (the same as text), start, end (null = open), notes; paused: true when dose is 0. due_on_date = intakes "
			+ "due that day. upcoming lists rows that start after the date (a new medication or a planned dose change); stopped "
			+ "lists medications with no row in effect and none planned. history=true returns every row (all dose changes).",
		inputSchema: z.object({
			date: day.optional().describe("YYYY-MM-DD; default today"),
			name: z.string().optional().describe("Only this medication (case-insensitive)"),
			history: z.boolean().optional().describe("true: every protocol row over time, oldest first"),
		}),
	}, async ({ date, name, history }) => {
		const d = date ?? localToday((await getSettings()).timezone);
		const rows = await protocolRows(name);
		if (name && !rows.length) return err(`'${name}' is not in the protocol.`, { status: "not_found" });
		if (history) return json({ date: d, rows: rows.map((r) => ({ ...showRow(r, anchorOf(rows, r)), in_effect_on_date: applies(r, d) })) });
		const medications: unknown[] = [], upcoming: unknown[] = [], stopped: unknown[] = [];
		for (const mine of byName(rows).values()) {
			const cur = inEffect(mine, d), later = mine.filter((r) => r.start > d && !empty(r));
			if (cur) { const an = anchorOf(mine, cur); medications.push({ ...showRow(cur, an), due_on_date: dueOn(cur, d, an) }); }
			upcoming.push(...later.map((r) => ({ ...showRow(r, anchorOf(mine, r)), upcoming: true })));
			if (!cur && !later.length) stopped.push({ name: mine[mine.length - 1].name, last_day: mine.filter((r) => !empty(r)).map((r) => r.end).sort().pop() ?? null });
		}
		return json({ date: d, medications, upcoming, ...(stopped.length ? { stopped } : {}) });
	});

	server.registerTool("update_med_protocol", {
		description: "Add or change one medication in the protocol, matched by name (case-insensitive). dose = amount per intake "
			+ "(0 = paused: never due, not stopped); unit e.g. mg, mcg, IU, mL, tab; times_per_day = intakes on a scheduled day "
			+ "('250 mg twice daily' = dose 250, times_per_day 2); days = weekdays (['Mon','Thu']; [] or all 7 = daily) OR "
			+ "every_n_days (2 = every other day, counted from start; 1 = daily), not both. start = first day of this "
			+ "dose/schedule (default today). A change of dose, unit, times_per_day, days or every_n_days starts a NEW row from "
			+ "start and ends the row in effect the day before, so past days keep the old dose; fields not given carry over (a "
			+ "fixed course keeps its end). Notes or end alone edit the row in effect. Sending the same change again changes "
			+ "nothing (status unchanged). stop=true ends every open row (last day = end, default yesterday; today when it "
			+ "started today) and cancels rows planned after today; an end before a row that already started is refused. A "
			+ "stopped medication stays listed as stopped. After a stop (start after its last day), a call with dose (or anything) restarts it from start "
			+ "(status restarted), carrying the last dose and schedule unless given; a restart of a plan stopped before it began "
			+ "replaces it with a row from start. A restart is open-ended unless end is given. A call dated on or before a stop's "
			+ "last day (inside the stopped row): with only name/start, or with end, reopens it (restarted); with dose, unit, "
			+ "times_per_day, days, every_n_days or notes it keeps the stop (a taper: the new row ends on the stop's last day; "
			+ "status changed; the same values again = unchanged); stop=true with a later end moves a planned stop "
			+ "(status 'stop moved'). To CANCEL a planned stop: send name only (no dose; start defaults to today, or a day of the "
			+ "stopped row when that row starts later); resending the dose does not cancel it (status unchanged, the stop stays). To RESTART after a stop: send name with start = the "
			+ "first day back (default today; add dose etc. only if it changes). A new medication needs dose.",
		inputSchema: z.object({
			name: z.string().min(1).describe("Medication or supplement name, e.g. 'Vitamin D'"),
			dose: z.number().optional().describe("Amount per intake in unit; 0 = paused"),
			unit: z.string().optional().describe("e.g. mg, mcg, IU, g, mL, tab"),
			times_per_day: z.number().int().optional().describe("Intakes on a scheduled day (default 1)"),
			days: z.array(z.enum(WEEKDAYS)).optional().describe("Weekdays it is taken, e.g. ['Mon','Wed','Fri']; [] = daily"),
			every_n_days: z.number().int().optional().describe("Every N days from start (2 = every other day); 1 = daily"),
			start: day.optional().describe("First day of this dose/schedule, YYYY-MM-DD; default today"),
			end: day.nullable().optional().describe("Last day (a fixed course); null clears it"),
			notes: z.string().optional().describe("e.g. 'with breakfast'"),
			stop: z.boolean().optional().describe("true: stop the medication (last day = end, default yesterday)"),
		}),
	}, async (a) => {
		const nm = norm(a.name), today = localToday((await getSettings()).timezone);
		if (!nm) return err("name is empty. Nothing changed.");
		if (a.dose !== undefined && !(a.dose >= 0 && a.dose <= 1000000)) return err(`dose ${a.dose} is not possible: give 0 (paused) or more. Nothing changed.`);
		if (a.times_per_day !== undefined && !(a.times_per_day >= 1 && a.times_per_day <= 12)) return err("times_per_day must be 1 to 12. Nothing changed.");
		if (a.every_n_days !== undefined && !(a.every_n_days >= 1 && a.every_n_days <= 90)) return err("every_n_days must be 1 to 90. Nothing changed.");
		if (a.days?.length && a.every_n_days !== undefined && a.every_n_days > 1) return err("Give days or every_n_days, not both. Nothing changed.");
		const rows = await protocolRows(nm);
		const name = rows.length ? rows[rows.length - 1].name : nm;
		// What a reply under a stop tells the agent to do next.
		const stopHint = (r: Row) => r.end >= today
			? `The stop on ${r.end} is still planned (the dose alone never cancels it). To cancel the stop, call again with name only (no dose)${r.start > today ? ` and start ${r.start}` : ""}. To move it, stop=true with a new end.`
			: `${name} stopped on ${r.end}. To restart it, call again with name and start = the first day back (dose only if it changes).`;
		const upd = (r: Row, set: Row) => env.DB.prepare(`UPDATE med_protocol SET ${Object.keys(set).map((c) => `"${c}" = ?`).join(", ")} WHERE id = ?`).bind(...Object.values(set), r.id);

		if (a.stop) {
			if ([a.dose, a.unit, a.times_per_day, a.days, a.every_n_days, a.start].some((v) => v !== undefined)) {
				return err("stop takes only name, end (the last day) and notes. Nothing changed.");
			}
			if (!rows.length) return err(`'${nm}' is not in the protocol. Nothing changed.`, { status: "not_found" });
			const real = rows.filter((r) => !empty(r));
			// Default last day: yesterday, or today when a row started today (stopping on the day it started).
			const last = a.end ?? (real.some((r) => r.start === today) ? today : addDays(today, -1));
			// Rows that already started (on or before today) are history: a stop never deletes them.
			const started = real.filter((r) => r.start > last && r.start <= today);
			if (started.length) {
				return err(`${name} has a protocol row in effect from ${started[0].start}; a stop cannot end before it. Give end ${started[0].start} or later. Nothing changed.`);
			}
			const open = real.filter((r) => r.start <= last && (r.end == null || r.end > last)), later = real.filter((r) => r.start > last);
			// A later end over a planned stop (its last day still ahead) moves that stop.
			const lastRow = real[real.length - 1];
			if (!open.length && !later.length && a.end && lastRow?.stopped && lastRow.end >= today && lastRow.end < last) {
				await env.DB.batch([upd(lastRow, { end: last, ...(a.notes !== undefined ? { notes: a.notes.trim() || null } : {}) })]);
				return json({ status: "stop moved", name, last_day: last, previous_last_day: lastRow.end });
			}
			if (!open.length && !later.length) {
				return json({ status: "already_stopped", name, last_day: real.map((r) => r.end).sort().pop() ?? null, message: `${name} is already stopped; nothing changed.` });
			}
			// Only planned rows: keep the first as a never-in-effect row, so the medication stays listed as stopped.
			const keep = real.some((r) => r.start <= last) ? null : later[0];
			const notes = a.notes !== undefined ? { notes: a.notes.trim() || null } : {};
			await env.DB.batch([
				...open.map((r) => upd(r, { end: last, stopped: 1, ...notes })),
				...later.filter((r) => r !== keep).map((r) => env.DB.prepare("DELETE FROM med_protocol WHERE id = ?").bind(r.id)),
				...(keep ? [upd(keep, { end: addDays(keep.start, -1), stopped: 1, ...notes })] : []),
			]);
			return json({ status: "stopped", name, last_day: keep ? null : last, ended_rows: open.map((r) => ({ start: r.start, end: last })), cancelled_planned_rows: later.map((r) => showRow(r)) });
		}

		const s0 = a.start ?? today;
		if (a.end && a.end < s0) return err(`end ${a.end} is before start ${s0}. Nothing changed.`);
		const given: Row = {};
		if (a.dose !== undefined) given.dose = a.dose;
		if (a.unit !== undefined) given.unit = a.unit.trim() || null;
		if (a.times_per_day !== undefined) given.schedule = a.times_per_day > 1 ? String(a.times_per_day) : null;
		const dc = daysCol(a.days, a.every_n_days);
		if (dc !== undefined) given.days = dc;
		if (a.notes !== undefined) given.notes = a.notes.trim() || null;
		const DOSING = ["dose", "unit", "schedule", "days"];
		const canon = (c: string, v: unknown) => (c === "unit" ? lc(v) : c === "schedule" ? String(Number(v) > 1 ? Number(v) : 1) : v ?? null);
		const diff = (r: Row, set: Row) => Object.keys(set).filter((c) => canon(c, r[c]) !== canon(c, set[c])).map((c) => ({ field: c === "schedule" ? "times_per_day" : c, from: r[c] ?? null, to: set[c] ?? null }));

		// Rows a stop cancelled before they began (end = start - 1) only keep a stopped plan listed. Any other write ignores
		// them and deletes them, so a restart is a new open-ended row from its start (unless end is given).
		const cancelled = rows.filter(empty), real = rows.filter((r) => !empty(r));
		const pre: D1PreparedStatement[] = cancelled.map((r) => env.DB.prepare("DELETE FROM med_protocol WHERE id = ?").bind(r.id));

		// Edit a row in place (same start sent again, or only notes/end): writes only what differs. A row before it that
		// still runs into it (an interrupted change) ends the day before.
		const edit = async (r: Row) => {
			const set: Row = { ...given, ...(a.end !== undefined ? { end: a.end } : {}) };
			const changes = diff(r, set);
			const before = real.filter((x) => x !== r && x.start < r.start && (x.end == null || x.end >= r.start)).pop();
			const stmts = [...pre];
			if (changes.length) stmts.push(upd(r, Object.fromEntries(Object.entries(set).filter(([c]) => canon(c, r[c]) !== canon(c, set[c])))));
			if (before) stmts.push(upd(before, { end: addDays(r.start, -1) }));
			if (!stmts.length) return json({ status: "unchanged", name, row: showRow(r), ...(r.stopped ? { message: stopHint(r) } : {}) });
			await env.DB.batch(stmts);
			const now = await env.DB.prepare("SELECT * FROM med_protocol WHERE id = ?").bind(r.id).first<Row>();
			return json({ status: reopened ? "restarted" : "updated", name, changes, ...(before ? { previous: { start: before.start, end: addDays(r.start, -1) } } : {}), row: showRow(now!) });
		};
		// A call dated inside a stopped row (its start <= start <= its last day, the last day included). One rule table,
		// decided by what the call gives, never by whether the values differ:
		//   call gives                               | result
		//   end (with or without anything else)      | restart: reopen the row, the stop replaced by end   -> restarted
		//   dose/unit/times/days/notes, no end       | change under the stop (taper): the stop stays.
		//                                            |   same values as the row in effect -> unchanged (a repeat)
		//                                            |   new values -> new row from start to the stop's last day,
		//                                            |   stopped (just that day when start = last day)  -> changed
		//   nothing but name/start                   | restart: reopen the row, open-ended or to the next row -> restarted
		// A call dated after every stop is not covered here: a restart = a new row carrying the last dose.
		const stoppedRow = real.find((r) => r.stopped && r.start <= s0 && r.end >= s0);
		const keepStop = !!stoppedRow && a.end === undefined && Object.keys(given).length > 0;
		const reopened = stoppedRow && !keepStop ? stoppedRow : undefined;
		if (reopened) {
			const next = real.find((r) => r.start > reopened.start);
			reopened.end = a.end !== undefined ? a.end : next ? addDays(next.start, -1) : null;
			reopened.stopped = 0;
			pre.push(upd(reopened, { end: reopened.end, stopped: 0 }));
		}
		const same = real.find((r) => r.start === s0);
		if (same) return edit(same);
		const cur = inEffect(real, s0);
		if (cur && !DOSING.some((c) => c in given && canon(c, cur[c]) !== canon(c, given[c]))) return edit(cur);

		// A new row from s0: a dose/schedule change (cur ends the day before), a restart after a stop (carries the last
		// dose and schedule, also from a cancelled plan), or a new medication.
		const before = real.filter((r) => r.start < s0).pop();
		const carry = cur ?? before ?? real[0] ?? cancelled[0];
		if (!carry && a.dose === undefined) return err(`'${nm}' is new: give dose (and unit, schedule). Nothing changed.`);
		const next = real.find((r) => r.start > s0);
		const pick = (c: string) => (c in given ? given[c] : carry?.[c] ?? null);
		const end = a.end !== undefined ? a.end : cur ? cur.end : next ? addDays(next.start, -1) : null;
		// Under a planned stop the new row takes the stop over (ends on its last day, stopped); the row before it ends
		// the day before as a plain change.
		const stopped = keepStop && cur === stoppedRow ? 1 : 0;
		const vals = { name, dose: pick("dose"), unit: pick("unit"), schedule: pick("schedule"), days: pick("days"), start: s0, end, notes: pick("notes"), stopped };
		const ins = env.DB.prepare(`INSERT INTO med_protocol (name, dose, unit, schedule, days, start, "end", notes, stopped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
			.bind(...Object.values(vals));
		const res = await env.DB.batch<Row>([...pre, ins, ...(cur ? [upd(cur, { end: addDays(s0, -1), ...(stopped ? { stopped: 0 } : {}) })] : [])]);
		const row = res[pre.length].results[0];
		// restarted = after a stop (a row before s0, or a cancelled plan); a row added before the first one is created.
		const restarted = reopened || (!cur && (before || (!real.length && cancelled.length)));
		return json({
			status: restarted ? "restarted" : cur ? "changed" : "created", name, row: showRow(row), ...(row.stopped ? { message: stopHint(row) } : {}),
			...(cur ? { previous: showRow({ ...cur, end: addDays(s0, -1), ...(stopped ? { stopped: 0 } : {}) }), changes: diff(cur, given).filter((c) => c.field !== "notes") } : {}),
			...(!cur && carry ? { carried_from: { start: carry.start, end: carry.end } } : {}),
			...(s0 > today ? { upcoming: true } : {}),
		});
	});

	server.registerTool("log_medication", {
		description: "Log a dose taken: name, dose (amount taken), unit, taken_at (local YYYY-MM-DDTHH:MM, default now, not in "
			+ "the future), notes. Without dose, the dose and unit of the protocol row in effect that day are used "
			+ "(on a paused day: the last dose before the pause, with a warning that it is paused); a dose "
			+ "without unit takes the protocol's unit. Replies: 'logged'; 'already_logged' (same entry_id stored already; nothing "
			+ "written); 'possible_duplicate' (the same medication, dose and unit, taken within 2 hours of a dose logged in the "
			+ "last 2 hours, without entry_id: NOT written; if it was a re-send it is already logged; if it was really taken "
			+ "again call again with force=true). Fix with update_entry, remove with delete_entry (kind 'med_log'). " + ENTRY_ID_RULE,
		inputSchema: z.object({
			name: z.string().min(1).describe("Medication name as in the protocol (case-insensitive)"),
			dose: z.number().optional().describe("Amount taken; default the protocol dose"),
			unit: z.string().optional().describe("Default the protocol unit"),
			taken_at: z.string().optional().describe("Local YYYY-MM-DDTHH:MM (24-hour, owner's time zone); default now"),
			notes: z.string().optional(),
			entry_id: entryIdArg,
			force: forceArg,
		}),
	}, async (a) => {
		const s = await getSettings(), u = unitOf(undefined, s);
		const cols: Row = {};
		for (const f of ["taken_at", "name", "dose", "unit", "notes"] as const) {
			if (a[f] === undefined) continue;
			const c = cleanValue(f, medKind.fields[f], f === "name" ? norm(a[f]) : a[f], u, s.timezone);
			if ("error" in c) return err(`${c.error} Nothing written.`);
			cols[f] = c.ok;
		}
		cols.taken_at ??= localTime(s.timezone);
		const rows = await protocolRows(cols.name), cur = inEffect(rows, String(cols.taken_at).slice(0, 10));
		const warnings: string[] = [];
		if (rows.length) cols.name = rows[rows.length - 1].name;
		else warnings.push(`'${cols.name}' is not in the protocol (get_med_protocol lists it); the dose is logged anyway. Add it with update_med_protocol to track adherence.`);
		// On a paused day (dose 0) the defaults come from the last row before it with a dose.
		const ref = cur?.dose === 0 ? rows.filter((r) => r.start < cur.start && r.dose > 0).pop() : cur;
		if (cur?.dose === 0) warnings.push(`${cols.name} is paused (dose 0) on ${String(cols.taken_at).slice(0, 10)}; the dose is logged anyway. Resume it with update_med_protocol.`);
		if (cols.dose === undefined && ref) { cols.dose = ref.dose; cols.unit ??= ref.unit; }
		else if (cols.dose !== undefined && cols.unit === undefined && ref) cols.unit = ref.unit;
		const out = await logOne({
			kind: "med_log", k: medKind, cols, entryId: a.entry_id, force: a.force, timeGiven: a.taken_at !== undefined, unit: u, tool: "log_medication", windowMin: 120,
			same: (r) => lc(r.name) === lc(cols.name) && (r.dose ?? null) === (cols.dose ?? null) && lc(r.unit) === lc(cols.unit),
		});
		if (!warnings.length) return out;
		const body = JSON.parse(out.content[0].text);
		return json({ ...body, warnings: [...(body.warnings ?? []), ...warnings] });
	});

	server.registerTool("get_med_log", {
		description: "Doses taken between two local dates (oldest first, each with entry_id), plus adherence per day against the "
			+ "protocol row in effect that day: due (intakes scheduled: times_per_day on a scheduled day; 0 on other weekdays, "
			+ "off days of every_n_days and paused days), taken (doses logged that day), missed (due - taken, past days only; "
			+ "today shows left instead). summary per medication: due, taken (up to due), missed, left (today and later, not yet "
			+ "taken), adherence_pct = taken / (taken + missed): doses still left today do not count against it. "
			+ "Default: the last 7 days. name = only this medication.",
		inputSchema: z.object({
			start_date: day.optional().describe("YYYY-MM-DD, inclusive; default 6 days before end_date"),
			end_date: day.optional().describe("YYYY-MM-DD, inclusive; default today"),
			name: z.string().optional().describe("Only this medication (case-insensitive)"),
		}),
	}, async ({ start_date, end_date, name }) => {
		const s = await getSettings(), today = localToday(s.timezone), r = range(start_date, end_date, s.timezone, 7, 366);
		if ("error" in r) return err(r.error!);
		const { results: logs } = await env.DB.prepare(`SELECT * FROM med_log WHERE taken_at >= ? AND taken_at < ? ${name ? "AND lower(name) = ?" : ""} ORDER BY taken_at, id LIMIT 5001`)
			.bind(r.start, endOf(r.end), ...(name ? [lc(name)] : [])).all<Row>();
		const protocol = byName(await protocolRows(name));
		const names = new Map<string, string>();
		for (const [k, v] of protocol) names.set(k, v[v.length - 1].name);
		for (const l of logs) if (!names.has(lc(l.name))) names.set(lc(l.name), l.name);
		const sum = new Map<string, { name: string; due: number; taken: number; missed: number; left: number }>();
		const days: unknown[] = [];
		for (let d = r.start; d <= r.end; d = addDays(d, 1)) {
			const meds: unknown[] = [];
			for (const [k, nm] of names) {
				const mine = protocol.get(k) ?? [], row = inEffect(mine, d), due = row ? dueOn(row, d, anchorOf(mine, row)) : 0;
				const taken = logs.filter((l) => lc(l.name) === k && l.taken_at.slice(0, 10) === d).length;
				if (!due && !taken) continue;
				const past = d < today, missed = past ? Math.max(0, due - taken) : 0;
				meds.push({
					name: nm, due, taken, ...(past ? { missed } : { left: Math.max(0, due - taken) }),
					status: !due ? "not_scheduled" : taken >= due ? "taken" : past ? (taken ? "partly_missed" : "missed") : "open",
					...(row ? { dose: row.dose, unit: row.unit } : {}),
				});
				const t = sum.get(k) ?? { name: nm, due: 0, taken: 0, missed: 0, left: 0 };
				t.due += due; t.taken += Math.min(taken, due); t.missed += missed; if (!past) t.left += Math.max(0, due - taken);
				sum.set(k, t);
			}
			days.push({ date: d, meds });
		}
		return json({
			start_date: r.start, end_date: r.end, today,
			summary: [...sum.values()].map((t) => ({ ...t, adherence_pct: t.taken + t.missed ? Math.round((100 * t.taken) / (t.taken + t.missed)) : null })),
			days, count: Math.min(logs.length, 5000), doses: logs.slice(0, 5000).map((l) => medKind.show(l, "kg")),
			...(logs.length > 5000 ? { truncated: true } : {}),
		});
	});
}
