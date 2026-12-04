// Migration 0007 on ingest_samples rows stored with the older keys: every row gets its span in epoch ms and the key
// "<start>:<end>" (or "id:<vendor id>" for HC raw records), so a resend after the upgrade replaces them.
// Usage: node checks/migration7.mjs   (in-memory SQLite via node:sqlite; fake rows only).
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const db = new DatabaseSync(":memory:");
const files = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();
const run = (f) => db.exec(readFileSync(`migrations/${f}`, "utf8"));
for (const f of files.filter((f) => f < "0007")) run(f);
const ins = db.prepare("INSERT INTO ingest_samples (source, kind, key, date, value, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)");
ins.run("apple_health", "steps", "2026-11-14T17:00:00.000Z", "2026-11-14", 580, null, null); // HAE instant (ISO UTC)
ins.run("health_connect", "steps", "2026-11-02T08:00:00-08:00", "2026-11-02", 300, null, null); // HC bucket, local text
ins.run("health_connect", "steps", "fake-steps-1", "2026-11-20", 3200, null, null); // HC raw record id
ins.run("health_connect", "steps", "day:2026-11-25", "2026-11-25", 5000, 1795593600000, 1795672800000); // HC daily total
ins.run("apple_health", "sleep_light", "1795849200000", "2026-11-17", 2, 1795849200000, 1795856400000); // sleep segment
for (const f of files.filter((f) => f >= "0007")) run(f);
const got = db.prepare("SELECT key, start_ms, end_ms FROM ingest_samples ORDER BY rowid").all().map((r) => `${r.key}|${r.start_ms}|${r.end_ms}`).join(" ");
const want = "1794675600000:1794675600000|1794675600000|1794675600000 1793635200000:1793635200000|1793635200000|1793635200000 id:fake-steps-1|null|null "
	+ "1795593600000:1795672800000|1795593600000|1795672800000 1795849200000:1795856400000|1795849200000|1795856400000";
console.log(got === want ? "PASS migration7: ISO / offset time keys -> epoch spans, HC ids prefixed, day: and sleep keys -> start:end" : `FAIL migration7: got '${got}', want '${want}'`);
process.exit(got === want ? 0 : 1);
