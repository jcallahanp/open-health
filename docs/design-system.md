# Design system: open-health

Started from the ui-audit skill's template (2026-12-05, after the UI audit of that day). Build mode follows it; audit
mode checks against it (it adds to the base checklist, never replaces it).

House style: **dark only** (no light mode, GOAL.md 2026-12-04), near-black ground, one coral accent (`--primary`),
Inter for text, monospace only for code, URLs and MCP tool names.

## Tokens

File: `TOKENS_CSS` in `src/layout.ts` (the only place a raw colour, size, gap or radius is written).
Only token values may appear in styles. Exceptions: `0`, `1px` hairlines, `2px`, `100%`, `auto`, SVG geometry in
viewBox units, and the favicon SVG (an image served on its own, it cannot read CSS variables).

Enforced: `bash checks/run.sh values` runs `checks/values.mjs` (vendored from the skill) with `--strict` on `src/`.

| Group | Tokens | Job |
|---|---|---|
| Ground | `--bg` page, `--panel` dashboard shell and console strip, `--side` side column and tab tracks, `--surface` cards, `--surface-2` inset blocks (fields, tiles, empty states), `--raised` secondary buttons and the selected tab | layers, darkest to lightest |
| Lines | `--line` hairlines, `--line-strong` field borders and chart baselines, `--track` empty meters, `--off` "off" marks | |
| Text | `--text`, `--text-2` (body copy on cards), `--muted` (captions, labels, units) | |
| Accent | `--primary` (+ `-hover`, `--on-primary`), `--link`, `--focus` | one accent: primary buttons, lift e1RM lines, the kcal meter |
| Meaning | `--ok`, `--warn`, `--bad`, `--err` (form errors), `--info` (+ `--info-text`), each with `-bg` and `-line` tints | status only, never decoration |
| Series | `--purple` (sleep), `--sand` (fiber), `--grey` (today so far), `--awake` | chart series that have no status meaning |
| Type | `--t-xs` 12 captions, notes, pills, axis labels · `--t-sm` 13 list rows, body copy in cards, tabs · `--t-md` 14 body, card titles, labels · `--t-lg` 18 brand, session name, tool name, lab values · `--t-fig-sm` 20 figures in rows of 3–4 · `--t-fig` 26 a card's lead figure · `--t-xl` 24–28 page title | one size per role |
| Space | `--s1` 4 · `--s2` 8 · `--s3` 12 · `--s4` 16 · `--s5` 20 · `--s6` 24 · `--s7` 32 · `--s8` 48 | gaps and padding |
| Radius | `--r-sm` 8 controls (buttons, fields, tabs) · `--r` 14 inset blocks (tiles, callouts, empty states) · `--r-lg` 22 cards and the shell · `--r-pill` pills and meters | |
| Layout | `--max` 1440, `--gutter` 16, `--tap` 44 (every control), `--measure` 75ch | |

## Grid

- Pages: `.wrap` (max `--max`, gutter `--gutter`). Settings is one column (max 800 px): its cards differ too much in
  height for two. The console keeps a 330 px tool list + fluid detail.
- Dashboard: a 280 px side column + a 12-column grid. Cards span 4, 8 or 12 columns and sit in rows whose cards share
  top and bottom edges (CSS grid stretch): Nutrition 8 + Sleep 4, Lifts 8 + Meds 4, Weight 4 + Bloodwork 8. Under
  1180 px every card spans 12.
- Phones (≤ 900 px): one column in this order: page title and range tabs, Today, the cards, Latest data, Connect.
- A brand-new account (nothing logged) gets a full-width "Start here: connect your AI" card first.

## Components (each kind of content has exactly one; all in `BASE_CSS`, `src/layout.ts`)

| Content | Component | Notes |
|---|---|---|
| Page title + summary | `.pt` + `.sub` | one per page |
| Any section | `.card` with `.hd` (`.ct` title in `--text` 14/600, `.note` on the right, sentence case) | |
| Caption, key, footnote | `.k` | 12 px muted, one size |
| Body copy in a card | `.txt` | 13 px, max `--measure` |
| Headline number | `.st` > `.k` label, `.v` figure, `.s` sub | `.v` 26 px; in rows of 3–4 (`.r3`, `.r4`) 20 px; unit wraps below a long number, never shrinks it |
| Progress | `.bar` meter, colour from a `k-` class | |
| Chart | `<figure class="chart k-…">`: caption + key on top, the SVG, top and bottom scale values on the right, first and last date below | bars from a zero baseline; a day with nothing logged is a gap, a logged 0 a mark on the baseline; colours only via `k-` classes |
| Status | `.pill` `ok` / `warn` / `bad` / `info` / `off` / `crisis` (filled) | text says the status; colour adds to it |
| Nothing to show | `.empty` | one boxed style, full sentences with a full stop |
| List row | `.list li` with `.lt` time, `.ln` name (`.clamp` 2 lines + title for long names), `.lv` / `.lp` values | the value shrinks and wraps between its parts (no-break spaces inside "405 lb × 5"), the name keeps a `min(9em, 40%)` floor so it never splits mid-word; short values beside a pill (meds) stay on one line |
| Form field | `input`, `select`, `textarea` (min `--tap`), `.f` label wrapper, `.fe` field or form error in `--err` | |
| Notice | `.callout` `info` / `warn` / `ok` / `bad` | time zone prompt, new token, rotate confirm, write warning, errors |
| Value to copy | `.val` + `.cp` (`copyVal()`, `COPY_JS`) | URLs, tokens, headers |
| Trust decision | `.kv` labelled rows (consent: app name, where access goes, what it can do) | then Allow (primary) and Deny (secondary) |
| Action | `.btn` primary, `.btn.sec` secondary (every Cancel), `.btn.sm` small | at most one primary per card |
| Disclosure | `summary` with the turning chevron | |

## Data and charts (G7)

- Lift change: each session's top set (best e1RM); first 2 weeks of sessions in the period vs the last 2 weeks; shown
  only when both windows hold 2+ sessions whose top sets fall in the same rep range (1-3, 4-6, 7-12, 13+), else "–"
  with a footnote.
- Set counts: only sets that were done (reps ≥ 1, or a timed / distance set); warm-ups never. "×" is the only times sign.
- Blood pressure: AHA adult categories, including Hypertensive crisis (> 180 and/or > 120), named under the reading.

## Voice

Plain words, sentence case, no AI-writing tells (checklist G6). Name things; don't announce them.

## Core tasks (for checklist G11)

1. Connect an AI app (the MCP URL) so it can log for you.
2. See today at a glance: weigh-in, lifts, meds, calories left.
3. Check a trend: weight, lifts, sleep, a lab marker, with its scale and dates.
4. Try every tool in the console and see what it did (written, not written, error).
