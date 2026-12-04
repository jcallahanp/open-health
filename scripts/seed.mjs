#!/usr/bin/env node
// Seeds the LOCAL demo database with ~60 days of fake data ending today (src/demo-seed.js).
// Wipes every table first, so it is re-runnable. Never touches a remote database, and never the
// `npm run dev` database (.wrangler/state): the demo keeps its own, .wrangler/demo-state.
//
// Usage:
//   node scripts/seed.mjs                      seed the demo D1 (.wrangler/demo-state)
//   node scripts/seed.mjs --persist-to <dir>   seed a local D1 kept in <dir> (not .wrangler/state)
//   node scripts/seed.mjs --print              print the SQL instead of running it
//   --now YYYY-MM-DDTHH:MM                     pretend it is this local time (default: now)
// Env: DEMO_TZ (default America/New_York), DEMO_UNITS (imperial | metric; default imperial).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEMO_DEFAULTS, demoSeed, localNow } from "../src/demo-seed.js";

const DEMO_STATE = ".wrangler/demo-state";
const die = (msg) => { console.error(`seed: ${msg}`); process.exit(2); };

const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i++) {
	const a = args[i];
	if (a === "--print") { opts.print = true; continue; }
	if (a !== "--persist-to" && a !== "--now") die(`unknown argument '${a}'. Only the local demo database can be seeded (no --remote).`);
	const v = args[++i];
	if (v === undefined || v === "" || v.startsWith("--")) die(`${a} needs a value.`);
	opts[a.slice(2)] = v;
}
if (opts.now !== undefined && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(opts.now)) die(`--now '${opts.now}' must be local YYYY-MM-DDTHH:MM.`);
const persist = opts["persist-to"] ?? DEMO_STATE;
// The demo wipes every table: never point it at the `npm run dev` database.
if (resolve(persist) === resolve(".wrangler/state") || resolve(persist) === resolve(".wrangler")) {
	die(`--persist-to '${persist}' is the npm run dev database; the demo uses ${DEMO_STATE}.`);
}

const timezone = process.env.DEMO_TZ || DEMO_DEFAULTS.timezone;
const units = process.env.DEMO_UNITS || DEMO_DEFAULTS.units;
try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); } catch { die(`DEMO_TZ '${timezone}' is not a time zone.`); }
const now = opts.now ?? localNow(timezone);
const sql = demoSeed({ now, timezone, units }).join("\n") + "\n";

if (opts.print) { await new Promise((done) => process.stdout.write(sql, done)); process.exit(0); }

const dir = mkdtempSync(join(tmpdir(), "open-health-seed-"));
const file = join(dir, "seed.sql");
writeFileSync(file, sql);
// wrangler prints one empty result block per statement; keep its output for errors only.
const r = spawnSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--persist-to", persist, "--file", file], {
	encoding: "utf8", env: { ...process.env, CI: "1" }, maxBuffer: 64 * 1024 * 1024,
});
rmSync(dir, { recursive: true, force: true });
if (r.status !== 0) {
	process.stderr.write(`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").slice(-30).join("\n"));
	console.error("\nseed: wrangler d1 execute failed.");
	process.exit(r.status ?? 1);
}
console.log(`seed: demo data for 60 days ending ${now.slice(0, 10)} (${timezone}, ${units}) in ${persist}.`);
