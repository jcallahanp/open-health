// Migration 0008: daily totals rebuilt from ingest_samples after 0007 re-keyed (and folded) old rows.
// Usage: node checks/migration8.mjs   (in-memory SQLite via node:sqlite; fake rows only).
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const db = new DatabaseSync(":memory:");
const files = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();
const run = (f) => db.exec(readFileSync(`migrations/${f}`, "utf8"));
for (const f of files.filter((f) => f < "0007")) run(f);
const ins = db.prepare("INSERT INTO ingest_samples (source, kind, key, date, value, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)");
// One HC bucket stored twice before 0007 (sent with Z, then with the local offset): 0007 folds it into one row.
ins.run("health_connect", "steps", "2026-11-02T16:00:00Z", "2026-11-02", 300, null, null);
ins.run("health_connect", "steps", "2026-11-02T08:00:00-08:00", "2026-11-02", 300, null, null);
ins.run("health_connect", "steps", "fake-steps-9", "2026-11-02", 1000, null, null); // raw record without times: still counted
ins.run("health_connect", "active_kcal", "2026-11-02T16:00:00Z", "2026-11-02", 40, null, null);
ins.run("health_connect", "active_kcal", "2026-11-02T08:00:00-08:00", "2026-11-02", 40, null, null);
ins.run("apple_health", "resting_hr", "2026-11-03T08:00:00.000Z", "2026-11-03", 60, null, null);
ins.run("apple_health", "resting_hr", "2026-11-03T08:00:00.000Z-dup", "2026-11-03", 60, null, null); // not a time key: kept
const dm = db.prepare("INSERT INTO daily_metrics (date, steps, active_kcal, resting_hr, source) VALUES (?, ?, ?, ?, ?)");
dm.run("2026-11-02", 1600, 80, null, "health_connect"); // stale: built from the doubled bucket
dm.run("2026-11-03", null, null, 58, "apple_health"); // stale average
dm.run("2026-11-04", 999, null, 61, "manual"); // hand-typed, no records: untouched
const rest = files.filter((f) => f >= "0007");
for (const f of rest) run(f);
const got = db.prepare("SELECT date, steps, active_kcal, resting_hr FROM daily_metrics ORDER BY date").all().map((r) => `${r.date}:${r.steps}/${r.active_kcal}/${r.resting_hr}`).join(" ");
const want = "2026-11-02:1300/40/null 2026-11-03:null/null/60 2026-11-04:999/null/61";
const ok = got === want && rest.includes("0008_ingest_recompute.sql");
console.log(ok ? "PASS migration8: totals rebuilt after 0007 folded doubled rows (1600 -> 1300 steps, 80 -> 40 kcal, rhr 58 -> 60); timeless HC record counted; hand-typed day untouched"
	: `FAIL migration8: got '${got}', want '${want}' (migrations after 0006: ${rest.join(", ")})`);
process.exit(ok ? 0 : 1);
