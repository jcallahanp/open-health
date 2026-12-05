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
| `/authorize` page | owner | Shows the app name, the redirect host and the access as labelled rows; Allow needs `OWNER_PASSPHRASE`, Deny (same-origin POST, no passphrase) redirects to the client with `error=access_denied` and its `state` |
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
  once in `/settings` with a rotate button. Generate/rotate is POST-redirect-GET: the 303 carries the token in a one-time
  HttpOnly `__Host-oh_token_flash` cookie (2 min) that the next GET shows and clears, so a reload never regenerates it.
  Rotating an existing token needs a confirm step (`confirm=1`); without it the POST changes nothing.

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
with the same `entry_id` returns the existing rows and writes nothing). Agents leave `entry_id` out on a first send, so
the duplicate guard (same content within 2 hours, `possible_duplicate`) can catch a re-send, and pass the returned id only
to retry that same call.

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
- `ingest_log(id, received_at, source, records, error, ignored)` (ignored added in migration 0005)
- `ingest_samples(source, kind, key, date, value, start_ms, end_ms)` (migrations 0005, 0006, 0007, 0008): wearable records behind the daily sums/averages; see Wearable ingest.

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
  A call dated inside a stopped row (on or before its last day) follows one rule, by what it gives: dose/schedule/notes
  without end keeps the stop (taper): the new row ends on that day with stopped = 1, reply `changed` (same values again:
  `unchanged`; dated on the last day: a one-day row); only name/start, or an end, reopens the row (`restarted`). A row added before the first row is `created`. A stop with a later end
  over a planned stop (last day today or later) moves it (`stop moved`); a stop already past stays `already_stopped`.
  A reply on a stopped row (`unchanged` or a taper `changed`) carries `message`: the stop date and how to cancel it (name
  only, plus start when the row starts later) or, for a past stop, how to restart (name + start = first day back).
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

## Wearable ingest (chunk 8, src/ingest.ts)

`POST /ingest/apple-health` and `POST /ingest/health-connect`.

- Auth: the ingest token as `Authorization: Bearer <token>` (preferred); `?token=` only for apps without a header field
  (URLs end up in logs). SHA-256 of the given token compared with `settings.ingest_token_hash` in constant time; missing,
  wrong or rotated-away token 401. Failed attempts per IP: KV counter (written only on a failure), 30 per 10 min, then 429.
  Demo mode: 403 (read-only demo). Not POST: 405. Body > 5 MB: 413. Not JSON / not an object (HAE: no `data`): 400.
- Every request past the token check gets one `ingest_log` row (received_at UTC, source, records, ignored, error).
- Local dates and times in `settings.timezone`. Times converted from the payload's offset. Exception: HAE entries at
  exactly 00:00:00 are day (or hour) buckets HAE grouped on the phone's calendar and keep their written date.
- Daily values (`daily_metrics`): steps and active kcal are sums, resting HR, HRV and VO2 max averages over the day's vendor
  records. Both apps send only what is new since their last sync, so each vendor record is kept in `ingest_samples`
  (migration 0005; `start_ms`/`end_ms` span columns in 0006) and the touched days are rebuilt from all their records.
  Only the columns the payload carries are written (`COALESCE`), so a hand-typed value is replaced only by a vendor value
  that is present. `daily_metrics.source` = last writer. A day whose last record of a metric was replaced (e.g. by a
  day total dated another day) is cleared for that metric, not left stale. Keying rules (migration 0007 re-keys older
  rows, 0008 rebuilds the daily totals from the re-keyed rows); general rule: every sample is identified by (source,
  metric, start, end), except day aggregates (by the vendor-local date as sent) and sleep (by night); the newer export
  wins; a day's total never exceeds what non-overlapping samples allow.
  - Every vendor sample is identified by (source, kind, start, end) in epoch ms, parsed from the payload's offset, so
    the same sample sent with `Z`, a local offset or after a phone time zone change is one sample. An instant has
    start = end. Stored `key` = `<start_ms>:<end_ms>`; exception: an HC raw record (`metadata.id`) is `id:<id>` (an edit
    is resent with the same id, possibly with other times). The newer export wins for an identical key.
  - Day aggregates are keyed by the vendor-local calendar date as sent, so a resend for the same date after a phone
    time zone change (another midnight instant) replaces the day. HAE: a metric whose entries are all at 00:00:00 as
    written is day buckets, key `day:<date>`; a date sent as a day bucket replaces that date's timed rows of the metric
    and timed samples replace its day bucket (changing the time grouping never counts a day twice). HC "Daily" totals
    (no `metadata.id`, longer than 15 min, inside one phone day and touching its midnight; phone day = the date and
    offset as written, or for `Z` times the payload's `timezone`): key `day:<date>@<zone>:<start>:<end>`, dated by that
    date (not the owner's local date of the start). A payload's complete total for a date (starting at that date's
    midnight in its zone) first replaces stored totals for that date in another zone; a partial one (an export's oldest
    day starts at the app's 48 h window start, mid-day) replaces another zone's total of that date only when it covers
    it (or both are partial and it is larger), else it is dropped and the fuller total stays; totals of two different dates never replace or merge (each is its phone day's own total, even
    when a zone change makes the spans overlap by a few hours). Totals of one date in one zone follow the span rules
    below. Known limit: without a payload `timezone`, a DST-change day's two partial totals (offsets differ) count as
    different zones and the later replaces the earlier.
  - HC steps / active kcal (raw records, 1/5/15-min buckets, "Daily" totals alike; a day's total starts at local
    midnight or at the app's 48 h window start, issue #72): dated by the local date of the start. A new span N against
    each stored (or earlier in the payload) span E of the same kind and source: N covers E (or equals it) -> E is
    replaced; E covers N -> N is dropped (already counted, e.g. a 5-min bucket inside a stored 15-min one); disjoint ->
    both kept; partial overlap -> one row over both spans with the larger value (the overlap is unknown; exact when
    nothing was walked after the earlier sync). A raw record first replaces its own id. So stored spans never overlap
    and a day's sum never exceeds what non-overlapping samples allow. HC raw records stored before migration 0007 have
    no times: they stay counted, are replaced when their id is resent, and a full-day total for their date replaces them. The guide recommends 15-min buckets with "Count
    overlapping apps once" (HC aggregate, phone + watch counted once).
  - HC resting HR / HRV / VO2 max and all HAE metrics: instants, upserted by key (newer wins). HAE keys leave out the
    source (its text can change between exports, "iPhone" -> "Apple Watch|iPhone", for the same value); several records
    at one timestamp in one export are different sources: summed (steps, active kcal) or averaged (HR, HRV, VO2). The
    guide recommends date range "Default" (yesterday + today, sent in full each time). HAE sends no end time; day
    buckets are told apart from hour buckets by every entry of the metric being at 00:00 (an hourly export always has
    other hours). Every HAE metric sample (day or hour bucket) is dated by the phone's date as written, not the owner's
    time zone, so a day's buckets stay on one date after a phone time zone change.
  - Skipped (counted in `ignored.skipped`): times before 2000-01-01 or more than 24 h in the future; an HC span longer
    than 36 h (not a day's total; skipped rather than split, since how it spreads over days is unknown); end before start.
  - Payload names (metric, type, sleep stage) are looked up in Maps: `constructor`, `__proto__` etc. are unknown names.
- Sleep: one night per date (the local wake date): sleep_h = deep + rem + light (+ unstaged asleep), awake_h, bed/wake
  time. Overlapping segments count once: each moment goes to the strongest stage covering it (awake > deep > rem >
  light > asleep > in bed), so a night never exceeds its wall-clock span. The night replaces the stored one when it is
  the same night (same bed time) or longer, so a nap never overwrites it. HAE unsummarized segments are kept in
  `ingest_samples` (kind `sleep_<stage>`, key `<start>:<end>`). A payload is authoritative for the nights it covers
  (its runs: segments with gaps under 2 h): every stored segment overlapping a run is deleted whole, so a re-staged
  night replaces the old staging and a night that moved (23:00-07:00 resent as 22:30-06:30) keeps no old edge; that
  night then replaces the stored night for its date even when shorter. Its nights are rebuilt from its segments plus
  the stored ones within 12 h that it does not overlap, so a night sent in two syncs is merged by time and keeps the
  earlier bed time. HC sends whole
  sessions; HAE summarized sends whole nights.
- Body size: read as a stream with a byte counter; past 5 MB the read is cancelled and 413 returned (also without
  content-length, e.g. chunked).
- Body readings: weight (lb -> kg; kg; g), body fat %, BP as `body_readings` with source `apple_health` | `health_connect`,
  one row per source and local minute (entry_id `ingest:<source>:<measured_at>`, partial unique index), so weight + body
  fat at the same minute are one row and a resend updates instead of adding. The day's latest reading also sets
  `daily_metrics.weight_kg` / `body_fat_pct`.
- Out-of-range or incomplete records (BP without diastolic, no qty, bad time) are skipped; unknown metrics/types counted and
  ignored (reply `ignored.unknown`). Not used in v1: heart rate series, workouts / exercise, distance, nutrition, HC `deleted`.
- Writes: one atomic `db.batch` (counts as one D1 query); lists bound as one JSON parameter each and expanded with
  `json_each` (D1: 100 bound params per statement), at most 2,000 rows per statement. Unit conversions: kJ / 4.184 = kcal,
  lb x 0.45359237 = kg, sleep `min` / 60 = h.
- The dashboard's "Latest data" lists the last successful push per source (ingest_log) and the newest daily row / reading.

Formats (verified 2026-12-04; fixtures in `checks/fixtures/ingest/` are fake values in these shapes):

- Apple Health, Health Auto Export "REST API" automation, JSON. Sources: HAE help center
  <https://help.healthyapps.dev/en/health-auto-export/export-format> (+ `/health-metrics`, `/workouts`,
  `/automations/rest-api`; the GitHub wiki page "API Export - JSON Format" now points there), and the vendor's own
  receiver <https://github.com/HealthyApps/health-auto-export-server> (`server/src/models/MetricName.ts`, `Metric.ts`,
  commit d0f3a78). Verified: `{"data": {"metrics": [{"name", "units", "data": [{"date", "qty", "source"}]}],
  "workouts": [...]}}`, dates `yyyy-MM-dd HH:mm:ss Z` (`2024-02-06 14:30:00 -0800`); names `step_count` (count),
  `active_energy` (kcal; kJ when the phone uses kilojoules), `resting_heart_rate`, `heart_rate_variability`,
  `weight_body_mass`, `body_fat_percentage`, `vo2max` (vendor server; `vo2_max` also accepted), `blood_pressure`
  (`systolic`, `diastolic`, mmHg), `heart_rate` (`Min`/`Avg`/`Max`), `sleep_analysis` (units `hr`): summarized =
  `totalSleep`, `asleep`, `core`, `deep`, `rem`, `awake`, `inBed`, `sleepStart`, `sleepEnd`, `inBedStart`, `inBedEnd`;
  not summarized = one segment per entry with `startDate`/`endDate` and `value` Awake | Asleep | In Bed | Core | REM | Deep
  | Unspecified. Custom headers (key/value) on the automation; "Batch Requests" splits large exports.
  Not verified (no source showed them): the exact units strings for weight (`lb`/`kg` assumed; other units skipped),
  HRV (`ms`) and VO2 max. Apple HRV is SDNN, Health Connect HRV is RMSSD: both stored as `hrv_ms`.
- Android Health Connect, HC Webhook app (mcnaveen/health-connect-webhook), JSON POST. Sources: `docs/webhook.md` and
  `app/src/main/java/com/hcwebhook/app/SyncManager.kt` (`buildJsonPayload`), `HealthConnectManager.kt`, `PayloadTime.kt`
  at commit 9348ec5; stage numbers from androidx `SleepSessionRecord.kt`. Verified: root `timestamp`, `app_version`,
  `timezone` + one array per type (omitted when empty); times ISO-8601 with `Z` or an offset; `steps` {count, start_time,
  end_time}, `active_calories` {calories (kcal), ...}, `resting_heart_rate` {bpm, time}, `heart_rate_variability`
  {rmssd_millis, time} or bucket {avg, min, max, rmssd_millis}, `vo2_max` {ml_per_kg_per_min, time}, `weight`
  {kilograms, time}, `body_fat` {percentage, time}, `blood_pressure` {systolic, diastolic, time}, `sleep`
  {session_end_time, duration_seconds, stages: [{stage, start_time, end_time, duration_seconds}]}; raw records carry
  `metadata.id` (edits resent with the same id), buckets do not. `stage` is the androidx constant as text: 0 unknown,
  1 awake, 2 sleeping, 3 out of bed, 4 light, 5 deep, 6 rem, 7 awake in bed (names also accepted). Auth: custom headers
  per webhook; no built-in signature.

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

Since the 2026-12-05 UI audit (docs/design-system.md): cards sit in grid rows that share edges (Nutrition + Sleep,
Lifts + Meds, Weight + Bloodwork); on phones the page title and range tabs come first, then Today, the cards, Latest
data and Connect; a brand-new account gets a "Start here: connect your AI" card first. Every chart shows its top and
bottom scale values and its first and last date; a day with nothing logged is a gap, a logged 0 a mark on the baseline.
- Lift change (main lifts): each session's top set (best e1RM); the first 2 weeks of sessions in the period against the
  last 2 weeks; shown only when both windows have 2+ sessions whose top sets are in the same rep range (1-3, 4-6, 7-12,
  13+), as the best e1RM of that range, late minus early; else "–" with a footnote.
- Set counts (Today list, logged session, week volume): only sets that were done (reps >= 1, or a timed / distance set),
  never warm-ups. Set text uses "×" (also in the tools' `text` / `summary` fields).
- Blood pressure category (AHA, adults): Normal < 120 and < 80; Elevated 120-129 and < 80; Stage 1 130-139 or 80-89;
  Stage 2 >= 140 or >= 90; Hypertensive crisis > 180 and/or > 120.
- Demo seed: deload weeks keep an easy single (~90%, RPE 6.5) and skipped sessions fall only on Fridays, so each main
  lift has heavy singles in both 2-week windows.

## Console, settings, export (chunk 7)

- Owner pages share one header (src/layout.ts): brand, Dashboard | Console | Settings, sign out. Signed out -> `/signin?next=`
  (fixed list: console, settings) which returns there.
- `/console/rpc`: owner + same-origin, `application/json`, <= 64 KB, one message, only initialize,
  notifications/initialized, tools/list, tools/call; run in-process by the same MCP handler as `/mcp`.
- `/settings` posts (same-origin, form content types): save time zone + units; generate/rotate ingest token (shown once,
  SHA-256 stored, PRG + one-time flash, rotate confirmed). Demo: read-only (403).
- UI: dark only. Design system: docs/design-system.md. `src/layout.ts` holds the tokens (colour, type, spacing, radius;
  checked by `checks/values.mjs --strict`) and every shared component (card, caption, figure, chart, pill, empty state,
  list row, field, callout, copy value, consent rows), plus `topbar`, `simplePage` for sign-in/consent/sign-out and
  `errorPage` for HTML 4xx. The console's result pill reports what the tool did (Logged, Not written: possible
  duplicate, Tool error), the HTTP status second. Console write examples only fill the form outside
  demo mode; required fields are checked in the page before sending. `/export`: JSON of every table (attachment), `?format=csv&table=` from a fixed list.

## Free-tier budget

Workers Free: 10 ms CPU per request, 50 subrequests. D1 via binding. Keep tool handlers to a few
queries (use `db.batch`). Ingest parses in one pass and writes with `db.batch`.
