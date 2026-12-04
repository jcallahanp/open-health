// Corrections: update_entry and delete_entry work on any logged kind through KINDS.
// A kind = one table whose rows carry entry_id. Later chunks add workout, medication and bloodwork
// by writing a Kind (its table, fields with bounds, optional row check and display) and adding it
// to KINDS below; the two tools, their schemas and descriptions pick it up from there.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { mealKind } from "./nutrition";
import { bodyKind } from "./body";
import { workoutKind } from "./workouts";
import { medKind } from "./meds";
import { bloodworkKind } from "./bloodwork";
import { cleanValue, err, getSettings, json, round, unitOf, weightUnit, type Kind, type Settings } from "./util";

export const KINDS: Record<string, Kind> = { meal: mealKind, body_reading: bodyKind, workout: workoutKind, med_log: medKind, bloodwork: bloodworkKind };
const kindNames = Object.keys(KINDS) as [string, ...string[]];

const fieldList = () => Object.entries(KINDS)
	.map(([k, d]) => `${k}: ${Object.entries(d.fields).map(([f, x]) => (x.weight ? `${f} (in unit)` : x.values ? `${f} (${x.values.join("|")})` : f)).join(", ")}`)
	.join("; ");

const rowsOf = (k: Kind, entryId: string) =>
	env.DB.prepare(`SELECT * FROM ${k.table} WHERE entry_id = ? ORDER BY id`).bind(entryId).all<Record<string, any>>().then((r) => r.results);

// Workout entries hold many sets: exercise and set_no narrow the entry to some of its rows.
// Bloodwork entries hold many markers: marker narrows the entry to one row.
const selectArgs = {
	exercise: z.string().optional().describe("kind 'workout' only: just this exercise's sets of the entry"),
	set_no: z.number().int().optional().describe("kind 'workout' only: just this set number (as get_workouts shows it); give exercise too"),
	marker: z.string().optional().describe("kind 'bloodwork' only: just this marker's result of the entry"),
};
const lc = (x: unknown) => String(x ?? "").trim().toLowerCase();
function pick(kind: string, k: Kind, rows: Record<string, any>[], exercise?: string, setNo?: number, marker?: string) {
	if (marker !== undefined) {
		if (kind !== "bloodwork") return { error: "marker is only for kind 'bloodwork'." };
		if (exercise !== undefined || setNo !== undefined) return { error: "exercise and set_no are only for kind 'workout'." };
		const out = rows.filter((r) => lc(r.marker) === lc(marker));
		if (!out.length) return { error: `No ${marker} in this bloodwork entry. It holds: ${rows.map((r) => r.marker).join(", ")}.`, status: "not_found" };
		return { rows: out };
	}
	if (exercise === undefined && setNo === undefined) return { rows };
	if (kind !== "workout") return { error: `exercise and set_no are only for kind 'workout'.` };
	if (setNo !== undefined && exercise === undefined) return { error: "set_no needs exercise too (set numbers count per exercise)." };
	const out = rows.filter((r) => lc(r.exercise) === lc(exercise) && (setNo === undefined || r.set_no === setNo));
	if (!out.length) {
		const have = rows.map((r) => `${r.exercise} set ${r.set_no}`).join("; ");
		return { error: `No ${exercise}${setNo !== undefined ? ` set ${setNo}` : ""} in this ${kind} entry. It holds: ${have}.`, status: "not_found" };
	}
	return { rows: out };
}

export function registerEntryTools(server: McpServer) {
	server.registerTool("update_entry", {
		description: "Correct an entry that is ALREADY LOGGED, found by kind + entry_id (the log_* and get_* tools return entry_id). "
			+ "Only the fields given in changes are written; every other field keeps its value. null (or \"\" for text) clears a field "
			+ "that may be empty. Values are checked like the log tools check them (bounds, local time format, not in the future); "
			+ "if any change is refused, nothing changes. Weights in changes are in `unit` (default from settings). "
			+ `Fields per kind: ${fieldList()}. A workout entry holds many sets: date and routine change the whole entry; `
			+ "exercise renames (give exercise = the current name when the entry has several exercises); sets moved to another date "
			+ "or exercise get the next set numbers there (reply lists renumbered); set fields (weight, reps, "
			+ "rpe, set_type, duration_s, distance_m, notes) need exercise + set_no to pick the one set (see get_workouts). "
			+ "A bloodwork entry holds many markers: date and lab change the whole entry; the other fields need marker to pick "
			+ "one result; a new value_text also sets value (its number), a new value alone sets value_text. "
			+ "Never adds rows (use the log_* tools) and never changes entry_id.",
		inputSchema: z.object({
			kind: z.enum(kindNames).describe("Which log the entry is in"),
			entry_id: z.string().min(1).describe("The entry's entry_id"),
			changes: z.record(z.string(), z.union([z.string(), z.number(), z.null()]))
				.describe("Only the fields to change, e.g. {\"kcal\": 650, \"protein_g\": 42}; valid fields depend on kind"),
			unit: weightUnit,
			...selectArgs,
		}),
	}, async ({ kind, entry_id, changes: raw, unit, exercise, set_no, marker }) => {
		const k = KINDS[kind], s: Settings = await getSettings(), u = unitOf(unit, s);
		const bad0 = Object.keys(raw).filter((f) => !k.fields[f]);
		if (bad0.length) return err(`${bad0.join(", ")} not valid for kind ${kind}. Valid: ${Object.keys(k.fields).join(", ")}. Nothing changed.`);
		const nz = k.normalize ? k.normalize(raw) : { ok: raw };
		if ("error" in nz) return err(`${nz.error} Nothing changed.`);
		const changes = nz.ok as typeof raw;
		const given = Object.entries(changes);
		if (!given.length) return err("changes is empty: give the fields to change. Nothing changed.");
		const unknown = given.map(([f]) => f).filter((f) => !k.fields[f]);
		if (unknown.length) return err(`${unknown.join(", ")} not valid for kind ${kind}. Valid: ${Object.keys(k.fields).join(", ")}. Nothing changed.`);
		const set: Record<string, unknown> = {};
		for (const [f, v] of given) {
			const c = cleanValue(f, k.fields[f], v, u, s.timezone);
			if ("error" in c) return err(`${c.error} Nothing changed.`);
			set[k.fields[f].col] = c.ok;
		}
		const all = await rowsOf(k, entry_id);
		if (!all.length) return err(`No ${kind} with entry_id '${entry_id}'. Find it with the get_* tools. Nothing changed.`, { status: "not_found" });
		const p = pick(kind, k, all, exercise, set_no, marker);
		if ("error" in p) return err(`${p.error} Nothing changed.`, p.status ? { status: p.status } : {});
		const rows = p.rows!;
		if (k.multiRow && rows.length > 1) {
			const perRow = given.map(([f]) => f).filter((f) => k.fields[f].perRow);
			if (perRow.length && kind === "bloodwork") {
				return err(`${perRow.join(", ")} belong to one marker, but the entry holds ${rows.length} (${rows.map((r) => r.marker).join(", ")}). Give marker. Nothing changed.`);
			}
			if (perRow.length) {
				return err(`${perRow.join(", ")} belong to one set, but the selection holds ${rows.length} sets (${rows.map((r) => `${r.exercise} set ${r.set_no}`).join("; ")}). `
					+ "Give exercise and set_no for the set to change. Nothing changed.");
			}
			if (given.some(([f]) => f === "exercise") && new Set(rows.map((r) => lc(r.exercise))).size > 1) {
				return err("This entry holds several exercises: give exercise (the current name) to rename just that exercise. Nothing changed.");
			}
		}
		for (const r of rows) {
			const bad = k.check?.({ ...r, ...set });
			if (bad) return err(`${bad} Nothing changed.`);
		}
		const cols = Object.keys(set);
		const changed = rows.flatMap((r) => cols.filter((c) => r[c] !== set[c]).map((c) => ({ id: r.id, field: c, from: r[c], to: set[c] })));
		if (!changed.length) return json({ status: "unchanged", kind, entry_id, rows: rows.map((r) => k.show(r, u)) });
		const ids = rows.map((r) => r.id as number), inIds = ids.map(() => "?").join(", ");
		// Workout sets that move to another day or exercise get the next set numbers there (in their old order), so
		// set_no stays unique per day + exercise. All in one transaction.
		const key = (r: Record<string, any>) => `${r.date}|${lc(r.exercise)}`;
		const moved = kind === "workout" ? rows.filter((r) => key(r) !== key({ ...r, ...set })).sort((a, b) => (a.set_no ?? 0) - (b.set_no ?? 0) || a.id - b.id) : [];
		const stmts = [env.DB.prepare(`UPDATE ${k.table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE entry_id = ? AND id IN (${inIds})`).bind(...cols.map((c) => set[c]), entry_id, ...ids)];
		if (moved.length) {
			stmts.push(env.DB.prepare(`UPDATE ${k.table} SET set_no = NULL WHERE id IN (${moved.map(() => "?").join(", ")})`).bind(...moved.map((r) => r.id)));
			for (const r of moved) {
				stmts.push(env.DB.prepare(`UPDATE ${k.table} SET set_no = COALESCE((SELECT MAX(w.set_no) FROM ${k.table} w WHERE w.date = ${k.table}.date AND lower(w.exercise) = lower(${k.table}.exercise)), 0) + 1 WHERE id = ?`).bind(r.id));
			}
		}
		stmts.push(env.DB.prepare(`SELECT * FROM ${k.table} WHERE entry_id = ? AND id IN (${inIds}) ORDER BY id`).bind(entry_id, ...ids));
		const res = await env.DB.batch<Record<string, any>>(stmts);
		const results = res[res.length - 1].results;
		const renumbered = moved.flatMap((r) => { const n = results.find((x) => x.id === r.id); return n && n.set_no !== r.set_no ? [{ exercise: n.exercise, date: n.date, from_set_no: r.set_no, to_set_no: n.set_no }] : []; });
		const warnings = results.flatMap((r) => k.warn?.(r) ?? []);
		return json({
			status: "updated", kind, entry_id, rows_changed: new Set(changed.map((c) => c.id)).size,
			changes: changed.map(({ field, from, to }) => ({ field, from: typeof from === "number" ? round(from, 2) : from, to })),
			...(renumbered.length ? { renumbered } : {}),
			rows: results.map((r) => k.show(r, u)), ...(warnings.length ? { warnings } : {}),
		});
	});

	server.registerTool("delete_entry", {
		description: "Delete an entry that is ALREADY LOGGED, by kind + entry_id: removes every row of that entry for good "
			+ "(there is no undo). For a workout entry (many sets), exercise removes only that exercise's sets of the entry, and "
			+ "exercise + set_no only that one set. For a bloodwork entry (many markers), marker removes only that result. Confirm with the user before deleting. Returns the deleted rows, so a mistaken "
			+ "delete can be logged again from them.",
		inputSchema: z.object({
			kind: z.enum(kindNames).describe("Which log the entry is in"),
			entry_id: z.string().min(1).describe("The entry's entry_id"),
			...selectArgs,
		}),
	}, async ({ kind, entry_id, exercise, set_no, marker }) => {
		const k = KINDS[kind], u = unitOf(undefined, await getSettings());
		const all = await rowsOf(k, entry_id);
		if (!all.length) return err(`No ${kind} with entry_id '${entry_id}'. Nothing deleted.`, { status: "not_found" });
		const p = pick(kind, k, all, exercise, set_no, marker);
		if ("error" in p) return err(`${p.error} Nothing deleted.`, p.status ? { status: p.status } : {});
		const ids = p.rows!.map((r) => r.id as number);
		const { results } = await env.DB.prepare(`DELETE FROM ${k.table} WHERE entry_id = ? AND id IN (${ids.map(() => "?").join(", ")}) RETURNING *`)
			.bind(entry_id, ...ids).all<Record<string, any>>();
		if (!results.length) return err(`No ${kind} with entry_id '${entry_id}'. Nothing deleted.`, { status: "not_found" });
		results.sort((a, b) => a.id - b.id);
		return json({ status: "deleted", kind, entry_id, rows_deleted: results.length, rows_left_in_entry: all.length - results.length, rows: results.map((r) => k.show(r, u)) });
	});
}
