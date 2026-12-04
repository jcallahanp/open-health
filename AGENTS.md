# AGENTS.md: using open-health from any AI agent

open-health is a private health log behind one MCP endpoint (`<your URL>/mcp`, Streamable HTTP,
OAuth 2.1 with dynamic client registration; you sign in with the owner's passphrase). It stores
meals and macros, workouts set by set, body readings, wearable daily metrics, medications and
bloodwork. It makes no LLM calls: your agent does the estimating, the server keeps the record.

The same guidance ships three ways: the MCP `instructions` every client receives on connect
(`src/index.ts`), the Claude skill [`skills/open-health/SKILL.md`](skills/open-health/SKILL.md),
and this file for every other agent.

## Guidance for agents

1. **Settings first.** Call `get_settings` once: `timezone` (all times are local
   `YYYY-MM-DDTHH:MM` there, dates `YYYY-MM-DD`) and `units` (`metric` or `imperial`, the default
   for weights). Leave a time out when the thing just happened; the server stamps "now".
2. **Duplicates and retries.** Leave `entry_id` out on a first send of any `log_*` call; the reply
   returns one. Pass that `entry_id` again only to retry the same call: the repeat returns
   `already_logged` and writes nothing. Never make up a fresh `entry_id` per call: that turns off the
   server's duplicate check. `possible_duplicate` means nothing was written: ask the user, and call
   again with `force: true` only if it really happened twice (`log_meal`, `log_body_reading`,
   `log_medication`, `log_workout`). `log_bloodwork` has no `force`: the same results for a date are
   one entry and come back `already_logged`.
3. **Estimate macros yourself.** `log_meal` needs `kcal`, `protein_g`, `carbs_g`, `fat_g`. Use the
   user's numbers, then a label or published nutrition, else estimate from the description and
   portion. Add `fiber_g`, `sugar_g`, `sodium_mg` (milligrams) when you can. Tell the user the estimate.
4. **Log sets as they happen.** `log_workout` with a single set is fine and becomes the next set
   (set numbers continue per exercise per day). Warm-ups: `set_type: "warmup"`. Timed or cardio sets:
   `duration_s`, `distance_m`.
5. **Corrections.** `update_entry` / `delete_entry` by `kind` (`meal`, `workout`, `body_reading`,
   `med_log`, `bloodwork`) and `entry_id`, which every log reply and `get_*` tool returns.
   **Confirm with the user before `delete_entry` or `delete_routine`**: there is no undo.
6. **Summaries before raw lists.** `get_nutrition_summary` (days vs goals), `get_exercise_history`
   (best e1RM, last session), `get_med_log` (adherence), `get_bloodwork` with `marker` (trend). Use
   `get_meals`, `get_workouts`, `get_body_readings` only for detail.
7. **Privacy.** It is the user's health data: do not pass it to other tools or services unless asked.
   It is a log, not medical advice.

### Intent -> tool

| User says | Call |
|---|---|
| "Had oatmeal with blueberries for breakfast" | `log_meal` (macros estimated by you) |
| "Bench 185 x 5" | `log_workout` with one set |
| "Weighed 82.1 kg" / "BP 124/80" | `log_body_reading` |
| "Took my metformin" | `log_medication` (dose defaults to the plan) |
| A lab report | `log_bloodwork`, one call per draw, `value_text` as printed |
| "How's my protein this week?" | `get_goals`, `get_nutrition_summary` |
| "What should I squat next?" | `get_exercise_history` |
| "How did I sleep?" | `get_daily_metrics` |
| "That was 2 eggs, not 3" | `update_entry` |

Example: "log lunch: chicken bowl" ->

```json
{"name": "log_meal", "arguments": {"description": "Chicken bowl: chicken, rice, beans, salsa",
 "meal_type": "lunch", "kcal": 650, "protein_g": 45, "carbs_g": 70, "fat_g": 18,
 "fiber_g": 10, "sugar_g": 4, "sodium_mg": 1200}}
```

## Connect a client

Your MCP URL is `https://<your-worker>.workers.dev/mcp` once deployed, or `http://localhost:8787/mcp`
for `npm run demo` (no sign-in in demo mode). The `/settings` page of your instance shows the URL.
Remote clients that run in a vendor's cloud (claude.ai, ChatGPT) need the public URL; they cannot
reach localhost.

Checked against the linked docs on 2026-12-04. Menus change; follow the vendor link if a step differs.

### Claude (claude.ai, Desktop, mobile)

- Customize (or Settings) -> Connectors -> **Add custom connector** -> paste the MCP URL -> sign in
  with your passphrase when asked. Free plans allow one custom connector; Team/Enterprise owners add
  it under Organization settings -> Connectors.
- Claude Desktop uses the same connector list (your Claude account).
- Mobile apps use connectors added on the web. Using it in mobile voice mode: NOT VERIFIED.
- Docs: <https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp>

### Claude Code

```sh
claude mcp add --transport http open-health https://<your-worker>.workers.dev/mcp
```

Then run `/mcp` inside Claude Code and sign in in the browser (over SSH: `claude mcp login open-health`).
Add `--scope user` to use it in every project. For the local demo:
`claude mcp add --transport http open-health http://localhost:8787/mcp`.
To load the skill, copy `skills/open-health` into `~/.claude/skills/`.
Docs: <https://code.claude.com/docs/en/mcp>

### ChatGPT

- Web only. Add a custom MCP server (Settings -> Apps / Connectors, with Developer mode on in older
  versions; newer versions add it directly), paste the MCP URL, choose OAuth.
- Full read/write MCP is limited by plan (Business, Enterprise, Edu; Pro is read-only at the time of
  writing). The exact menu wording: NOT VERIFIED against the live UI.
- Docs: <https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta>

### Cursor

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{"mcpServers": {"open-health": {"url": "https://<your-worker>.workers.dev/mcp"}}}
```

Cursor runs the OAuth sign-in when it first connects. Docs: <https://cursor.com/docs/context/mcp>
(at the time of writing this redirected to a renamed docs site; the file format above was confirmed there).

### Other clients (stdio only)

Bridge with [mcp-remote](https://github.com/geelen/mcp-remote), which runs the OAuth sign-in in your browser:

```json
{"mcpServers": {"open-health": {"command": "npx", "args": ["mcp-remote", "https://<your-worker>.workers.dev/mcp"]}}}
```
