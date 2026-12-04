# Design (v1)

Fixed by GOAL.md Decisions. Builders follow this; changing it needs a Decision line in GOAL.md.

## Stack

Only these. Same versions as `~/projects/health-mcp/package.json` unless a newer one is needed.

- Cloudflare Workers, D1 (SQLite), KV (`OAUTH_KV` only), Cron Triggers.
- `agents` (`createMcpHandler` from `agents/mcp/server`), `@modelcontextprotocol/server`,
  `@cloudflare/workers-oauth-provider`, `hono` (optional), `zod`.
- `wrangler` (dev, D1 migrations, deploy), `typescript`.
- Checks: bash, curl, jq, node (no test framework unless a chunk needs one; `node:test` is fine).
- Look up current library APIs with Context7 before using them; health-mcp shows working usage.

## Routes

| Route | Who | What |
|---|---|---|
| `/mcp` | OAuth bearer | MCP, Streamable HTTP |
| `/authorize`, `/token`, `/register`, `/.well-known/*` | public | OAuth 2.1 provider (dynamic client registration) |
| `/authorize` page | owner | Asks for `OWNER_PASSPHRASE`; on match, completes the grant |
| `/signin`, `/signout` | owner | Browser session for dashboard and console (passphrase form) |
| `/` | owner | Dashboard |
| `/console`, `/console/rpc` | owner | Web MCP console (port of health-mcp `/console`) |
| `/settings` | owner | Time zone, units, ingest token (show / rotate), CSV/JSON export |
| `/ingest/apple-health`, `/ingest/health-connect` | ingest token | Wearable push (header `Authorization: Bearer <ingest token>` or `?token=`) |
| `/export` | owner | JSON of all tables (CSV per table optional) |
| `/healthz` | public | `{ok, version, demo}`; no data |

Everything except `/healthz`, OAuth endpoints and the sign-in forms needs the owner. **No public data view.**

## Auth

- One secret: `OWNER_PASSPHRASE` (deploy button prompts for it via `.dev.vars.example`).
- Cookie signing key derived from it (HMAC-SHA256 of a fixed label), so no second secret.
  Changing the passphrase signs everyone out. Cookie `__Host-oh_session`, HttpOnly, Secure, SameSite=Lax, 30 days.
- Passphrase compare in constant time. Failed attempts rate-limited per IP (KV counter, 10 per 10 min).
- Console RPC and form posts: same-origin check (Origin or Sec-Fetch-Site), as in health-mcp.
- `LOCAL_NO_AUTH=1` skips auth only when the request host is `localhost`/`127.0.0.1` (checks use it).
- Ingest token: random 32 bytes, created on first need, stored hashed (SHA-256) in `settings`; shown
  once in `/settings` with a rotate button.

## Demo mode

- `DEMO_MODE=1` var: no sign-in anywhere, a banner "Demo: fake data", seeded fake data.
- `npm run demo`: applies D1 migrations to its own local database (`.wrangler/demo-state`, never the
  `npm run dev` one in `.wrangler/state`; `scripts/seed.mjs` refuses that dir), seeds it with `scripts/seed.mjs` (~60 days
  of fake data ending today), starts `wrangler dev` with `DEMO_MODE=1` on port 8787, prints
  the dashboard, console and MCP URLs. Needs no Cloudflare account. Re-runnable.
- Seed generator `src/demo-seed.js` (plain JS, shared by Node and the Worker): wipes every table, then
  writes a deterministic fake persona (4-day upper/lower split with top singles, deload week; 3-4 meals
  a day; morning weigh-ins trending down; wearable days; 3 supplements; two blood draws). All dates are
  relative to today in the demo time zone. Defaults America/New_York + imperial; change with
  `DEMO_TZ` / `DEMO_UNITS` (seed script) or `DEMO_DEFAULTS` (cron). `scripts/seed.mjs` only ever runs
  `wrangler d1 execute --local`.
- Hosted demo (later, John approves the public deploy): same; the hourly cron re-seeds once a day
  when `DEMO_MODE=1` (settings `demo_seeded_on` = today's date), never otherwise.

## Data (D1, metric units stored; display per `settings.units`)

Times: `TEXT` local `YYYY-MM-DDTHH:MM` in the user's time zone (`settings.timezone`, default `UTC`);
dates `YYYY-MM-DD`. Every logged row has `entry_id` (idempotency key, generated if absent; a retry
with the same `entry_id` returns the existing rows and writes nothing).

- `settings(key PK, value)`: timezone, units (`metric`|`imperial`), ingest_token_hash, ingest_token_created (export leaves out the hash).
- `meals(id, entry_id, logged_at, meal_type, description, kcal, protein_g, carbs_g, fat_g, fiber_g, sugar_g, sodium_mg, notes, created_at)`
- `goals(id, metric, target, since)` — metric in kcal/protein/carbs/fat/fiber/sugar/sodium/weight/steps/sleep; latest `since` <= day applies.
- `routines(id, name UNIQUE, notes)`; `routine_items(id, routine_id, ord, exercise, sets, rep_min, rep_max, target_kg, target_rpe, rest_s, notes, duration_s)` (duration_s added in migration 0003: timed items, plank 3 x 60 s)
- `workout_sets(id, entry_id, date, routine, exercise, set_no, set_type, weight_kg, reps, rpe, duration_s, distance_m, notes, created_at)`
- `body_readings(id, entry_id, measured_at, weight_kg, body_fat_pct, systolic, diastolic, pulse, source, created_at)` (created_at added in migration 0002; writers set it)
- `daily_metrics(date PK, steps, active_kcal, resting_hr, hrv_ms, sleep_h, deep_h, rem_h, light_h, awake_h, bed_time, wake_time, weight_kg, body_fat_pct, vo2max, source, updated_at)`
- `med_protocol(id, name, dose, unit, schedule, days, start, end, notes, stopped)`: several rows per medication over time;
  the row with start <= day <= end (no end = open) applies, latest start wins. `schedule` = times per day (empty = 1);
  `days` = empty (daily), weekdays `Mon,Wed,Fri`, or `every N days` (counted from the first day of the unbroken run of
  rows with the same days and no stop between, so a dose change keeps the cycle). dose 0 = paused. `stopped` = 1 on a
  row ended by a stop (migration 0004); a stopped plan that never started keeps one row with end = start - 1.
- `med_log(id, entry_id, taken_at, name, dose, unit, notes, created_at)` (created_at added in migration 0003)
- `bloodwork(id, entry_id, date, marker, value, value_text, unit, ref_low, ref_high, lab, grp, created_at)` (created_at
  added in migration 0003). One lab report = one entry_id over one row per marker; value_text as printed (`<5`), value
  its number.
- `ingest_log(id, received_at, source, records, error)`

## MCP tools (v1)

Server `instructions` explain units, time zone, idempotency and "the agent estimates macros".
All tools read/write D1 only. Weights accept `unit` (`kg`|`lb`), default from settings.

- Settings: `get_settings`, `set_settings`
- Nutrition: `log_meal`, `get_meals`, `get_nutrition_summary`, `set_goal`, `get_goals`
- Workouts: `create_routine` (upsert by name), `get_routines`, `delete_routine`, `log_workout`
  (many sets per call), `get_workouts`, `get_exercise_history` (best sets, last session per exercise)
- Body: `log_body_reading`, `get_body_readings`, `get_daily_metrics`
- Meds: `get_med_protocol`, `update_med_protocol`, `log_medication`, `get_med_log`
- Bloodwork: `log_bloodwork` (many markers per call), `get_bloodwork`
- Corrections: `update_entry`, `delete_entry` (by kind + entry_id). A workout entry holds many sets:
  `exercise` (+ `set_no`) narrows it to some sets; set fields (weight, reps, rpe, ...) change one set only.
  Sets moved to another date or renamed to another exercise get the next set numbers there.
  Kinds: meal, body_reading, workout, med_log, bloodwork. A bloodwork entry holds many markers: `marker` narrows it to
  one result; value_text and value stay in step (new text sets the number, a new number alone sets the text).
- Meds behaviour: a dose/schedule change starts a new protocol row from `start` (default today) and ends the row in
  effect the day before; the same change again is unchanged; `stop` ends open rows (last day = end, default yesterday,
  today when it started today), deletes rows planned after today and refuses an end before a row that already started;
  a stopped medication stays listed as stopped. A later call restarts it: a new open-ended row from start (end only when
  given), or the stopped row reopened when the restart falls inside it; a cancelled plan row (end = start - 1) is deleted.
  Bloodwork marker-name lookups bind at most 100 parameters per query (D1 limit). log_medication on a paused day logs with a warning. get_med_log adherence per day: due
  (times_per_day on scheduled days), taken, missed (past days), left (today); adherence_pct = taken / (taken + missed).
- Bloodwork markers match case-insensitively (dedupe, trend, latest) and keep their first-seen spelling; value_text
  numbers drop thousands separators (`1,234,567`).
- Bloodwork re-send: without entry_id, the exact same results for that date already stored are returned
  (already_logged), not written twice.

Duplicate guard: same meal/medication/workout/body reading content within 2 h without `entry_id` returns
`possible_duplicate` (nothing written) unless `force: true`. Workouts: only calls with 2+ sets are
checked; a single-set call is always the next set (set-by-set logging, e.g. 3 x 10 sent one set at a
time = sets 1, 2, 3). `set_no` counts per day + exercise and is computed inside the insert, so
concurrent calls never share a number.

## Wearable ingest

- Apple Health: Health Auto Export "REST API" automation JSON (`data.metrics[]` with `name`,
  `units`, `data[]`; also `data.workouts[]`). Map step_count, active_energy, resting_heart_rate,
  heart_rate_variability, sleep_analysis, weight_body_mass, body_fat_percentage, blood_pressure,
  vo2_max into `daily_metrics` / `body_readings`. Units converted. Unknown metrics ignored, counted.
- Health Connect: the JSON posted by `mcnaveen/health-connect-webhook` (verify its format from
  the repo source). Same mapping.
- Upsert by date (daily) or by source timestamp (readings); idempotent on resend. Body ≤ 5 MB.
- Fixtures under `checks/fixtures/` written from the published formats (no real data).

## Agent guidance (ships in repo)

- `skills/open-health/SKILL.md` (Agent Skills format): when to call which tool, estimating macros,
  confirming before deletes.
- `AGENTS.md`: same, for other agents; plus how to connect each client (Claude, ChatGPT, Cursor,
  Claude Code, Claude Desktop via URL).

## Dashboard (`/`)

Server-rendered HTML (src/dashboard.ts) + a few lines of inline JS (bloodwork marker trend), no build step.
`?range=today|7|30|90` (links). Left panel: Today list (weigh-in, lifts, meds, calories left), latest data per
source, MCP URL. Cards: Nutrition, Sleep & recovery, Lifts (today's or next routine, week volume, main-lift e1RM
per session), Weight + blood pressure, Meds (today, 7-day dots, adherence %), Bloodwork (latest per marker, tap for
trend). One `db.batch` per render (header `server-timing: d1;desc="1 batch, N statements"`); logic reused from the
tool modules. Next routine = what followed the latest run of routines last time; a training day = that weekday
trained in 2+ of the last 4 weeks. All stored text escaped.

## Console, settings, export (chunk 7)

- Owner pages share one header (src/layout.ts): brand, Dashboard | Console | Settings, sign out. Signed out -> `/signin?next=`
  (fixed list: console, settings) which returns there.
- `/console/rpc`: owner + same-origin, `application/json`, <= 64 KB, one message, only initialize,
  notifications/initialized, tools/list, tools/call; run in-process by the same MCP handler as `/mcp`.
- `/settings` posts (same-origin, form content types): save time zone + units; generate/rotate ingest token (shown once,
  SHA-256 stored). Demo: read-only (403). `/export`: JSON of every table (attachment), `?format=csv&table=` from a fixed list.

## Free-tier budget

Workers Free: 10 ms CPU per request, 50 subrequests. D1 via binding. Keep tool handlers to a few
queries (use `db.batch`). Ingest parses in one pass and writes with `db.batch`.
