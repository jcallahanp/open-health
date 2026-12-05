# Plan

Decisions: GOAL.md. Design: docs/DESIGN.md. Options study (2026-12-04): `docs/options.md`.

## Chunks

| # | Chunk | Done when | Status |
|---|-------|-----------|--------|
| 0 | Decisions | GOAL.md Decisions complete | Done |
| 1 | Skeleton: package, wrangler.jsonc (D1, OAUTH_KV, cron), D1 migration with every table in DESIGN, OAuth provider with passphrase `/authorize`, `/signin` session, `LOCAL_NO_AUTH`, `/healthz`, `/mcp` with `get_settings`/`set_settings`, `npm run demo` (migrate + seed placeholder + dev), `.dev.vars.example`, `checks/run.sh` | `checks/run.sh 1` PASS: typecheck; `/mcp` 401 without token; OAuth metadata has `registration_endpoint`; wrong passphrase refused, right one grants (scripted OAuth flow with curl); localhost bypass works, non-localhost Host gets 401; `npm run demo` starts and `/healthz` says demo; secrets scan clean | Done |
| 2 | Nutrition + body tools: log_meal, get_meals, get_nutrition_summary, set_goal, get_goals, log_body_reading, get_body_readings, get_daily_metrics, update_entry/delete_entry for these kinds; units + time zone; duplicate guard | `checks/run.sh 2` PASS: tools/list exact; round trip per tool; retry with same entry_id adds nothing; lb/kg conversion; duplicate guard | Done |
| 3 | Workout tools: create_routine, get_routines, delete_routine, log_workout, get_workouts, get_exercise_history; corrections for workouts | `checks/run.sh 3` PASS: round trips with mixed sets (warm-up, top single, back-offs, timed); history picks best set; idempotent | Done |
| 4 | Meds + bloodwork tools: get_med_protocol, update_med_protocol, log_medication, get_med_log, log_bloodwork, get_bloodwork; corrections | `checks/run.sh 4` PASS: round trips; dose change starts a new protocol row; `<5` value text kept | Done (1 known issue, see PROGRESS) |
| 5 | Seed data: realistic fake 60 days for every table (scripts/seed) used by `npm run demo` | demo DB has rows in every table; dates relative to today; no real data | Done |
| 6 | Dashboard `/` (port health-mcp look, generic): Today, nutrition vs goals, lifts, weight, sleep/recovery, meds, bloodwork; range toggle; mobile + desktop | `checks/run.sh 6` PASS: signed-out redirect; demo renders every card; screenshots 1440 and 390 reviewed by checker | Done |
| 7 | Web MCP console `/console` (port health-mcp) + `/settings` (time zone, units, ingest token, export) + `/export` | console lists all tools and runs a read and a write end to end; same-origin enforced; export returns every table | Done |
| 8 | Wearable ingest: Apple Health (HAE JSON) + Health Connect webhook; fixtures; ingest_log | fixtures land in daily_metrics/body_readings; resend idempotent; bad token 401; oversize 413 | Done (known issues, see PROGRESS) |
| 8b | UI audit (ui-audit skill): report in docs/ui-audit/, fix Blocker/Major, re-run | ship gate: no Blocker/Major open, every screen at phone + desktop, dark only (no light mode, John 2026-12-04) | Done |
| 9 | Agent guidance: MCP `instructions`, `skills/open-health/SKILL.md`, `AGENTS.md`; README with connect steps per client, deploy button, architecture diagram, screenshots | checker (fresh agent) follows README from a clean clone to a running demo and connects Claude Code to local `/mcp` and logs a meal | Done |
| 10a | Known issues: docs/dup-guard guidance, demo friction, meds taper | each known issue has a failing-then-passing check; `all` PASS | Done |
| 10b | Known issues: ingest time-zone change, moved re-staged night, migration 0007 recompute | same | Done |
| 10c | Release prep: full `checks/run.sh all`, secrets/personal-data audit of history, GitHub Actions CI (typecheck + offline checks, no API key) | all PASS; audit clean; CI green | Done |
| 11 | **John:** approve hosted demo deploy (public URL) and making the repo public | John says yes | Waiting on John later |
