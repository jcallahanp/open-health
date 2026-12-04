# Progress

**Now:** chunk 8 (wearable ingest).

## Waiting on John

- [x] Architecture, database, scope, wearables, license (2026-12-04).
- [ ] Later (chunk 11): hosted demo deploy + make repo public.

## Blocked

(none)

## Known issues (fix in chunk 10)

- Meds: a dose change dated before a planned stop reopens the stopped row; new row has no end and reply says "restarted" (src/meds.ts:221-226, :239). Should keep the planned stop (taper). Nits: change before first row says "restarted"; a later stop over an earlier planned stop returns already_stopped instead of moving it.

## Log

- 2026-12-04: repo created (private). Studied health-mcp. Wrote options (docs/options.md).
- 2026-12-04: John chose Option A, SQLite, full v1 scope, Apple Health + Health Connect, MIT; everything private; MCP + console are the demo centerpiece.
- 2026-12-04: John: run unattended, no permission between chunks. Wrote docs/DESIGN.md, chunked PLAN.md, loop in CLAUDE.md.
- 2026-12-04: chunk 1 built: Worker skeleton (D1 schema all tables, OAuth provider w/ passphrase /authorize, /signin session, LOCAL_NO_AUTH, DEMO_MODE, /healthz, /mcp get_settings/set_settings, npm run demo, checks/run.sh). `checks/run.sh 1`: 8/8 PASS (typecheck, noauth, metadata, oauth, session, bypass, demo, secrets).
- 2026-12-04: chunk 1 checker PASS (8/8 + manual demo, auth, rate limit). Follow-ups folded into chunk 2: frame-ancestors header, consent page shows redirect host, checks for rate limit + demo banner, tool errors as isError.
- 2026-12-04: chunk 2 built (resumed after reboot): log_meal, get_meals, get_nutrition_summary, set_goal, get_goals, log_body_reading, get_body_readings, get_daily_metrics, update_entry/delete_entry (KINDS registry), units, tz, entry_id idempotency, 2 h duplicate guard, bounds, isError; chunk 1 follow-ups (no-frame headers, consent shows redirect host, ratelimit + demo banner checks). `checks/run.sh 2`: 14/14 PASS; `checks/run.sh 1`: 9/9 PASS.
- 2026-12-04: chunk 2 checker PASS (14/14 + 9/9, manual agent run). Follow-up in chunk 3: calendar-valid date check (2026-02-30 accepted by set_goal/get_goals).
- 2026-12-04: chunk 3 built: create_routine/get_routines/delete_routine, log_workout (many sets, one entry_id, set_no continues per exercise per day, db.batch all-or-nothing), get_workouts (by date then exercise, identical consecutive sets merge only), get_exercise_history (Epley best, heaviest, warm-ups excluded), workout kind in update_entry/delete_entry (+ exercise/set_no selection), 2 h duplicate guard; calendar-date fix (`day` schema). `checks/run.sh 3`: 12/12 PASS; `all`: 34/34 PASS.
- 2026-12-04: chunk 3 fix (checker FAIL): single-set log_workout always the next set (dup guard only for 2+ sets); set_no computed inside the insert (race-safe); update_entry renumbers sets moved to another date/exercise; checks updated; flaky session tamper check fixed. `checks/run.sh all`: 33/33 PASS, 0 FAIL.
- 2026-12-04: chunk 3 checker FAIL (identical single sets needed force), fixed, recheck PASS. Follow-up in chunk 4: routine items get duration_s.
- 2026-12-04: chunk 4 built: get_med_protocol, update_med_protocol (dose change = new row, past keeps old dose; stop/restart; dose 0 paused; idempotent), log_medication (protocol dose default, 2 h dup guard, entry_id), get_med_log (per-day due/taken/missed, weekdays + every-N), log_bloodwork (many markers one entry_id, '<5' kept + parsed, flags, re-send found), get_bloodwork (latest + flag, trend), med_log/bloodwork in update_entry/delete_entry (+ marker), routine duration_s (migration 0003). `checks/run.sh 4`: 9/9 PASS; `all`: 44/44 PASS.
- 2026-12-04: chunk 4 fix (checker FAIL): restart after stop-today reopens the row (migration 0004 med_protocol.stopped); every-N cycle anchored at the unbroken run's start (new cycle after stop); stop on start day keeps a row ending today, stopped plan stays listed; backdated stop refuses to drop rows already in force; paused-day log warns; adherence ignores doses left today; labNumber thousands separators; markers case-insensitive with first-seen spelling. 7 new checks; `checks/run.sh all`: 51/51 PASS.
- 2026-12-04: chunk 4 recheck fix: restart of a plan stopped before it began = open-ended row from start, also on the plan's own start day (cancelled rows ignored and deleted); bloodwork marker lookup in chunks of 100 (150+ markers work); migration 0004 marks old stopped/cancelled rows stopped. 4 new checks (incl. migration4 via node:sqlite); `checks/run.sh all`: 52/52 PASS.
- 2026-12-04: chunk 4 checks 1 PASS (3 defects), fix, recheck FAIL (3), fix, third check: all PASS except one taper edge case -> Known issues; chunk 4 marked Done.
- 2026-12-04: chunk 5 built: src/demo-seed.js (plain JS, deterministic fake persona, 60 days ending today in America/New_York, imperial; every table; wipes first) + scripts/seed.mjs (local only, --remote refused; DEMO_TZ/DEMO_UNITS) used by npm run demo; demo cron re-seeds once a day when DEMO_MODE=1; package type module. `checks/run.sh 5`: 8/8 PASS; `all`: 59/59 PASS.
- 2026-12-04: chunk 5 checker PASS (fresh clone: install 35s, demo ready 17s). Seed follow-ups folded into chunk 6: morning events before wake time; demo must use its own persist dir; change values that match the health-mcp mockup.
- 2026-12-04: chunk 6 built: dashboard `/` (src/dashboard.ts: server-rendered, Today list + Nutrition, Sleep & recovery, Lifts, Weight + BP, Meds, Bloodwork with tap-for-trend; ?range=today|7|30|90; one D1 batch of 12 statements per render; helpers reused from tool modules; all text escaped); seed follow-ups (morning events after wake + hm rounding bug, demo own persist dir .wrangler/demo-state, values changed, quiet seed, --persist-to validated); scripts/shot.mjs; docs/screenshots/dashboard-1440.png + -390.png. `checks/run.sh 6`: 9/9 PASS; `all`: 67/67 PASS.
- 2026-12-04: chunk 6 checker fixes: weight line joined across days without a weigh-in (x by date); calorie bars by meaning (today grey, past day >5% over goal amber), sleep bars amber only under goal (no red); BP pill = AHA category (Normal/Elevated/Stage 1/Stage 2); lift change = best e1RM last 2 weeks vs first 2 weeks (labelled); capped set/reading/med-log queries keep the newest rows; bloodwork trend opens under the tapped tile's row; demo med plans start on the first seeded day (90-day adherence 85-90%). New checks dashboard_bp, dashboard_charts_*, dashboard_caps; screenshots re-taken. `checks/run.sh all`: 73/73 PASS.
- 2026-12-04: chunk 6 checker FAIL (weight line gaps, red last bar), fixed (fb32590, 73/73); orchestrator verified new screenshots; Done.
- 2026-12-04: chunk 7 built: `/console` + `/console/rpc` (src/console.ts, port of health-mcp: live tools/list with search + count, schema forms + raw JSON, exact JSON-RPC request/response, status + ms, in-memory history, 4 one-click example calls; RPC owner + same-origin + application/json + <=64 KB + 4 methods, in-process to the MCP handler); `/settings` (src/settings.ts: time zone select from Intl, units, ingest token generate/rotate shown once + SHA-256 stored, ingest URLs, Connect your AI for Claude/ChatGPT/Claude Code/Cursor, export links; same-origin posts; demo read-only); `/export` JSON of all 12 tables + CSV per table (fixed list; token hash left out); shared header src/layout.ts on /, /console, /settings; `/signin?next=`. Screenshots console/settings/dashboard 1440 + 390. `checks/run.sh 7`: all PASS; `all`: exit 0.
- 2026-12-04: chunk 7 checker: all Done-when PASS, security probes PASS; one defect (CSV '-' formula prefix) + nits folded into chunk 8.
