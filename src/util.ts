// Shared helpers for the MCP tools: replies, settings, local time, units.
import { env } from "cloudflare:workers";
import { z } from "zod";

export const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
// A refused call: an MCP tool error (isError) whose text is JSON with status "error" and the reason.
export const err = (message: string, extra: Record<string, unknown> = {}) => ({
	...json({ status: "error", written: false, message, ...extra }),
	isError: true,
});

const DEFAULTS = { timezone: "UTC", units: "metric" } as const;
export type Settings = { timezone: string; units: string };

export function validTimezone(tz: string) {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

// The owner's settings with defaults filled in. The ingest token hash never leaves the server.
export async function getSettings(): Promise<Settings> {
	const { results } = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('timezone', 'units')").all<{ key: string; value: string }>();
	const s: Settings = { ...DEFAULTS };
	for (const r of results) if (r.key === "timezone" || r.key === "units") s[r.key] = r.value;
	return s;
}

// --- Local time: 'YYYY-MM-DDTHH:MM' in the owner's time zone ---

export function localTime(tz: string, ms = Date.now()) {
	const p = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
			.formatToParts(new Date(ms)).map((x) => [x.type, x.value]),
	);
	return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export const localToday = (tz: string) => localTime(tz).slice(0, 10);
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export const realDate = (d: string) => {
	const t = Date.parse(`${d}T00:00:00Z`);
	return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
};
// A given local time as 'YYYY-MM-DDTHH:MM' (accepts a space for T and drops seconds), or an error text.
export function parseLocal(s: string, field: string): { ok: string } | { error: string } {
	const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(:\d{2}(\.\d+)?)?$/.exec(s.trim());
	if (!m || !realDate(m[1]) || Number(m[2]) > 23 || Number(m[3]) > 59) {
		return { error: `${field} '${s}' is not a local time. Use YYYY-MM-DDTHH:MM (24-hour, the owner's time zone, no offset), e.g. 2025-03-01T12:30.` };
	}
	return { ok: `${m[1]}T${m[2]}:${m[3]}` };
}
// A time for a new or corrected entry: valid and at most 1 hour ahead of now (local).
export function entryTime(s: string | undefined, field: string, tz: string): { ok: string } | { error: string } {
	if (s === undefined) return { ok: localTime(tz) };
	const t = parseLocal(s, field);
	if ("error" in t) return t;
	const limit = localTime(tz, Date.now() + 3600000);
	if (t.ok > limit) return { error: `${field} ${t.ok} is in the future (now is ${localTime(tz)} in ${tz}). Log things when they happened.` };
	return t;
}

// Upper bound (exclusive) for local times on or before date d: 'YYYY-MM-DDT..' sorts below 'YYYY-MM-DDU'.
export const endOf = (d: string) => `${d}U`;

// A calendar date YYYY-MM-DD; impossible dates (2026-02-30, 2026-13-01) are refused by the schema.
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
	.refine(realDate, "Not a real calendar date (e.g. 2026-02-30 does not exist). Use YYYY-MM-DD.").describe("YYYY-MM-DD");
// A date for a new or corrected entry: a real date, not after today (local).
export function entryDate(d: string | undefined, field: string, tz: string): { ok: string } | { error: string } {
	const today = localToday(tz);
	if (d === undefined) return { ok: today };
	if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !realDate(d)) return { error: `${field} '${d}' is not a real date. Use YYYY-MM-DD.` };
	if (d > today) return { error: `${field} ${d} is in the future (today is ${today} in ${tz}). Log things when they happened.` };
	return { ok: d };
}
// Date range (inclusive) with defaults; an error text when it is not usable.
export function range(start: string | undefined, end: string | undefined, tz: string, defaultDays: number, maxDays = 366) {
	const e = end ?? localToday(tz), s = start ?? addDays(e, -(defaultDays - 1));
	if (!realDate(s) || !realDate(e)) return { error: `Not a real date: ${!realDate(s) ? s : e}. Use YYYY-MM-DD.` };
	if (s > e) return { error: `start_date ${s} is after end_date ${e}.` };
	if (Date.parse(e) - Date.parse(s) > (maxDays - 1) * 86400000) return { error: `The range ${s}..${e} is longer than ${maxDays} days. Ask for a shorter range.` };
	return { start: s, end: e };
}

// --- Units: stored metric (kg); 'lb' accepted and shown when asked or when settings.units is imperial ---

export const KG_PER_LB = 0.45359237;
export const weightUnit = z.enum(["kg", "lb"]).optional()
	.describe("Unit of the weight values: 'kg' or 'lb'. Default: from settings.units (metric = kg, imperial = lb)");
export const unitOf = (u: "kg" | "lb" | undefined, s: Settings) => u ?? (s.units === "imperial" ? "lb" : "kg");
export const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
export const toKg = (v: number, u: "kg" | "lb") => round(u === "lb" ? v * KG_PER_LB : v, 2);
export const fromKg = (kg: number | null, u: "kg" | "lb") => (kg == null ? null : round(u === "lb" ? kg / KG_PER_LB : kg, 1));

// UTC timestamp 'YYYY-MM-DDTHH:MM:SSZ' (the created_at format) for now minus ms.
export const utcAgo = (ms: number) => new Date(Date.now() - ms).toISOString().slice(0, 19) + "Z";
export const DUP_MS = 2 * 3600 * 1000;

// The entry_id contract, stated in every log_* description: omit it on a first send, so the duplicate guard can catch a
// re-send; reuse the entry_id a reply returned only to retry that same call.
export const ENTRY_ID_RULE = "entry_id: leave it out on a first send (the server makes one and returns it, and a re-send "
	+ "of the same entry without entry_id is caught as a duplicate, nothing written); pass the returned entry_id again only "
	+ "to retry that same call. Never make up a fresh entry_id per call.";
export const entryIdArg = z.string().min(1).max(200).optional()
	.describe("Leave out on a first send; the reply returns one. Pass it again only to retry the same call: the repeat returns the stored entry and writes nothing.");
export const forceArg = z.boolean().optional()
	.describe("true: write even though the same entry was logged in the last 2 hours (only after a possible_duplicate reply, when it really happened again)");

// Minutes between two local times 'YYYY-MM-DDTHH:MM' (absolute).
export const minutesApart = (a: string, b: string) => Math.abs(Date.parse(`${a}:00Z`) - Date.parse(`${b}:00Z`)) / 60000;

// --- Entry kinds (fields with bounds), shared by the log tools and update_entry/delete_entry (entries.ts) ---

export type Field = {
	col: string; // column in the table
	type: "text" | "number" | "int" | "time" | "date" | "enum";
	values?: readonly string[]; // enum
	min?: number; // number/int bounds (kg for weight fields)
	max?: number;
	required?: boolean; // cannot be cleared with null or ""
	weight?: boolean; // a weight: given in `unit` (kg|lb), stored kg
	perRow?: boolean; // multi-row kinds: a value of one row (a set), changed only when the selection is one row
	about?: string; // shown in the tool description
};
export type Kind = {
	table: string;
	time: string; // the column that holds the local time or date
	fields: Record<string, Field>;
	// Why a whole row (after the changes) cannot be stored, or null.
	check?: (row: Record<string, any>) => string | null;
	// Warnings for a row that is stored but looks odd.
	warn?: (row: Record<string, any>) => string[];
	// Multi-row kinds (workout, bloodwork): update_entry/delete_entry may narrow an entry to some rows
	// (workout: exercise + set_no; bloodwork: marker).
	multiRow?: boolean;
	// Raw changes made complete before checking, e.g. bloodwork keeps value and value_text in step; or an error text.
	normalize?: (changes: Record<string, unknown>) => { ok: Record<string, unknown> } | { error: string };
	// A stored row as the tools return it.
	show: (row: Record<string, any>, unit: "kg" | "lb") => Record<string, unknown>;
};

// One change value made ready to store, or an error text.
export function cleanValue(name: string, f: Field, v: unknown, unit: "kg" | "lb", tz: string): { ok: unknown } | { error: string } {
	if (v === null || (f.type === "text" && typeof v === "string" && !v.trim())) {
		return f.required ? { error: `${name} cannot be cleared; give a new value.` } : { ok: null };
	}
	switch (f.type) {
		case "text":
			return typeof v === "string" ? { ok: v.trim() } : { error: `${name} must be text.` };
		case "enum":
			return typeof v === "string" && f.values!.includes(v) ? { ok: v } : { error: `${name} must be one of ${f.values!.join(", ")}.` };
		case "time": {
			if (typeof v !== "string") return { error: `${name} must be a local time YYYY-MM-DDTHH:MM.` };
			const t = entryTime(v, name, tz);
			return "error" in t ? t : { ok: t.ok };
		}
		case "date": {
			if (typeof v !== "string") return { error: `${name} must be a date YYYY-MM-DD.` };
			const d = entryDate(v, name, tz);
			return "error" in d ? d : { ok: d.ok };
		}
		case "number":
		case "int": {
			if (typeof v !== "number" || !Number.isFinite(v)) return { error: `${name} must be a number.` };
			if (f.type === "int" && !Number.isInteger(v)) return { error: `${name} must be a whole number.` };
			const stored = f.weight ? toKg(v, unit) : v;
			if ((f.min !== undefined && stored < f.min) || (f.max !== undefined && stored > f.max)) {
				const lo = f.weight ? fromKg(f.min!, unit) : f.min, hi = f.weight ? fromKg(f.max!, unit) : f.max;
				return { error: `${name} ${v}${f.weight ? ` ${unit}` : ""} is not possible (must be ${lo} to ${hi}${f.weight ? ` ${unit}` : ""}). Check for a typo.` };
			}
			return { ok: stored };
		}
	}
}


// --- Writing one logged row (single-row kinds: meal, body_reading) ---

const DUP_WINDOW_MIN = 60; // a re-send: same content, times within an hour, written in the last 2 hours

// Stored values that differ from the ones this call would write (the time only when the call gave one).
function differences(k: Kind, stored: Record<string, any>, cols: Record<string, unknown>, timeGiven: boolean) {
	return Object.entries(cols)
		.filter(([c, v]) => (c === k.time ? timeGiven : true) && (stored[c] ?? null) !== (v ?? null))
		.map(([c, v]) => ({ field: c, stored: stored[c] ?? null, sent: v ?? null }));
}

// Writes one row for an entry, once.
// - entry_id given and already stored: returns the stored entry (already_logged), writes nothing.
// - no entry_id, not force, and a row with the same content (same(row) true) whose time is within an hour,
//   written in the last 2 hours: returns possible_duplicate, writes nothing.
// - else inserts; the insert itself skips an entry_id that exists (a concurrent retry), so it stays one row.
export async function logOne(o: {
	kind: string; k: Kind; cols: Record<string, unknown>; entryId?: string; force?: boolean; timeGiven: boolean;
	same: (stored: Record<string, any>) => boolean; unit: "kg" | "lb"; tool: string; windowMin?: number;
}) {
	const { kind, k, cols, unit } = o;
	const show = (rows: Record<string, any>[]) => rows.map((r) => k.show(r, unit));
	const stored = (id: string) => env.DB.prepare(`SELECT * FROM ${k.table} WHERE entry_id = ? ORDER BY id`).bind(id).all<Record<string, any>>().then((r) => r.results);
	const already = (id: string, rows: Record<string, any>[]) => {
		const d = differences(k, rows[0], cols, o.timeGiven);
		return json({
			status: "already_logged", written: false, entry_id: id, rows: show(rows),
			...(d.length ? {
				differences: d,
				message: `NOT WRITTEN: entry ${id} already holds this ${kind} with other values (${d.map((x) => x.field).join(", ")}). To change it use update_entry (kind '${kind}', entry_id '${id}'); for another ${kind} call ${o.tool} without entry_id.`,
			} : {}),
		});
	};
	if (o.entryId) {
		const rows = await stored(o.entryId);
		if (rows.length) return already(o.entryId, rows);
	} else if (!o.force) {
		const { results } = await env.DB.prepare(`SELECT * FROM ${k.table} WHERE created_at >= ? ORDER BY id DESC LIMIT 100`)
			.bind(utcAgo(DUP_MS)).all<Record<string, any>>();
		const dup = results.find((r) => o.same(r) && minutesApart(String(r[k.time]), String(cols[k.time])) <= (o.windowMin ?? DUP_WINDOW_MIN));
		if (dup) {
			const d = differences(k, dup, cols, o.timeGiven);
			return json({
				status: "possible_duplicate", written: false, entry_id: dup.entry_id,
				message: `NOT WRITTEN: the same ${kind} was logged for ${dup[k.time]} less than 2 hours ago${d.length ? ` with other values (${d.map((x) => x.field).join(", ")})` : ""}.`,
				...(d.length ? { differences: d } : {}),
				what_to_do: `Do not say it is logged now. If this was a re-send, it is already logged (entry_id '${dup.entry_id}'; fix numbers with update_entry). If it really happened again, call ${o.tool} again with the same arguments plus force=true.`,
				rows: show([dup]),
			});
		}
	}
	const id = o.entryId ?? crypto.randomUUID();
	const all: Record<string, unknown> = { ...cols, entry_id: id, created_at: utcAgo(0) };
	const names = Object.keys(all);
	const { results } = await env.DB.prepare(
		`INSERT INTO ${k.table} (${names.join(", ")}) SELECT ${names.map(() => "?").join(", ")} WHERE NOT EXISTS (SELECT 1 FROM ${k.table} WHERE entry_id = ?) RETURNING *`,
	).bind(...names.map((n) => all[n] ?? null), id).all<Record<string, any>>();
	if (!results.length) return already(id, await stored(id));
	const warnings = k.warn?.(results[0]) ?? [];
	return json({ status: "logged", written: true, entry_id: id, rows: show(results), ...(warnings.length ? { warnings } : {}) });
}
