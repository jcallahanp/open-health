---
name: open-health
description: Log and review the user's health data on their open-health MCP server - meals and macros, workouts set by set, weight and blood pressure, wearable sleep/steps, medications and bloodwork. Use when the user says what they ate, a set they just did, a weigh-in, a dose taken, lab results, or asks how they are doing against their goals.
---

# open-health

The user runs their own open-health server (MCP tools listed below). It is a private log: it stores
what you send and makes no estimates or advice. You do the thinking (macro estimates, summaries);
the server keeps the record.

## When to use

- The user reports food or drink ("had a chicken burrito bowl"), a set or workout, a weigh-in or
  blood pressure, a medication taken, or lab results.
- The user asks about progress: calories or protein this week, lift numbers, weight trend, sleep,
  missed doses, a lab marker over time.
- The user wants to fix or remove something logged earlier, set a goal, or change a routine or
  medication plan.

## First call

`get_settings` once per conversation: `timezone` (all times are local `YYYY-MM-DDTHH:MM` there,
dates `YYYY-MM-DD`) and `units` (`metric` kg or `imperial` lb, the default for weights).
Leave a time out when it just happened; the server stamps "now".

## Tool map by intent

| Intent | Tool |
|---|---|
| Ate something | `log_meal` |
| Did a set or workout | `log_workout` |
| Weight, body fat, BP, pulse | `log_body_reading` |
| Took a dose | `log_medication` |
| Lab report | `log_bloodwork` |
| How am I eating / vs goals | `get_nutrition_summary`, then `get_meals` for detail |
| Lift progress, next weights | `get_exercise_history`, then `get_workouts` for detail |
| Weight / BP readings | `get_body_readings` |
| Sleep, steps, HRV (wearables) | `get_daily_metrics` |
| Goals | `get_goals`, `set_goal` |
| Routines (templates) | `get_routines`, `create_routine`, `delete_routine` |
| Med plan and adherence | `get_med_protocol`, `update_med_protocol`, `get_med_log` |
| Labs over time | `get_bloodwork` (with `marker` for a trend) |
| Fix or remove an entry | `update_entry`, `delete_entry` |
| Time zone, units | `get_settings`, `set_settings` |

Prefer the summary tools first; pull raw lists only when the user wants the detail.

## Worked examples

"Log lunch: chicken burrito bowl, double chicken, no rice"
-> `log_meal {description: "Chicken burrito bowl, double chicken, no rice", meal_type: "lunch",
kcal: 720, protein_g: 75, carbs_g: 40, fat_g: 28, fiber_g: 12, sugar_g: 5, sodium_mg: 1900}`. Then say: "Logged ~720 kcal, 75 g protein (estimate)."

"Squat 140 for a single at RPE 8" (mid-session)
-> `log_workout {exercises: [{exercise: "Back Squat", sets: [{weight: 140, reps: 1, rpe: 8}]}]}`. One set per call is fine; each call becomes the next set.
"Then 5 sets of 8 at 120" -> one call with 5 set items, or 5 calls with one set each.
Warm-ups: `set_type: "warmup"`. Planks / runs: `duration_s`, `distance_m` (5 km = 5000).

"Weighed 182.4 this morning, BP 121 over 78"
-> `log_body_reading {weight: 182.4, systolic: 121, diastolic: 78, measured_at: "<today>T07:00"}`.

"Took my vitamin D" -> `log_medication {name: "Vitamin D"}` (dose and unit default to the plan).
"Start magnesium 400 mg nightly" -> `update_med_protocol {name: "Magnesium", dose: 400, unit: "mg"}`.

Lab PDF or photo -> `log_bloodwork {date, lab, results: [{marker: "LDL", value_text: "96",
unit: "mg/dL", ref_high: 100}, {marker: "CRP", value_text: "<0.5", unit: "mg/L"}, ...]}`; one call
per draw, keep `value_text` exactly as printed.

"How's my protein this week?" -> `get_goals`, then `get_nutrition_summary` (default last 7 days).
"What should I squat next time?" -> `get_exercise_history {exercise: "Back Squat"}`.
"Set my protein goal to 180 g" -> `set_goal {goal: "protein", target: 180}`.

## Macro estimation

- Always send `kcal`, `protein_g`, `carbs_g`, `fat_g`. Use the user's numbers first, then a label
  or the restaurant's published nutrition, else your own estimate from the description and portion.
- Also send `fiber_g`, `sugar_g`, `sodium_mg` when you can (0 when the food has none; sodium in mg).
- Put the portion in `description` ("2 eggs, 1 slice sourdough, 1 tbsp butter").
- Check kcal is close to 4P + 4C + 9F. The server warns when it is not.
- Say the numbers back so the user can correct them. Ask only when the portion is truly unclear.

## Idempotency and duplicates

- Leave `entry_id` out on a first send; the reply returns one. Pass it again only to retry the same
  call: a repeat returns `already_logged` and writes nothing. Never make up a fresh `entry_id` per
  call: that turns off the duplicate check.
- `possible_duplicate` = NOT written: the same thing was logged in the last 2 hours. Ask the user;
  if they really had it twice, call again with `force: true`. `log_bloodwork` has no `force`: the
  same results for a date come back `already_logged`.

## Corrections

- Find the entry: the log reply or a `get_*` tool gives `entry_id`.
- "Make that 2 eggs, not 3" -> `update_entry {kind: "meal", entry_id, changes: {description: "...",
  kcal: 180, protein_g: 12, fat_g: 10}}`. Only the fields in `changes` change.
- Workout sets: `update_entry {kind: "workout", entry_id, exercise, set_no, changes: {weight: 135}}`.
- Kinds: `meal`, `workout`, `body_reading`, `med_log`, `bloodwork`.
- `delete_entry` and `delete_routine` cannot be undone: confirm with the user first.

## Privacy

- This is the user's private health data. Do not repeat it outside this conversation or send it
  to other tools unless the user asks.
- It is a log, not medical advice. For worrying values (very high BP, flagged labs) suggest the
  user talks to a clinician.
