# Architecture options (2026-12-04 study)

Brainstorm, 2026-12-04. **John chose Option A, SQLite, full v1 scope, Apple Health + Health Connect** (GOAL.md Decisions).

## What health-mcp is today (reference)

- Cloudflare Worker, ~7,000 lines TS. MCP over Streamable HTTP, OAuth 2.1 (GitHub sign-in, one user).
- Notion is the database (11 data sources). KV for tokens and cursors.
- ~25 tools: meals, workouts (programs/blocks/swaps), meds, bloodwork, goals, daily metrics.
- Hourly cron syncs WHOOP + Withings (John's own developer apps).
- Dashboards: private `/` and `/public`; web MCP console.
- Hard parts for a stranger: Notion setup, GitHub OAuth app, WHOOP/Withings developer apps,
  wrangler secrets by hand. Roughly 1-2 hours of setup.

## Fixed in every option

- **Any agent:** standard remote MCP (Streamable HTTP + OAuth with dynamic client registration).
  Works with Claude (web, desktop, mobile voice), ChatGPT connectors, Cursor, Claude Code, etc.
  Also a stdio mode for local clients.
- **Agent guidance ships in the repo:** MCP server `instructions` + prompts (any client),
  `skills/open-health/SKILL.md` (Claude / Agent Skills), `AGENTS.md`.
- **Bring your own keys:** no LLM key at all (agent estimates macros). Wearable keys only if the
  user turns a wearable on.
- **Auth:** one owner passphrase set at setup. Built-in OAuth page asks for it. No GitHub OAuth app.
- **Data:** SQLite. Export to CSV/JSON. (Notion becomes optional or dropped; question 1.)
- **Wearables:** one generic `/ingest` endpoint with a per-user token:
  - Apple Health via the iOS app Health Auto Export (REST API automation; user pays ~$2/mo or $25
    once). Covers Apple Watch, Oura, Garmin, WHOOP, Withings via Apple Health.
  - Android Health Connect via an open-source webhook app (e.g. health-connect-webhook).
  - Optional direct WHOOP + Withings sync (port from health-mcp; user registers own dev apps).
- **MCP server is the core.** Remote MCP + stdio, plus the web MCP console to demo it.
- **Dashboard:** port the health-mcp dashboard, generic. Private to the owner like everything else; no public view.

## Option A: one-click Cloudflare (recommended)

- Same stack as health-mcp: Worker + D1 (SQLite) + KV + cron.
- "Deploy to Cloudflare" button creates D1/KV and asks for the passphrase. Repo must be public.
- Local demo: `npm install && npm run demo` runs the same Worker on the laptop with a local
  SQLite file and fake sample data. No account.
- Phone/voice: works at once (public HTTPS URL on workers.dev).
- Cost: user $0 (Workers free tier). John $0; hosted demo = a free Worker with fake data.
- Setup for a stranger: ~5 min (Cloudflare account, button, passphrase, paste URL into AI app).
- Risk: free tier limits (10 ms CPU, 50 subrequests per run) shape the sync; to verify.
- Reuse: most of health-mcp ports directly; Notion layer is replaced by SQL.

## Option B: Docker self-host

- Node + Hono + SQLite file in a volume. `docker compose up`.
- Local demo: same command, sample data.
- Phone/voice: needs a public HTTPS URL (Cloudflare Tunnel / Tailscale Funnel). Extra step.
- Wearable sync only while the box runs (home server or ~$5/mo VPS, user pays).
- Cost: John $0.
- Setup: ~10 min if Docker is installed, +15 min for a tunnel.
- Reuse: tools/dashboard port; runtime glue rewritten for Node.

## Option C: local only

- `npx open-health`: stdio MCP + localhost dashboard + SQLite in the home folder.
- Works with Claude Desktop, Claude Code, Cursor. No phone, no voice from mobile, no background sync
  (only Apple/Android push would need a public URL anyway).
- Cost: $0. Setup: ~2 min. Weakest match to "log by voice".

## Rejected

- Hosted multi-user service with Postgres (~$20/mo): John would hold strangers' health data, needs
  accounts, abuse handling, privacy policy; per-user costs grow. Against "bring your own".

## Recommendation

Option A, written so the same app also runs on Node later (Hono on both), which gives Option B for
people who refuse Cloudflare. The local `npm run demo` covers the recruiter case.

## Questions for John (answered 2026-12-04)

1. Database: SQLite (D1).
2. v1 scope: meals, workouts, body + wearables, meds + bloodwork.
3. Wearables: Apple Health + Android Health Connect.
4. Architecture: A.

## Phases (draft, after answers)

| # | Phase | Done when |
|---|-------|-----------|
| 0 | Decisions recorded | Done 2026-12-04 |
| 1 | Skeleton: Worker, D1 schema, passphrase OAuth, `npm run demo` with fake data | `/mcp` 401 without token; demo starts with one command |
| 2 | Tools ported to SQL (meals, workouts, body, meds, bloodwork) | round-trip checks pass |
| 3 | Dashboard + web MCP console ported | demo shows sample data; console lists and runs every tool |
| 4 | `/ingest`: Apple Health (HAE JSON) + Health Connect webhook | fixture payloads land in daily metrics |
| 5 | Skills, AGENTS.md, README, deploy button, stranger test | a fresh agent follows README to a working deploy |
| 6 | Public release | John says go |
