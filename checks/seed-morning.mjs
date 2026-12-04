// Demo seed timing: every morning event (weigh-in, breakfast, Vitamin D) happens after that day's wake time, for
// several "now" values. Also: the seed avoids values copied from the private reference mockup.
// Usage: node checks/seed-morning.mjs   (in-memory SQLite via node:sqlite; fake data only).
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { demoSeed } from "../src/demo-seed.js";

let bad = [], days = 0;
for (const now of ["2026-12-04T21:30", "2027-03-15T07:05", "2026-07-01T12:00"]) {
	const db = new DatabaseSync(":memory:");
	for (const f of readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
	for (const s of demoSeed({ now })) db.exec(s);
	const rows = db.prepare(`SELECT m.date, m.wake_time AS wake,
		(SELECT min(substr(measured_at, 12)) FROM body_readings WHERE weight_kg IS NOT NULL AND substr(measured_at, 1, 10) = m.date) AS weigh,
		(SELECT min(substr(logged_at, 12)) FROM meals WHERE meal_type = 'breakfast' AND substr(logged_at, 1, 10) = m.date) AS breakfast,
		(SELECT min(substr(taken_at, 12)) FROM med_log WHERE name = 'Vitamin D3' AND substr(taken_at, 1, 10) = m.date) AS vitd
		FROM daily_metrics m`).all();
	for (const r of rows) {
		days++;
		for (const k of ["weigh", "breakfast", "vitd"]) if (r[k] && r[k] <= r.wake) bad.push(`${now}: ${r.date} ${k} ${r[k]} <= wake ${r.wake}`);
	}
	const sql = demoSeed({ now }).join("\n");
	if (/\b186\.4\b|'0\.6'/.test(sql) || /hs-CRP[^\n]*'0\.6'/.test(sql)) bad.push(`${now}: mockup value in seed`);
}
console.log(bad.length ? `FAIL seed_morning: ${bad.slice(0, 5).join("; ")}` : `PASS seed_morning: weigh-in, breakfast and Vitamin D after wake time on all ${days} seeded days (3 'now' values); no mockup values`);
process.exit(bad.length ? 1 : 0);
