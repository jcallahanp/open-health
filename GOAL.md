# Goal

An open-source version of John's health platform (health-mcp) that anyone can download and run.
They log meals (macros), workouts and body data by voice or chat with their own AI, and see it on
a dashboard. They bring their own keys and their own AI. John pays nothing per user.

Status: **brainstorm. Nothing is built.** Architecture and scope wait on John's answers (PLAN.md).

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

- Open source (license TBD, MIT suggested). Private until John says public.
- The server makes no LLM calls. The user's own agent estimates macros, so no AI key is needed.
- Simplest working code. No abstractions the plan does not need.
- Secrets never in the repo, logs or chat.

## Decisions

- 2026-12-04: repo `jcallahanp/open-health`, private. health-mcp is the reference, read-only.

## Open questions (for John)

See PLAN.md "Questions for John".
