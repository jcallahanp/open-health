// Corrections: update_entry and delete_entry work on any logged kind through KINDS.
// A kind = one table whose rows carry entry_id. Later chunks add workout, medication and bloodwork
// by writing a Kind (its table, fields with bounds, optional row check and display) and adding it
// to KINDS below; the two tools, their schemas and descriptions pick it up from there.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { mealKind } from "./nutrition";
import { bodyKind } from "./body";
import { cleanValue, err, getSettings, json, round, unitOf, weightUnit, type Kind, type Settings } from "./util";

export const KINDS: Record<string, Kind> = { meal: mealKind, body_reading: bodyKind };
const kindNames = Object.keys(KINDS) as [string, ...string[]];

const fieldList = () => Object.entries(KINDS)
	.map(([k, d]) => `${k}: ${Object.entries(d.fields).map(([f, x]) => (x.weight ? `${f} (in unit)` : x.values ? `${f} (${x.values.join("|")})` : f)).join(", ")}`)
	.join("; ");

const rowsOf = (k: Kind, entryId: string) =>
	env.DB.prepare(`SELECT * FROM ${k.table} WHERE entry_id = ? ORDER BY id`).bind(entryId).all<Record<string, any>>().then((r) => r.results);

export function registerEntryTools(server: McpServer) {
	server.registerTool("update_entry", {
		description: "Correct an entry that is ALREADY LOGGED, found by kind + entry_id (the log_* and get_* tools return entry_id). "
			+ "Only the fields given in changes are written; every other field keeps its value. null (or \"\" for text) clears a field "
			+ "that may be empty. Values are checked like the log tools check them (bounds, local time format, not in the future); "
			+ "if any change is refused, nothing changes. Weights in changes are in `unit` (default from settings). "
			+ `Fields per kind: ${fieldList()}. Never adds rows (use the log_* tools) and never changes entry_id.`,
		inputSchema: z.object({
			kind: z.enum(kindNames).describe("Which log the entry is in"),
			entry_id: z.string().min(1).describe("The entry's entry_id"),
			changes: z.record(z.string(), z.union([z.string(), z.number(), z.null()]))
				.describe("Only the fields to change, e.g. {\"kcal\": 650, \"protein_g\": 42}; valid fields depend on kind"),
			unit: weightUnit,
		}),
	}, async ({ kind, entry_id, changes, unit }) => {
		const k = KINDS[kind], s: Settings = await getSettings(), u = unitOf(unit, s);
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
		const rows = await rowsOf(k, entry_id);
		if (!rows.length) return err(`No ${kind} with entry_id '${entry_id}'. Find it with the get_* tools. Nothing changed.`, { status: "not_found" });
		for (const r of rows) {
			const bad = k.check?.({ ...r, ...set });
			if (bad) return err(`${bad} Nothing changed.`);
		}
		const cols = Object.keys(set);
		const changed = rows.flatMap((r) => cols.filter((c) => r[c] !== set[c]).map((c) => ({ id: r.id, field: c, from: r[c], to: set[c] })));
		if (!changed.length) return json({ status: "unchanged", kind, entry_id, rows: rows.map((r) => k.show(r, u)) });
		const { results } = await env.DB.prepare(`UPDATE ${k.table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE entry_id = ? RETURNING *`)
			.bind(...cols.map((c) => set[c]), entry_id).all<Record<string, any>>();
		results.sort((a, b) => a.id - b.id);
		const warnings = results.flatMap((r) => k.warn?.(r) ?? []);
		return json({
			status: "updated", kind, entry_id, rows_changed: new Set(changed.map((c) => c.id)).size,
			changes: changed.map(({ field, from, to }) => ({ field, from: typeof from === "number" ? round(from, 2) : from, to })),
			rows: results.map((r) => k.show(r, u)), ...(warnings.length ? { warnings } : {}),
		});
	});

	server.registerTool("delete_entry", {
		description: "Delete an entry that is ALREADY LOGGED, by kind + entry_id: removes every row of that entry for good "
			+ "(there is no undo). Confirm with the user before deleting. Returns the deleted rows, so a mistaken delete "
			+ "can be logged again from them.",
		inputSchema: z.object({
			kind: z.enum(kindNames).describe("Which log the entry is in"),
			entry_id: z.string().min(1).describe("The entry's entry_id"),
		}),
	}, async ({ kind, entry_id }) => {
		const k = KINDS[kind], u = unitOf(undefined, await getSettings());
		const { results } = await env.DB.prepare(`DELETE FROM ${k.table} WHERE entry_id = ? RETURNING *`).bind(entry_id).all<Record<string, any>>();
		if (!results.length) return err(`No ${kind} with entry_id '${entry_id}'. Nothing deleted.`, { status: "not_found" });
		return json({ status: "deleted", kind, entry_id, rows_deleted: results.length, rows: results.map((r) => k.show(r, u)) });
	});
}
