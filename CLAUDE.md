# How to work in this repo

**Goal:** an open-source, bring-your-own-keys version of John's health platform that anyone can run.
Details in `GOAL.md`; the plan in `PLAN.md`; state in `PROGRESS.md`.

Talk to John briefly (he reads on his phone): bottom line first, short bullets. Ask only questions
that block a decision, with AskUserQuestion, recommendation first.

## Session start

1. Read `GOAL.md`, `PLAN.md`, `PROGRESS.md`.
2. Say what is next and what waits on John. Then continue.

## Rules

- `~/projects/health-mcp` is the reference. Read it; never edit it; never copy `.dev.vars`, ids,
  domains or any personal data from it.
- Simplest working solution. No abstractions a phase does not need.
- No secrets and no personal health data in the repo. Sample data is fake.
- All state lives in the repo. Update `PROGRESS.md` after each step.
- New decisions go in GOAL.md Decisions with the date. Never delete history.
- The repo stays private until John says public. John merges every pull request.
