# Goal

An open-source version of John's health platform (health-mcp) that anyone can download and run.
They log meals (macros), workouts and body data by voice or chat with their own AI, and see it on
a dashboard. They bring their own keys and their own AI. John pays nothing per user.

Status: **decisions made 2026-12-04. Nothing is built yet.**

## Why

1. **Showcase:** a recruiter clones it, runs one command, and sees a working dashboard and MCP server.
2. **Useful:** a stranger can self-host it in minutes and log health data from any MCP agent.
3. **Free to John:** no per-user cost; at most a fixed ~$20/month for a hosted demo.

## Personas (definition of done, draft)

1. I am a recruiter. I clone the repo and run one command. I see a dashboard with sample data and can
   call the MCP tools from Claude Desktop or Claude Code. I never need an account or a key.
2. I am a stranger. I click one deploy button (or run Docker), set one passphrase, add the URL to my
   AI app, and say "log lunch: chicken bowl". It lands in my database and on my dashboard.
3. I use ChatGPT, Cursor, Gemini or another MCP client, not Claude. It works the same.
4. I wear an Apple Watch, an Oura ring, a Garmin, WHOOP or nothing. My daily metrics still arrive,
   or I can log by hand.
5. I am an outsider. I cannot read or write anyone's data.

## Changes from health-mcp

- No Claude Duet, Grok or WHOOP assumptions. Any MCP client; wearables optional.
- No John-specific values (GitHub user, Notion ids, time zone, domain, program names).
- No personal data in the repo; sample data is fake.
- Skills and agent instructions ship in the repo.

## Constraints

- Open source, MIT. Repo private until John says public.
- The server makes no LLM calls. The user's own agent estimates macros, so no AI key is needed.
- Simplest working code. No abstractions the plan does not need.
- Secrets never in the repo, logs or chat.

## Decisions

- 2026-12-04: repo `jcallahanp/open-health`, private. health-mcp is the reference, read-only.
- 2026-12-04: architecture = PLAN.md Option A: Cloudflare Worker + D1 + KV + cron, "Deploy to
  Cloudflare" button, local `npm run demo` with fake data. Cost to John and users $0.
- 2026-12-04: database = SQLite (D1). No Notion. CSV/JSON export.
- 2026-12-04: v1 scope = meals/macros, workouts, body + wearable metrics, meds + bloodwork.
- 2026-12-04: v1 wearables = Apple Health (Health Auto Export app) and Android Health Connect
  (open-source webhook app), both through one `/ingest` endpoint. No direct WHOOP/Withings in v1.
  John (Galaxy) tests Health Connect; Apple Health is tested with fixture payloads.

- 2026-12-04: privacy model: everything is private to the owner. No public view, no per-field
  redaction. The dashboard, console and MCP all sit behind the owner's sign-in. (health-mcp's
  public view and redactions were John's personal setup, not the default.) The only open instance
  is the demo, which holds fake data.
- 2026-12-04: license MIT.
- 2026-12-04: the MCP server is the core of the product and the thing to demonstrate. Ship the
  web MCP console (port of health-mcp `/console`): live tool list, a form per tool, real JSON-RPC
  request/response. In `npm run demo` and the hosted demo it runs against fake data.
- 2026-12-04 (chunk 2): `body_readings` gets `created_at` (migration 0002) so the 2-hour duplicate
  guard works for body readings like the other logged tables. docs/DESIGN.md updated.

- 2026-12-04 (chunk 3): update_entry/delete_entry take optional `exercise` and `set_no` for kind `workout`
  (one entry = many sets), so a single set can be fixed or removed. docs/DESIGN.md updated.
- 2026-12-04 (chunk 3 fix): workout duplicate guard only for calls with 2+ sets; a single-set call is
  always the next set (set-by-set logging). set_no computed in the insert (race-safe); update_entry
  renumbers sets moved to another date or exercise. docs/DESIGN.md updated.

- 2026-12-04 (chunk 4): migration 0003 adds `created_at` to med_log and bloodwork (duplicate guard, re-send lookup)
  and `duration_s` to routine_items. med_protocol `schedule` = times per day, `days` = weekdays or `every N days`.
  update_entry/delete_entry take `marker` for kind `bloodwork`. Medication duplicate window: taken within 2 h.
  docs/DESIGN.md updated.

- 2026-12-04 (chunk 4 fix): migration 0004 adds med_protocol `stopped` (a restart can reopen a stopped row; every-N
  cycle anchored at the start of the unbroken run, new cycle after a stop). A stop never deletes rows that already
  started. docs/DESIGN.md updated.

- 2026-12-04 (chunk 6): the demo keeps its own local database (`.wrangler/demo-state`) so `npm run demo` never
  wipes the `npm run dev` one. Dashboard range toggle is plain links (`?range=`), one D1 batch per render.
  docs/DESIGN.md updated.

- 2026-12-04 (chunk 8 recheck): a wearable sample is identified by (source, kind, start, end) in epoch ms (HC raw
  records by their id); HC step/energy spans never overlap once stored (cover replaces, inside dropped, partial merged);
  a sleep export replaces stored segments over the stretch it covers, overlapping stages count once. Migration 0007
  re-keys old rows. docs/DESIGN.md updated.

- 2026-12-04 (chunk 7): owner pages share one header (brand, Dashboard | Console | Settings, sign out; src/layout.ts).
  settings gains `ingest_token_created` (shown, never the token); `/export` leaves out `ingest_token_hash`.
  `/signin?next=console|settings` returns there (fixed list). docs/DESIGN.md updated.
- 2026-12-04 (chunk 8): wearable ingest keeps each vendor record in `ingest_samples` (migration 0005) and rebuilds the
  day's sums/averages from them (both apps send only new records, so a resend or edit must not double count); wearable
  body readings are one row per source and minute (partial unique index on `ingest:` entry_ids); `ingest_log.ignored`;
  failed ingest tokens rate-limited 30 per 10 min per IP; demo ingest 403. docs/DESIGN.md updated.
- 2026-12-04: chunk 8 checker fixes: ingest keying rules (docs/DESIGN.md "Wearable ingest"): HC daily totals keyed by
  local day with their span (migration 0006 `start_ms`/`end_ms`; cover -> replace, disjoint -> add, overlap -> larger),
  HAE samples keyed by timestamp without source (latest export authoritative), HAE sleep segments stored and nights
  rebuilt by time; body streamed with a 5 MB cap. Guide: HAE date range Default; HC steps/active calories 15-min buckets
  with "Count overlapping apps once".
- 2026-12-04: dark-only UI. No light mode (John).
- 2026-12-04 (chunk 8b): UI audit fixes. Ingest token via POST-redirect-GET with a one-time flash cookie; rotate needs a
  confirm step. Shared tokens/components in `src/layout.ts`. Console write examples do not run on a real instance until
  Run is pressed. docs/DESIGN.md updated.
- 2026-12-04 (chunk 10a): entry_id contract: agents omit entry_id on a first send and reuse the returned one only to
  retry the same call (a fresh id per call turned off the duplicate guard). A dose change before a planned stop keeps the
  stop (taper); a later stop end moves a planned stop.
- 2026-12-04: hosted demo address: a free `*.workers.dev` dev URL for now. John's own health-mcp stays on its own domain, untouched. A custom domain for open-health may come later (John decides).
- 2026-12-04: ingest keying (chunk 10b): every sample by (source, metric, start, end), except day aggregates (by the
  vendor-local date as sent, so a phone time zone change replaces a day instead of adding to it) and sleep (by night:
  a new export replaces every stored segment it overlaps); newer export wins; migration 0008 rebuilds stored daily totals.
- 2026-12-05: John approved: hosted demo deployed to https://open-health-demo.jcallahanp.workers.dev (DEMO_MODE=1, own D1 + KV, config in gitignored wrangler.demo.jsonc); repo made public; history left as is.
- 2026-12-05 (UI audit fixes): design system in docs/design-system.md; type, spacing and radius tokens join the colour
  tokens in src/layout.ts, every shared component is defined once there, and `checks/values.mjs --strict` (vendored)
  runs in checks/run.sh. Dashboard lift change compares like with like (2+ sessions per 2-week window, same rep range,
  else "–"); set counts skip 0-rep rows; "×" in set text (tool output too); AHA "Hypertensive crisis" category; consent
  page has labelled rows and a Deny button (error=access_denied); settings is one column; the demo seed keeps an easy
  single in deload weeks. docs/DESIGN.md updated.

## Open questions

- None blocking.
