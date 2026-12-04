// Migration 0004 on a database with rows from before it: old stopped rows get stopped = 1, rows that run on do not.
// Usage: node checks/migration4.mjs   (in-memory SQLite via node:sqlite; fake rows only).
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const db = new DatabaseSync(":memory:");
const files = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();
const run = (f) => db.exec(readFileSync(`migrations/${f}`, "utf8"));
for (const f of files.filter((f) => f < "0004")) run(f);
const ins = db.prepare(`INSERT INTO med_protocol (name, dose, unit, start, "end") VALUES (?, ?, ?, ?, ?)`);
ins.run("Alpha", 1, "mg", "2025-01-01", "2025-01-31"); // stopped (gap until the restart)
ins.run("alpha", 1, "mg", "2025-02-10", null); // restart, open
ins.run("Beta", 1, "mg", "2025-01-01", "2025-01-31"); // dose change: runs on into the next row
ins.run("Beta", 2, "mg", "2025-02-01", null);
ins.run("Gamma", 1, "mg", "2025-03-10", "2025-03-09"); // cancelled plan
ins.run("Eps", 1, "mg", "2999-03-10", "2999-03-09"); // cancelled future plan
ins.run("Delta", 1, "mg", "2025-01-01", "2999-01-01"); // course ending in the future
for (const f of files.filter((f) => f >= "0004")) run(f);
const got = db.prepare("SELECT name, start, stopped FROM med_protocol ORDER BY id").all().map((r) => `${r.name}:${r.start}:${r.stopped}`).join(" ");
const want = "Alpha:2025-01-01:1 alpha:2025-02-10:0 Beta:2025-01-01:0 Beta:2025-02-01:0 Gamma:2025-03-10:1 Eps:2999-03-10:1 Delta:2025-01-01:0";
console.log(got === want ? `PASS migration4: old stopped and cancelled rows marked stopped, run-on/open/future rows not (${got})` : `FAIL migration4: got '${got}', want '${want}'`);
process.exit(got === want ? 0 : 1);
