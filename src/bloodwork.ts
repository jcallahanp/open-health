// Bloodwork tools: log_bloodwork, get_bloodwork. One lab report = one entry_id over many rows (one per marker).
// value_text keeps the result as printed ("<5", ">90"); value is the number in it, for flags and trends.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { day, entryDate, ENTRY_ID_RULE, entryIdArg, err, getSettings, json, utcAgo, type Kind } from "./util";

type Row = Record<string, any>;
const norm = (x: unknown) => String(x ?? "").trim().replace(/\s+/g, " ");
const lc = (x: unknown) => norm(x).toLowerCase();

// The number in a printed lab value: "<5" -> 5, ">1,000" -> 1000, "1,234,567" -> 1234567, "4,5" -> 4.5, "7.2 H" -> 7.2;
// NaN when there is none.
export function labNumber(text: string) {
	const t = text.replace(/\s+/g, "").replace(/(\d),(?=\d{3}(?!\d))/g, "$1").replace(",", ".");
	const m = /-?\d*\.?\d+/.exec(t);
	return m ? Number(m[0]) : NaN;
}
// low / high / normal against the reference range; null when the row has no reference.
export function flagOf(r: Row): "low" | "high" | "normal" | null {
	if (r.value == null || (r.ref_low == null && r.ref_high == null)) return null;
	if (r.ref_low != null && r.value < r.ref_low) return "low";
	if (r.ref_high != null && r.value > r.ref_high) return "high";
	return "normal";
}
const refCheck = (r: Row) => (r.ref_low != null && r.ref_high != null && r.ref_low > r.ref_high
	? `${r.marker}: ref_low ${r.ref_low} is above ref_high ${r.ref_high}.` : null);

export const bloodworkKind: Kind = {
	table: "bloodwork",
	time: "date",
	multiRow: true,
	fields: {
		date: { col: "date", type: "date", required: true },
		lab: { col: "lab", type: "text" },
		marker: { col: "marker", type: "text", required: true, perRow: true },
		value: { col: "value", type: "number", required: true, min: -1e9, max: 1e9, perRow: true },
		value_text: { col: "value_text", type: "text", required: true, perRow: true },
		unit: { col: "unit", type: "text", perRow: true },
		ref_low: { col: "ref_low", type: "number", min: -1e9, max: 1e9, perRow: true },
		ref_high: { col: "ref_high", type: "number", min: -1e9, max: 1e9, perRow: true },
		group: { col: "grp", type: "text", perRow: true },
	},
	check: refCheck,
	// value and value_text stay in step: a new value_text sets value from its number; a new value alone sets value_text.
	normalize: (c) => {
		if (typeof c.value_text === "string" && !("value" in c)) {
			const v = labNumber(c.value_text);
			return Number.isFinite(v) ? { ok: { ...c, value: v } } : { error: `value_text '${c.value_text}' has no number; give value too.` };
		}
		if (typeof c.value === "number" && !("value_text" in c)) return { ok: { ...c, value_text: String(c.value) } };
		return { ok: c };
	},
	show: ({ id, created_at, grp, ...r }) => ({ ...r, group: grp, flag: flagOf(r) }),
};

// Content of one marker row, for finding an identical earlier entry.
const sig = (r: Row) => JSON.stringify([lc(r.marker), r.value, norm(r.value_text), lc(r.unit), r.ref_low ?? null, r.ref_high ?? null, lc(r.grp), lc(r.lab)]);
const sameMultiset = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function registerBloodworkTools(server: McpServer) {
	server.registerTool("log_bloodwork", {
		description: "Log lab results from one blood draw: many markers in one call, sharing one entry_id. Per marker: marker "
			+ "(e.g. 'LDL', 'HbA1c', 'CRP'), value_text as printed on the report (keeps '<' or '>', e.g. '<5'), and/or value "
			+ "(the number; parsed from value_text when not given: '<5' -> 5), unit, ref_low/ref_high (the lab's reference "
			+ "range), group (free text, e.g. 'Lipids', 'Inflammation'). date = day of the draw (YYYY-MM-DD, default today), lab = "
			+ "lab name. Each result comes back with flag low/high/normal against its range. Replies: 'logged'; 'already_logged' "
			+ "(this entry_id is stored, or the exact same results for that date were logged before without entry_id: nothing "
			+ "written, the earlier entry is returned). Fix one marker with update_entry (kind 'bloodwork', entry_id, marker), "
			+ "remove with delete_entry. There is no force: the same results for a date are one entry. " + ENTRY_ID_RULE,
		inputSchema: z.object({
			date: day.optional().describe("Day of the blood draw, YYYY-MM-DD; default today"),
			lab: z.string().optional().describe("Lab name"),
			results: z.array(z.object({
				marker: z.string().min(1).describe("Marker name, e.g. 'LDL'"),
				value_text: z.string().optional().describe("As printed, may carry < or >, e.g. '<5'"),
				value: z.number().optional().describe("The number; default parsed from value_text"),
				unit: z.string().optional().describe("e.g. mg/dL, mmol/L, %"),
				ref_low: z.number().optional().describe("Reference range low end"),
				ref_high: z.number().optional().describe("Reference range high end"),
				group: z.string().optional().describe("Free text, e.g. 'Lipids'"),
			})).min(1).max(200),
			entry_id: entryIdArg,
		}),
	}, async (a) => {
		const tz = (await getSettings()).timezone;
		const d = entryDate(a.date, "date", tz);
		if ("error" in d) return err(`${d.error} Nothing written.`);
		const lab = norm(a.lab) || null;
		const rows: Row[] = [], seen = new Set<string>();
		for (const x of a.results) {
			const marker = norm(x.marker);
			if (!marker) return err("A marker name is empty. Nothing written.");
			if (seen.has(lc(marker))) return err(`${marker} is in the results twice. Nothing written.`);
			seen.add(lc(marker));
			const text = norm(x.value_text);
			const value = x.value ?? (text ? labNumber(text) : NaN);
			if (!Number.isFinite(value)) return err(`${marker}: give value or a value_text with a number in it${text ? ` ('${text}' has none)` : ""}. Nothing written.`);
			const r = { date: d.ok, lab, marker, value, value_text: text || String(value), unit: norm(x.unit) || null, ref_low: x.ref_low ?? null, ref_high: x.ref_high ?? null, grp: norm(x.group) || null };
			const bad = refCheck(r);
			if (bad) return err(`${bad} Nothing written.`);
			rows.push(r);
		}
		// Marker names match case-insensitively; a marker seen before keeps its first-seen spelling.
		// D1 allows 100 bound parameters per query: look the names up 100 at a time.
		const lcs = [...seen], first = new Map<string, string>();
		for (let i = 0; i < lcs.length; i += 100) {
			const part = lcs.slice(i, i + 100);
			const { results: known } = await env.DB.prepare(`SELECT marker FROM bloodwork WHERE lower(marker) IN (${part.map(() => "?").join(", ")}) ORDER BY id`)
				.bind(...part).all<Row>();
			for (const k of known) if (!first.has(lc(k.marker))) first.set(lc(k.marker), k.marker);
		}
		for (const r of rows) r.marker = first.get(lc(r.marker)) ?? r.marker;
		const show = (rs: Row[]) => rs.map((r) => bloodworkKind.show(r, "kg"));
		const mine = rows.map(sig);
		const stored = (id: string) => env.DB.prepare("SELECT * FROM bloodwork WHERE entry_id = ? ORDER BY id").bind(id).all<Row>().then((r) => r.results);
		const already = (id: string, rs: Row[], why: string) => json({
			status: "already_logged", written: false, entry_id: id, message: why, rows: show(rs),
			...(!sameMultiset(rs.map(sig), mine) ? { differences: { not_stored: rows.filter((r) => !rs.map(sig).includes(sig(r))).map((r) => r.marker), stored_not_sent: rs.filter((r) => !mine.includes(sig(r))).map((r) => r.marker) } } : {}),
		});
		if (a.entry_id) {
			const rs = await stored(a.entry_id);
			if (rs.length) return already(a.entry_id, rs, `NOT WRITTEN: entry ${a.entry_id} is already stored. Fix a marker with update_entry (kind 'bloodwork').`);
		} else {
			// A re-send without entry_id: the exact same results for this date are already stored as one entry.
			const { results } = await env.DB.prepare("SELECT * FROM bloodwork WHERE date = ? ORDER BY id").bind(d.ok).all<Row>();
			const groups = new Map<string, Row[]>();
			for (const r of results) groups.set(r.entry_id, [...(groups.get(r.entry_id) ?? []), r]);
			for (const [eid, rs] of groups) {
				if (sameMultiset(rs.map(sig), mine)) return already(eid, rs, `NOT WRITTEN: these exact results for ${d.ok} were logged before (entry_id '${eid}'). It is already logged.`);
			}
		}
		const id = a.entry_id ?? crypto.randomUUID(), now = utcAgo(0);
		const cols = ["entry_id", "date", "marker", "value", "value_text", "unit", "ref_low", "ref_high", "lab", "grp", "created_at"];
		// One transaction, written whole or not at all; the first insert skips an entry_id that exists (a concurrent retry).
		const stmts = rows.map((x, i) => env.DB.prepare(
			`INSERT INTO bloodwork (${cols.join(", ")}) SELECT ${cols.map(() => "?").join(", ")} WHERE ${i === 0 ? "NOT EXISTS (SELECT 1 FROM bloodwork WHERE entry_id = ?)" : "changes() = 1"} RETURNING *`,
		).bind(...cols.map((c) => (c === "entry_id" ? id : c === "created_at" ? now : x[c] ?? null)), ...(i === 0 ? [id] : [])));
		const out = (await env.DB.batch<Row>(stmts)).flatMap((r) => r.results);
		if (!out.length) return already(id, await stored(id), `NOT WRITTEN: entry ${id} is already stored.`);
		const flagged = out.filter((r) => flagOf(r) === "low" || flagOf(r) === "high").map((r) => `${r.marker} ${r.value_text}${r.unit ? ` ${r.unit}` : ""}: ${flagOf(r)}`);
		return json({ status: "logged", written: true, entry_id: id, date: d.ok, markers_written: out.length, ...(flagged.length ? { out_of_range: flagged } : {}), rows: show(out) });
	});

	server.registerTool("get_bloodwork", {
		description: "Lab results, oldest first (date, marker, value_text as printed, value, unit, ref_low, ref_high, flag "
			+ "low/high/normal, lab, group, entry_id). latest = the newest result per marker with its flag. With marker: trend "
			+ "= that marker over time (date, value, value_text, flag) and change from the first to the last value. Filter by "
			+ "start_date/end_date (default all dates), marker and group (case-insensitive). Up to 5,000 results.",
		inputSchema: z.object({
			start_date: day.optional().describe("YYYY-MM-DD, inclusive; default no lower limit"),
			end_date: day.optional().describe("YYYY-MM-DD, inclusive; default no upper limit"),
			marker: z.string().optional().describe("Only this marker, with its trend"),
			group: z.string().optional().describe("Only this group"),
		}),
	}, async ({ start_date, end_date, marker, group }) => {
		if (start_date && end_date && start_date > end_date) return err(`start_date ${start_date} is after end_date ${end_date}.`);
		const where: string[] = ["1 = 1"], args: unknown[] = [];
		if (start_date) { where.push("date >= ?"); args.push(start_date); }
		if (end_date) { where.push("date <= ?"); args.push(end_date); }
		if (marker) { where.push("lower(marker) = ?"); args.push(lc(marker)); }
		if (group) { where.push("lower(grp) = ?"); args.push(lc(group)); }
		const { results } = await env.DB.prepare(`SELECT * FROM bloodwork WHERE ${where.join(" AND ")} ORDER BY date, lower(marker), id LIMIT 5001`).bind(...args).all<Row>();
		const rows = results.slice(0, 5000);
		// Markers match case-insensitively, shown with their first-seen spelling.
		const latest = new Map<string, Row>(), spelled = new Map<string, string>();
		for (const r of [...rows].sort((x, y) => x.id - y.id)) if (!spelled.has(lc(r.marker))) spelled.set(lc(r.marker), r.marker);
		for (const r of rows) latest.set(lc(r.marker), { ...r, marker: spelled.get(lc(r.marker)) }); // ordered by date: the last one wins
		const trend = marker && rows.length ? rows.map((r) => ({ date: r.date, marker: spelled.get(lc(r.marker)), value: r.value, value_text: r.value_text, unit: r.unit, flag: flagOf(r) })) : undefined;
		return json({
			count: rows.length,
			latest: [...latest.values()].sort((x, y) => lc(x.marker).localeCompare(lc(y.marker))).map((r) => bloodworkKind.show(r, "kg")),
			...(trend ? {
				trend,
				change: trend.length > 1 ? { from: trend[0].date, to: trend[trend.length - 1].date, delta: Math.round((trend[trend.length - 1].value - trend[0].value) * 1000) / 1000 } : null,
			} : {}),
			results: rows.map((r) => bloodworkKind.show(r, "kg")),
			...(results.length > 5000 ? { truncated: true, message: "Only the first 5,000 results are shown. Narrow by date or marker." } : {}),
		});
	});
}
