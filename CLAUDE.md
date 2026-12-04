# How to work in this repo

**Goal:** an open-source, bring-your-own-keys version of John's health platform that anyone can run.
Why and decisions: `GOAL.md`. Design: `docs/DESIGN.md`. Chunks: `PLAN.md`. State: `PROGRESS.md`.

John reads on his phone: bottom line first, short bullets. **Do not ask permission between chunks.**
Stop only for a major architecture decision, spending money, or anything public (public deploy,
making the repo public). Ask with AskUserQuestion, recommendation first; `notify` his phone.

## Session start

1. Read `PROGRESS.md`, then `PLAN.md`. Read `GOAL.md` and `docs/DESIGN.md` when needed.
2. Continue the loop at the first chunk not Done.

## The loop (the main session is the orchestrator and writes no product code)

1. Take the next chunk in `PLAN.md`.
2. **Builder:** one fresh subagent. Brief: GOAL.md, docs/DESIGN.md, CLAUDE.md, its chunk row.
   It builds, adds the chunk's checks to `checks/run.sh`, runs `bash checks/run.sh <chunk>` until
   PASS, commits on `main`, and appends one log line to PROGRESS.md.
3. **Checker:** a different fresh subagent. Brief: the chunk's "Done when" only. It runs the checks,
   tries the feature like a user (start the demo, call the tool, open the page), reads the diff for
   secrets or personal data, and reports PASS or FAIL with evidence. It never edits code.
4. **PASS:** push, mark Done in PLAN.md and PROGRESS.md, next chunk.
5. **FAIL:** one new builder gets the checker's report. A second FAIL: write it under "Blocked" in
   PROGRESS.md, `notify` John, move on to any chunk that does not depend on it.
6. One builder at a time (16 GB RAM shared with other sessions; one `wrangler dev` at a time).

## Rules

- `~/projects/health-mcp` is the reference. Read it; never edit it; never copy `.dev.vars`, ids,
  domains, names or personal data from it.
- Simplest working solution. No abstractions a chunk does not need. Change only what the chunk names.
- No secrets and no personal health data in the repo. Sample data is fake.
- All state lives in the repo. Never rely on chat history.
- A design change goes in GOAL.md Decisions with the date and in docs/DESIGN.md.
- Never deploy, never make anything public, never spend money without John's yes.
