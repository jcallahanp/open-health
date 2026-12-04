#!/usr/bin/env node
// Seeds the LOCAL demo database with ~60 days of fake data ending today (src/demo-seed.js).
// Wipes every table first, so it is re-runnable. Never touches a remote database.
//
// Usage:
//   node scripts/seed.mjs                      seed the local D1 (.wrangler/state)
//   node scripts/seed.mjs --persist-to <dir>   seed a local D1 kept in <dir>
//   node scripts/seed.mjs --print              print the SQL instead of running it
//   --now YYYY-MM-DDTHH:MM                     pretend it is this local time (default: now)
// Env: DEMO_TZ (default America/New_York), DEMO_UNITS (imperial | metric; default imperial).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_DEFAULTS, demoSeed, localNow } from "../src/demo-seed.js";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const known = new Set(["--persist-to", "--print", "--now"]);
for (let i = 0; i < args.length; i++) {
	if (!known.has(args[i])) { console.error(`seed: unknown argument '${args[i]}'. Only the local demo database can be seeded (no --remote).`); process.exit(2); }
	if (args[i] !== "--print") i++;
}

const timezone = process.env.DEMO_TZ || DEMO_DEFAULTS.timezone;
const units = process.env.DEMO_UNITS || DEMO_DEFAULTS.units;
try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); } catch { console.error(`seed: DEMO_TZ '${timezone}' is not a time zone.`); process.exit(2); }
const now = opt("--now") ?? localNow(timezone);
const sql = demoSeed({ now, timezone, units }).join("\n") + "\n";

if (args.includes("--print")) { process.stdout.write(sql); process.exit(0); }

const dir = mkdtempSync(join(tmpdir(), "open-health-seed-"));
const file = join(dir, "seed.sql");
writeFileSync(file, sql);
const persist = opt("--persist-to");
const r = spawnSync("npx", ["wrangler", "d1", "execute", "DB", "--local", ...(persist ? ["--persist-to", persist] : []), "--file", file], {
	stdio: "inherit", env: { ...process.env, CI: "1" },
});
rmSync(dir, { recursive: true, force: true });
if (r.status !== 0) { console.error("seed: wrangler d1 execute failed."); process.exit(r.status ?? 1); }
console.log(`seed: demo data for 60 days ending ${now.slice(0, 10)} (${timezone}, ${units}).`);
