# Progress

**Now:** chunk 2 (nutrition + body tools). Builder was stopped mid-work for a VM reboot (2026-12-04); its uncommitted changes are left in the working tree. On resume: start a new chunk 2 builder told to review and continue that work (or reset it if broken), using the same brief. Runs unattended per CLAUDE.md loop.

## Waiting on John

- [x] Architecture, database, scope, wearables, license (2026-12-04).
- [ ] Later (chunk 11): hosted demo deploy + make repo public.

## Blocked

(none)

## Log

- 2026-12-04: repo created (private). Studied health-mcp. Wrote options (docs/options.md).
- 2026-12-04: John chose Option A, SQLite, full v1 scope, Apple Health + Health Connect, MIT; everything private; MCP + console are the demo centerpiece.
- 2026-12-04: John: run unattended, no permission between chunks. Wrote docs/DESIGN.md, chunked PLAN.md, loop in CLAUDE.md.
- 2026-12-04: chunk 1 built: Worker skeleton (D1 schema all tables, OAuth provider w/ passphrase /authorize, /signin session, LOCAL_NO_AUTH, DEMO_MODE, /healthz, /mcp get_settings/set_settings, npm run demo, checks/run.sh). `checks/run.sh 1`: 8/8 PASS (typecheck, noauth, metadata, oauth, session, bypass, demo, secrets).
- 2026-12-04: chunk 1 checker PASS (8/8 + manual demo, auth, rate limit). Follow-ups folded into chunk 2: frame-ancestors header, consent page shows redirect host, checks for rate limit + demo banner, tool errors as isError.
