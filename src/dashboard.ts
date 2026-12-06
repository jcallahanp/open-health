// Owner dashboard at "/": server-rendered HTML, a little inline JS (bloodwork marker trend), no build step.
// One D1 batch per render (all statements in one round trip); the numbers reuse the tool modules' logic
// (goalsOn, dueOn/inEffect/anchorOf, flagOf, epley/setText). Every stored text is escaped with esc().
import { esc, noFrame, noStore } from "./auth";
import { BASE_CSS, COPY_JS, FAVICON_LINK, TOKENS_CSS, TOPBAR_CSS, TZ_CSS, copyVal, topbar, tzPrompt } from "./layout";
import { flagOf, labNumber } from "./bloodwork";
import { anchorOf, byName, dueOn, inEffect, lc } from "./meds";
import { goalsOn, type GoalRow } from "./nutrition";
import { addDays, fromKg, localTime, round } from "./util";
import { epley, setText } from "./workouts";

type Row = Record<string, any>;
type U = "kg" | "lb";
const RANGES: [string, string][] = [["today", "Today"], ["7", "7 days"], ["30", "30 days"], ["90", "90 days"]];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// --- Small formatting helpers ---

const e = (x: unknown) => esc(String(x ?? ""));
const num = (v: number | null | undefined, p = 0) =>
	v == null || !Number.isFinite(v) ? "–" : v.toLocaleString("en-US", { minimumFractionDigits: p, maximumFractionDigits: p });
// Up to p decimals (5 g, 2,000 IU, 2.5 mg).
const numx = (v: number | null | undefined, p = 2) => (v == null || !Number.isFinite(v) ? "–" : v.toLocaleString("en-US", { maximumFractionDigits: p }));
const signed = (v: number, p = 0) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${num(Math.abs(v), p)}`;
const wd = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = Mon
const short = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const longDate = (d: string) =>
	`${["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][wd(d)]}, ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const nums = (a: unknown[]) => a.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
const dur = (h: number | null) => (h == null ? "–" : `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, "0")}m`);

// --- Chart component ---
// Every chart is a <figure class="chart k-…">: caption and key on top, the SVG, the top and bottom values of its scale
// on the right, the first and last date under it. Colours come from the figure's k- class (tokens), never from the SVG.

// Axis bounds rounded outward to a 1-2-5 step, so the labelled top and bottom are round numbers.
function niceBounds(lo: number, hi: number) {
	if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
	const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
	const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
	return { lo: Math.floor(lo / step + 1e-9) * step, hi: Math.ceil(hi / step - 1e-9) * step, dp: step >= 1 ? 0 : step >= 0.1 ? 1 : 2 };
}
type Axis = { cap: string; k: string; x: [string, string]; unit?: string };
function figure(svg: string, a: Axis, hi: string, lo: string) {
	return `<figure class="chart ${a.k}">${a.cap ? `<figcaption class="k">${a.cap}</figcaption>` : ""}${svg}<div class="ya num" aria-hidden="true"><span>${hi}${a.unit ? ` ${e(a.unit)}` : ""}</span><span>${lo}</span></div><div class="xa num" aria-hidden="true"><span>${e(a.x[0])}</span><span>${e(a.x[1])}</span></div></figure>`;
}

// A line over a series, x by index (one per day for day series). Nulls break the line, unless join: then the line
// runs straight from one value to the next across them. band = shaded reference range; goal = dashed line.
// minSpan: the smallest value range the axis shows (a 0.6 lb wobble does not fill the chart).
// Fewer than 2 values: no chart (""); the caller shows a short note instead.
function spark(vals: (number | null)[], o: Axis & { label: string; h?: number; band?: [number | null, number | null]; goal?: number | null; join?: boolean; minSpan?: number }) {
	const W = 300, H = o.h ?? 56, v = nums(vals);
	if (v.length < 2) return "";
	const extra = nums([o.band?.[0], o.band?.[1], o.goal]);
	let lo0 = Math.min(...v, ...extra), hi0 = Math.max(...v, ...extra);
	if (o.minSpan && hi0 - lo0 < o.minSpan) { const m = (hi0 + lo0) / 2; lo0 = m - o.minSpan / 2; hi0 = m + o.minSpan / 2; }
	const { lo, hi, dp } = niceBounds(lo0, hi0);
	const y = (x: number) => round(H - ((x - lo) / (hi - lo)) * H, 1);
	const x = (i: number) => round(vals.length > 1 ? (i * W) / (vals.length - 1) : W / 2, 1);
	const segs: string[][] = [[]];
	vals.forEach((val, i) => {
		if (val == null) { if (!o.join && segs[segs.length - 1].length) segs.push([]); return; }
		segs[segs.length - 1].push(`${x(i)},${y(val)}`);
	});
	const lines = segs.filter((s) => s.length).map((s) => (s.length === 1 ? `${s[0]} ${Number(s[0].split(",")[0]) + 3},${s[0].split(",")[1]}` : s.join(" ")))
		.map((p) => `<polyline class="ln" points="${p}" vector-effect="non-scaling-stroke"/>`).join("");
	let band = "";
	if (o.band && (o.band[0] != null || o.band[1] != null)) {
		const top = o.band[1] != null ? y(o.band[1]) : 0, bot = o.band[0] != null ? y(o.band[0]) : H;
		band = `<rect class="band" x="0" y="${Math.max(0, top)}" width="${W}" height="${Math.max(0, Math.min(H, bot) - Math.max(0, top))}"/>`;
	}
	const goal = o.goal != null ? `<line class="gl" x1="0" x2="${W}" y1="${y(o.goal)}" y2="${y(o.goal)}" vector-effect="non-scaling-stroke"/>` : "";
	const svg = `<svg class="ch" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px" role="img" aria-label="${e(o.label)}, from ${e(num(lo, dp))} to ${e(num(hi, dp))}">${band}${goal}${lines}</svg>`;
	return figure(svg, o, num(hi, dp), num(lo, dp));
}

// One bar per day from a zero baseline; goals (per day, may step) as a dashed line. fill(value, index) picks a bar's
// k- class (default: the figure's colour). A day with nothing logged has no bar (a gap); a logged 0 is a short mark on
// the baseline, so the two never look alike. No value above 0: no chart (""); the caller shows a short note instead.
function bars(vals: (number | null)[], o: Axis & { label: string; goals?: (number | null)[]; h?: number; fill?: (v: number, i: number) => string }) {
	const W = 300, H = o.h ?? 64, n = vals.length;
	if (!nums(vals).some((v) => v > 0)) return "";
	const { hi: max, dp } = niceBounds(0, Math.max(1, ...nums(vals), ...nums(o.goals ?? [])));
	const bw = W / n, gap = Math.min(4, bw * 0.25);
	const rects = vals.map((v, i) => {
		const x0 = round(i * bw + gap / 2, 1), w = round(bw - gap, 1);
		if (v == null) return `<rect class="gap" x="${x0}" y="${H}" width="${w}" height="0"/>`;
		if (v <= 0) return `<rect class="gap" x="${x0}" y="${H}" width="${w}" height="0"/><line class="zero" x1="${x0}" x2="${round(x0 + w, 1)}" y1="${H - 1}" y2="${H - 1}" vector-effect="non-scaling-stroke"/>`;
		const h = Math.max(2, (v / max) * H);
		return `<rect x="${x0}" y="${round(H - h, 1)}" width="${w}" height="${round(h, 1)}" rx="2"${o.fill ? ` class="${o.fill(v, i)}"` : ""}/>`;
	}).join("");
	let goal = "";
	if (o.goals?.some((g) => g != null)) {
		const pts = o.goals.map((g, i) => (g == null ? null : `${round(i * bw, 1)},${round(H - (g / max) * H, 1)} ${round((i + 1) * bw, 1)},${round(H - (g / max) * H, 1)}`));
		goal = pts.filter(Boolean).length ? `<polyline class="gl" points="${pts.filter(Boolean).join(" ")}" vector-effect="non-scaling-stroke"/>` : "";
	}
	const base = `<line class="base" x1="0" x2="${W}" y1="${H}" y2="${H}" vector-effect="non-scaling-stroke"/>`;
	const svg = `<svg class="ch" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px" role="img" aria-label="${e(o.label)}, scale 0 to ${e(num(max, dp))}">${rects}${base}${goal}</svg>`;
	return figure(svg, o, num(max, dp), "0");
}
// The key words for a bar chart's gaps and zero marks, only when the chart has them.
const gapKey = (vals: (number | null)[]) =>
	`${vals.some((v) => v == null) ? " · gap = nothing logged" : ""}${vals.some((v) => v === 0) ? " · mark on the line = 0 logged" : ""}`;

const meter = (v: number | null, goal: number | null, k: string) => {
	const pct = v != null && goal ? Math.min(100, (v / goal) * 100) : 0;
	return `<span class="bar ${k}"><span style="width:${round(pct, 1)}%"></span></span>`;
};
const pill = (text: string, kind: "ok" | "warn" | "bad" | "info" | "off" | "crisis") => `<span class="pill ${kind}">${e(text)}</span>`;
// Key figure: large (the card's lead figure) by default; rows of 3-4 (.r3/.r4) use the small size (CSS).
const stat = (k: string, v: string, unit = "", sub = "") =>
	`<div class="st"><div class="k">${e(k)}</div><div class="v num"><span class="n">${v}</span>${unit ? `<small>${e(unit)}</small>` : ""}</div>${sub ? `<div class="s num">${sub}</div>` : ""}</div>`;
// A list value wraps only between its parts ("5 sets · top 405 lb × 5 @ RPE 8.5"): no break inside "405 lb × 5" or "@ RPE 8.5".
const keep = (t: string) => e(t).replace(/(\d) (?=[a-zA-Z%]+\b)|(×|@|RPE) (?=\d|RPE)|(\S) (?=×)/g, (m, a, b, c) => `${a ?? b ?? c}\u00a0`);
const empty = (t: string) => `<div class="empty">${e(t)}</div>`;
const cap1 = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const card = (id: string, cls: string, title: string, note: string, body: string) =>
	`<section class="card ${cls}" id="${id}" data-card="${id}" aria-labelledby="${id}-h"><div class="hd"><h2 class="ct" id="${id}-h">${e(title)}</h2><span class="note">${cap1(note)}</span></div>${body}</section>`;

// --- Data ---

// Everything the page needs, in one D1 batch. Dated tables are read from `since` (UTC date minus the longest window and
// a margin), which covers the local dates in any time zone; the rest is filtered in JS once the time zone is known.
async function load(env: Env, days: number) {
	const since = addDays(new Date().toISOString().slice(0, 10), -(days + 9));
	const p = (sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args);
	const stmts = [
		p("SELECT key, value FROM settings WHERE key IN ('timezone', 'units')"),
		p("SELECT id, metric, target, since FROM goals ORDER BY since, id"),
		p("SELECT substr(logged_at, 1, 10) AS d, COUNT(*) AS meals, SUM(kcal) AS kcal, SUM(protein_g) AS protein_g, SUM(carbs_g) AS carbs_g, SUM(fat_g) AS fat_g, SUM(fiber_g) AS fiber_g FROM meals WHERE logged_at >= ? GROUP BY d", since),
		p("SELECT logged_at, meal_type, description, kcal, protein_g FROM meals WHERE logged_at >= ? ORDER BY logged_at, id", addDays(since, days + 7)),
		p("SELECT date, routine, exercise, set_no, set_type, weight_kg, reps, rpe, duration_s, distance_m FROM workout_sets WHERE date >= ? ORDER BY date DESC, id DESC LIMIT 20000", since),
		p("SELECT id, name FROM routines ORDER BY name"),
		p("SELECT routine_id, ord, exercise, sets, rep_min, rep_max, target_kg, target_rpe, duration_s FROM routine_items ORDER BY routine_id, ord"),
		p("SELECT measured_at, weight_kg, body_fat_pct, systolic, diastolic, source FROM body_readings WHERE measured_at >= ? ORDER BY measured_at DESC, id DESC LIMIT 20000", since),
		p("SELECT date, steps, resting_hr, hrv_ms, sleep_h, deep_h, rem_h, light_h, awake_h, bed_time, wake_time, weight_kg, body_fat_pct, source FROM daily_metrics WHERE date >= ? ORDER BY date", since),
		p("SELECT * FROM med_protocol ORDER BY lower(name), start, id"),
		p("SELECT taken_at, name FROM med_log WHERE taken_at >= ? ORDER BY taken_at DESC, id DESC LIMIT 20000", since),
		p("SELECT id, date, marker, value, value_text, unit, ref_low, ref_high, grp FROM bloodwork ORDER BY date, id LIMIT 5000"),
		p("SELECT source, MAX(received_at) AS at FROM ingest_log WHERE error IS NULL GROUP BY source"),
	];
	const r = (await env.DB.batch<Row>(stmts)).map((x) => x.results);
	// Capped lists are read newest first (a cap drops the oldest rows), then put back in date order.
	for (const i of [4, 7, 10]) r[i].reverse();
	const s = Object.fromEntries(r[0].map((x) => [x.key, x.value]));
	return {
		statements: stmts.length,
		timezone: (s.timezone as string) || "UTC", tzUnset: !s.timezone, units: (s.units as string) === "imperial" ? "imperial" : "metric",
		goals: r[1] as GoalRow[], mealDays: r[2], meals: r[3], sets: r[4], routines: r[5], items: r[6], body: r[7], daily: r[8],
		protocol: r[9], medlog: r[10], labs: r[11], pushes: r[12],
	};
}
type Data = Awaited<ReturnType<typeof load>>;

// --- Page ---

export async function dashboard(env: Env, url: URL, o: { demo: boolean; signOut: boolean }) {
	const range = RANGES.some(([k]) => k === url.searchParams.get("range")) ? url.searchParams.get("range")! : "today";
	const n = range === "today" ? 7 : Number(range);
	const D = await load(env, Math.max(n, 30));
	const now = localTime(D.timezone), today = now.slice(0, 10);
	const u: U = D.units === "imperial" ? "lb" : "kg";
	const clock = (t: string | null | undefined) => {
		if (!t) return "–";
		const h = Number(t.slice(0, 2)), m = t.slice(3, 5);
		return u === "lb" ? `${h % 12 || 12}:${m} ${h < 12 ? "am" : "pm"}` : `${t.slice(0, 2)}:${m}`;
	};
	const dates = Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));
	const W = { n, range, isToday: range === "today", dates, start: dates[0], note: range === "today" ? "today · last 7 days" : `last ${n} days` };
	const ctx = { D, today, now, u, clock, W };

	const parts = {
		today: todayList(ctx),
		nutrition: nutrition(ctx),
		sleep: sleep(ctx),
		lifts: lifts(ctx),
		weight: weight(ctx),
		meds: meds(ctx),
		labs: bloodwork(ctx),
	};
	const hour = Number(now.slice(11, 13));
	const greet = hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
	const nav = RANGES.map(([k, label]) => `<a href="/?range=${k}"${k === range ? ' aria-current="page"' : ""}>${label}</a>`).join("");
	const sources = lastData(ctx);
	const mcp = `${url.origin}/mcp`;
	// A brand-new account: the one step that makes the app useful comes first, as a full-width card.
	const blank = ![D.mealDays, D.sets, D.routines, D.body, D.daily, D.protocol, D.medlog, D.labs].some((x) => x.length);
	const first = blank ? `<section class="card s12 first" id="start" aria-labelledby="start-h"><div class="hd"><h2 class="ct" id="start-h">Start here: connect your AI</h2><span class="note">Nothing logged yet</span></div>
<p class="txt">Your AI app logs meals, workouts, meds and lab results here for you. Add this MCP URL as a custom connector in Claude, ChatGPT or another MCP app, sign in with your passphrase, then say "log lunch: chicken bowl".</p>
${copyVal(mcp)}<div><a class="btn sec" href="/settings#connect">Steps for each app</a></div></section>` : "";

	// Grid rows whose cards share top and bottom edges: Nutrition + Sleep, Lifts + Meds, Weight + Bloodwork.
	// Phones (one column): page head and range tabs first, then Today, the cards, Latest data and Connect last.
	const body = `${topbar("dashboard", o)}
<div class="dash">${D.tzUnset && !o.demo ? `<div class="tzw">${tzPrompt(D.units, "/")}</div>` : ""}<div class="shell">
<aside class="side">
${parts.today}
<section class="side-sec latest" aria-labelledby="latest-h"><h2 class="sh" id="latest-h">Latest data</h2>${sources}</section>
<section class="side-sec conn" aria-labelledby="conn-h"><h2 class="sh" id="conn-h">Connect your AI</h2><div class="mono">${e(mcp)}</div><a class="hl" href="/settings#connect">How to connect</a></section>
</aside>
<main class="main">
<div class="top"><div><h1 class="pt">Dashboard</h1><div class="sub">${e(greet)} · ${e(longDate(today))} · ${e(W.isToday ? "today" : W.note)}</div></div>
<nav class="seg" aria-label="Range">${nav}</nav></div>
<div class="g">${first}
${parts.nutrition}${parts.sleep}
${parts.lifts}${parts.meds}
${parts.weight}${parts.labs}
</div>
</main>
</div></div>
<script>${SCRIPT}${COPY_JS}</script>`;

	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>open-health</title><meta name="color-scheme" content="dark">${FAVICON_LINK}<style>${CSS}</style></head><body>${body}</body></html>`,
		{
			headers: {
				"content-type": "text/html; charset=utf-8", ...noStore, ...noFrame,
				// D1 cost of this render, for the free-tier budget check: one batch (one round trip) of N statements.
				"server-timing": `d1;desc="1 batch, ${D.statements} statements"`,
			},
		},
	);
}

type Ctx = { D: Data; today: string; now: string; u: U; clock: (t: string | null | undefined) => string; W: { n: number; range: string; isToday: boolean; dates: string[]; start: string; note: string } };

// --- Shared derivations ---

// Per day: the latest weigh-in (body readings first, else the wearable's daily weight), as get_daily_metrics does.
function weights(c: Ctx) {
	const m = new Map<string, { kg: number; at: string | null; fat: number | null }>();
	for (const r of c.D.daily) if (r.weight_kg != null) m.set(r.date, { kg: r.weight_kg, at: null, fat: r.body_fat_pct });
	for (const r of c.D.body) if (r.weight_kg != null) m.set(r.measured_at.slice(0, 10), { kg: r.weight_kg, at: r.measured_at, fat: r.body_fat_pct });
	return m;
}
// A working set that was done: not a warm-up, and reps >= 1 (or a timed or distance set). A 0-rep row is not a set.
const done = (s: Row) => s.set_type !== "warmup" && ((s.reps ?? 0) >= 1 || (s.reps == null && ((s.duration_s ?? 0) > 0 || (s.distance_m ?? 0) > 0)));
const goalsToday = (c: Ctx, d = c.today) => goalsOn(c.D.goals, d) as Record<string, GoalRow>;
const dayTotals = (c: Ctx) => new Map<string, Row>(c.D.mealDays.map((r) => [r.d, r]));

// Session dates and their routine (the first routine named that day), oldest first.
function sessions(c: Ctx) {
	const m = new Map<string, string | null>();
	for (const s of c.D.sets) if (!m.has(s.date) || (!m.get(s.date) && s.routine)) m.set(s.date, s.routine ?? null);
	return [...m].filter(([d]) => d <= c.today);
}
// The next routine: what followed the latest run of sessions (the last 3, 2 or 1 routines) the last time that run
// occurred; else the routine done least recently. Null when there are no routines.
function nextRoutine(c: Ctx) {
	const names: string[] = c.D.routines.map((r) => r.name);
	if (!names.length) return null;
	const seq = sessions(c).map(([, r]) => r).filter((r): r is string => !!r && names.some((x) => lc(x) === lc(r)));
	for (let k = Math.min(3, seq.length - 1); k >= 1; k--) {
		const tail = seq.slice(-k).map(lc);
		for (let j = seq.length - k - 1; j >= 0; j--) {
			if (seq.slice(j, j + k).map(lc).join("\u0000") === tail.join("\u0000") && j + k < seq.length) {
				const hit = names.find((x) => lc(x) === lc(seq[j + k]));
				if (hit) return hit;
			}
		}
	}
	const last = (nm: string) => { for (let i = seq.length - 1; i >= 0; i--) if (lc(seq[i]) === lc(nm)) return i; return -1; };
	return [...names].sort((a, b) => last(a) - last(b))[0];
}
// A usual training weekday: sessions on that weekday in 2+ of the last 4 weeks.
function trainingDay(c: Ctx) {
	const from = addDays(c.today, -28);
	return sessions(c).filter(([d]) => d >= from && d < c.today && wd(d) === wd(c.today)).length >= 2;
}

// Meds: per medication (protocol rows grouped by name) due and taken on a day.
function medDays(c: Ctx) {
	const prot = byName(c.D.protocol);
	const taken = new Map<string, Row[]>();
	for (const l of c.D.medlog) {
		const k = `${lc(l.name)}|${l.taken_at.slice(0, 10)}`;
		taken.set(k, [...(taken.get(k) ?? []), l]);
	}
	const names = new Map<string, string>();
	for (const [k, v] of prot) names.set(k, v[v.length - 1].name);
	for (const l of c.D.medlog) if (!names.has(lc(l.name))) names.set(lc(l.name), l.name);
	const on = (k: string, d: string) => {
		const mine = prot.get(k) ?? [], row = inEffect(mine, d);
		const due = row ? dueOn(row, d, anchorOf(mine, row)) : 0;
		return { row, due, logs: taken.get(`${k}|${d}`) ?? [] };
	};
	return { names, on };
}

// --- Left panel: Today ---

function todayList(c: Ctx) {
	const { D, today, u } = c;
	// setup: nothing to track yet (no routine, no meds plan): no tick, a hint instead, and not counted in "x of y done".
	const tasks: { title: string; sub: string; done: boolean; setup?: boolean }[] = [];

	const w = weights(c), wt = w.get(today);
	const prev = [...w].filter(([d]) => d < today).pop();
	tasks.push(wt
		? { title: "Weigh-in", sub: `${num(fromKg(wt.kg, u), 1)} ${u}${wt.at ? ` at ${c.clock(wt.at.slice(11, 16))}` : ""}`, done: true }
		: { title: "Weigh-in", sub: prev ? `Not yet · last ${num(fromKg(prev[1].kg, u), 1)} ${u} (${short(prev[0])})` : "Not yet", done: false });

	const todaySets = D.sets.filter((s) => s.date === today && done(s));
	if (todaySets.length) {
		const r = todaySets.find((s) => s.routine)?.routine;
		tasks.push({ title: "Lifts", sub: `${r ? `${r} · ` : ""}${todaySets.length} ${todaySets.length === 1 ? "set" : "sets"} done`, done: true });
	} else if (!D.routines.length) {
		tasks.push({ title: "Lifts", sub: "Not set up · ask your AI to create a routine", done: false, setup: true });
	} else {
		const next = nextRoutine(c);
		tasks.push(trainingDay(c)
			? { title: "Lifts", sub: next ? `Next: ${next}` : "Training day", done: false }
			: { title: "Lifts", sub: `Rest day${next ? ` · next ${next}` : ""}`, done: true });
	}

	const M = medDays(c);
	let due = 0, taken = 0;
	for (const k of M.names.keys()) { const x = M.on(k, today); due += x.due; taken += Math.min(x.due, x.logs.length); }
	if (!M.names.size) tasks.push({ title: "Meds", sub: "Not set up · ask your AI to add a medication or supplement", done: false, setup: true });
	else tasks.push({ title: "Meds", sub: due ? `${taken} of ${due} taken` : "None due today", done: taken >= due });

	const g = goalsToday(c), t = dayTotals(c).get(today);
	const kcal = t?.kcal ?? 0, protein = t?.protein_g ?? 0;
	if (g.kcal) {
		const left = g.kcal.target - kcal;
		const pr = g.protein ? Math.max(0, g.protein.target - protein) : null;
		tasks.push({
			title: left > 0 ? `${num(left)} kcal left` : "Calories",
			sub: left > 0 ? `${num(kcal)} of ${num(g.kcal.target)}${pr ? ` · ${num(pr)} g protein to go` : ""}` : `${num(kcal)} kcal · ${num(-left)} over goal`,
			// Ticked when near the goal (90% to 105%); over it shows the amount over and no tick.
			done: kcal >= 0.9 * g.kcal.target && kcal <= 1.05 * g.kcal.target,
		});
	} else tasks.push({ title: "Calories", sub: `${num(kcal)} kcal logged`, done: kcal > 0 });

	const ticked = tasks.filter((x) => x.done).length, tracked = tasks.filter((x) => !x.setup).length;
	// Each row links to its card; the status is a text pill (not an empty box that looks like a checkbox).
	const cards = ["weight", "lifts", "meds", "nutrition"]; // the card of each task, in push order
	const li = tasks.map((x, i) => `<li class="task${x.done ? " done" : x.setup ? " setup" : ""}"><a href="#${cards[i]}"><div><div class="tt">${e(x.title)}</div><div class="ts num clamp" title="${e(x.sub)}">${e(x.sub)}</div></div><span class="stt">${x.done ? "✓ Done" : x.setup ? "Set up" : "To do"}</span></a></li>`).join("");
	return `<section class="side-sec today" aria-labelledby="today-h"><div class="sh"><h2 id="today-h">Today</h2><span class="num">${ticked} of ${tracked} done</span></div><ul class="tasks" data-card="today">${li}</ul></section>`;
}

// Latest data per source: the last successful wearable push (ingest_log, local time) and the newest daily row or body
// reading per source, whichever is later.
const SOURCE_NAMES: Record<string, string> = { apple_health: "Apple Health", health_connect: "Health Connect", wearable: "Wearable", scale: "Scale", cuff: "Blood pressure cuff", manual: "Entered by hand" };
function lastData(c: Ctx) {
	const latest = new Map<string, string>();
	const see = (s: string, at: string) => { const k = SOURCE_NAMES[s] ?? (s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ")); if (!latest.has(k) || at > latest.get(k)!) latest.set(k, at); };
	for (const r of c.D.daily) see(r.source || "wearable", r.date);
	for (const r of c.D.body) see(r.source || "manual", r.measured_at);
	for (const r of c.D.pushes) { const ms = Date.parse(r.at); if (Number.isFinite(ms)) see(r.source, localTime(c.D.timezone, ms)); }
	if (!latest.size) return `<div class="empty">Nothing logged yet.</div>`;
	return [...latest].sort((a, b) => (a[1] < b[1] ? 1 : -1)).slice(0, 4).map(([s, at]) => {
		const d = at.slice(0, 10), when = d === c.today ? "today" : d === addDays(c.today, -1) ? "yesterday" : short(d);
		const fresh = daysBetween(d, c.today) <= 1;
		return `<div class="src"><span>${e(s)}</span><span class="num nw"><i class="sw ${fresh ? "k-ok" : "k-warn"}" aria-hidden="true"></i>${e(when)}${at.length > 10 ? ` ${e(c.clock(at.slice(11, 16)))}` : ""}</span></div>`;
	}).join("");
}

// --- Cards ---

function nutrition(c: Ctx) {
	const { today, W } = c, tot = dayTotals(c), g = goalsToday(c);
	const goalOn = (d: string, m: string) => (goalsOn(c.D.goals, d) as Record<string, GoalRow>)[m]?.target ?? null;
	const kc = W.dates.map((d) => tot.get(d)?.kcal ?? null);
	// Today (in progress) grey; a past day over its goal by more than 5% amber; else blue.
	const kcalFill = (v: number, i: number) => {
		const d = W.dates[i], gl = goalOn(d, "kcal");
		return d === today ? "k-grey" : gl != null && v > gl * 1.05 ? "k-warn" : "k-info";
	};
	const x: [string, string] = [short(W.dates[0]), W.isToday ? "Today" : short(today)];
	const key = `dashed line = goal · grey = today so far · amber = over goal${gapKey(kc)}`;
	const chart = (cap: string) => bars(kc, { label: `Calories per day, ${W.note}`, goals: W.dates.map((d) => goalOn(d, "kcal")), fill: kcalFill, cap, k: "k-info", x, unit: "kcal" });
	const MAC: [string, string, string, string][] = [["protein", "protein_g", "Protein", "k-ok"], ["carbs", "carbs_g", "Carbs", "k-warn"], ["fat", "fat_g", "Fat", "k-purple"], ["fiber", "fiber_g", "Fiber", "k-sand"]];
	let body: string;
	if (W.isToday) {
		const t = tot.get(today), kcal = t?.kcal ?? 0, goal = g.kcal?.target ?? null;
		const left = goal != null ? goal - kcal : null;
		const macros = MAC.map(([m, col, label, k]) => {
			const v = t?.[col] ?? 0, gt = g[m]?.target ?? null;
			return `<div class="mac"><div class="mk"><span>${label}</span><span class="num nw">${num(v)}${gt ? ` / ${num(gt)}` : ""} g</span></div>${meter(v, gt ?? v, k)}</div>`;
		}).join("");
		const list = c.D.meals.filter((m) => m.logged_at.slice(0, 10) === today);
		const meals = list.length
			? `<ul class="list">${list.map((m) => `<li><span class="lt num">${e(c.clock(m.logged_at.slice(11, 16)))}</span><span class="ln clamp" title="${e(m.description)}">${e(m.description)}</span><span class="lv num">${num(m.kcal)}</span></li>`).join("")}</ul>`
			: empty("No meals logged today yet.");
		body = `<div class="cols"><div class="col">
<div class="row">${stat("Eaten", num(kcal), "kcal", goal ? `of ${num(goal)} goal` : "no kcal goal set")}${left != null ? stat(left >= 0 ? "Left" : "Over", num(Math.abs(left)), "kcal") : ""}</div>
${meter(kcal, goal ?? kcal, kcal > (goal ?? Infinity) * 1.05 ? "k-warn" : "k-primary")}
<div class="macs">${macros}</div></div>
<div class="col"><div class="k">Meals today · kcal</div>${meals}</div></div>
${chart(`Calories · last 7 days · ${key}`) || `<div class="k">No calories logged in the last 7 days.</div>`}`;
	} else {
		const past = W.dates.filter((d) => d < today && tot.get(d));
		const a = (col: string) => avg(nums(past.map((d) => tot.get(d)![col])));
		const vs = (m: string, col: string) => {
			const ds = past.filter((d) => goalOn(d, m) != null);
			const v = avg(ds.map((d) => (tot.get(d)![col] ?? 0) / goalOn(d, m)!));
			return v == null ? "" : `${Math.round(v * 100)}% of goal`;
		};
		const st = [stat("Calories avg", num(a("kcal")), "kcal", vs("kcal", "kcal")), ...MAC.slice(0, 3).map(([m, col, label]) => stat(`${label} avg`, num(a(col)), "g", vs(m, col)))].join("");
		body = past.length ? `<div class="row r4">${st}</div>${chart(`Calories per day · ${past.length} of ${W.dates.filter((d) => d < today).length} past days logged · ${key}`)}`
			: empty("No meals logged in this range yet.");
	}
	return card("nutrition", "s8", "Nutrition", e(W.isToday ? "today" : `${W.note} · averages of logged days`), body);
}

function sleep(c: Ctx) {
	const { D, today, W } = c;
	const rows = new Map<string, Row>(D.daily.map((r) => [r.date, r]));
	const inRange = W.dates.map((d) => rows.get(d)).filter((r): r is Row => !!r);
	const g = goalsToday(c);
	// Nights under the sleep goal amber; at or above it (or no goal) purple.
	const sg = g.sleep?.target ?? null;
	const sv = W.dates.map((d) => rows.get(d)?.sleep_h ?? null);
	const key = `${sg != null ? ` · dashed line = ${num(sg, 1)} h goal · amber = under goal` : ""}${gapKey(sv)}`;
	const sleepBars = (cap: string) => bars(sv, { label: `Sleep hours per night, ${W.note}`, h: 48, goals: W.dates.map(() => sg), fill: (v) => (sg != null && v < sg ? "k-warn" : "k-purple"), cap: cap + key, k: "k-purple", x: [short(W.dates[0]), W.isToday ? "Last night" : short(today)], unit: "h" });
	const stages = (r: { deep_h?: number | null; rem_h?: number | null; light_h?: number | null; awake_h?: number | null }) => {
		const parts: [string, number | null | undefined, string][] = [["Deep", r.deep_h, "k-info"], ["REM", r.rem_h, "k-ok"], ["Light", r.light_h, "k-warn"], ["Awake", r.awake_h, "k-awake"]];
		if (parts.every(([, v]) => v == null)) return "";
		return `<div class="stg" role="img" aria-label="${e(parts.map(([k, v]) => `${k} ${dur(v ?? null)}`).join(", "))}">${parts.map(([, v, k]) => `<span class="${k}" style="flex:${v ?? 0}"></span>`).join("")}</div>
<div class="stl num">${parts.map(([k, v, kc]) => `<span class="nw"><i class="sw ${kc}"></i>${k} ${dur(v ?? null)}</span>`).join("")}</div>`;
	};
	const mean = (k: string) => avg(nums(inRange.map((r) => r[k])));
	let body: string, note: string;
	if (W.isToday) {
		const last = rows.get(today) ?? [...D.daily].filter((r) => r.date <= today && r.sleep_h != null).pop();
		if (!last) return card("sleep", "s4", "Sleep & recovery", "today", empty("No sleep or recovery data yet. Connect a wearable or log it by hand."));
		const week = (k: string, p = 0) => { const v = mean(k); return v == null ? "" : `7-day avg <span class="nw">${num(v, p)}</span>`; };
		note = last.date === today ? "last night" : `latest · ${short(last.date)}`;
		body = `<div class="row">${stat("Sleep", e(dur(last.sleep_h)), "", last.bed_time ? `<span class="nw">${e(c.clock(last.bed_time))}</span> → <span class="nw">${e(c.clock(last.wake_time))}</span>` : "")}</div>${stages(last)}
<div class="row r3">${stat("Resting HR", num(last.resting_hr), "bpm", week("resting_hr"))}${stat("HRV", num(last.hrv_ms), "ms", week("hrv_ms"))}${stat("Steps", num(rows.get(today)?.steps ?? null), "", last.date === today ? "so far today" : "")}</div>
${sleepBars("Sleep · last 7 nights") || `<div class="k">No sleep logged in the last 7 nights.</div>`}`;
	} else {
		if (!inRange.length) return card("sleep", "s4", "Sleep & recovery", e(W.note), empty("No sleep or recovery data in this range yet."));
		note = `${W.note} · averages`;
		body = `<div class="row">${stat("Sleep avg", e(dur(mean("sleep_h"))), "", `${inRange.filter((r) => r.sleep_h != null).length} nights`)}</div>
${stages({ deep_h: mean("deep_h"), rem_h: mean("rem_h"), light_h: mean("light_h"), awake_h: mean("awake_h") })}
<div class="row r3">${stat("Resting HR", num(mean("resting_hr")), "bpm")}${stat("HRV", num(mean("hrv_ms")), "ms")}${stat("Steps", num(avg(nums(inRange.filter((r) => r.date < today).map((r) => r.steps)))), "", "a day")}</div>
${sleepBars("Sleep per night") || `<div class="k">No sleep logged in this range.</div>`}`;
	}
	return card("sleep", "s4", "Sleep & recovery", e(note), body);
}

// Rep ranges for comparing top sets like with like (a 5-rep volume day is never compared with a heavy single).
const REP_RANGES: [number, number, string][] = [[1, 3, "1-3"], [4, 6, "4-6"], [7, 12, "7-12"], [13, Infinity, "13+"]];
const repRange = (reps: number) => REP_RANGES.findIndex(([a, b]) => reps >= a && reps <= b);

// Change in a main lift: each session's top set (best e1RM); the first 2 weeks of sessions in the period against the
// last 2 weeks. Shown only when both windows hold 2+ sessions whose top sets fall in the same rep range (heaviest range
// first); then it is the best e1RM of that range, late minus early. Else null ("–" with a note).
export function liftChange(days: { date: string; weight_kg: number; reps: number }[]) {
	if (days.length < 4) return null;
	const first = days[0].date, last = days[days.length - 1].date;
	const early = days.filter((x) => x.date < addDays(first, 14));
	const late = days.filter((x) => x.date > addDays(last, -14) && !early.includes(x));
	const best = (a: typeof days) => Math.max(...a.map((x) => epley(x.weight_kg, x.reps)));
	for (let r = 0; r < REP_RANGES.length; r++) {
		const E = early.filter((x) => repRange(x.reps) === r), L = late.filter((x) => repRange(x.reps) === r);
		if (E.length >= 2 && L.length >= 2) return { kg: best(L) - best(E), range: REP_RANGES[r][2] };
	}
	return null;
}

function lifts(c: Ctx) {
	const { D, today, u, W } = c;
	const w = (kg: number | null) => fromKg(kg, u);
	// Session: today's logged one (sets that were done), else the next routine's plan.
	const todaySets = D.sets.filter((s) => s.date === today && done(s));
	let session: string;
	if (todaySets.length) {
		const name = todaySets.find((s) => s.routine)?.routine ?? "Workout";
		const groups = new Map<string, Row[]>();
		for (const s of todaySets) groups.set(lc(s.exercise), [...(groups.get(lc(s.exercise)) ?? []), s]);
		const rows = [...groups.values()].map((g) => {
			const top = g.reduce((b, s) => ((s.weight_kg ?? 0) > (b.weight_kg ?? 0) ? s : b), g[0]);
			return `<li><span class="ln">${e(g[0].exercise)}</span><span class="lp num">${keep(`${g.length} ${g.length === 1 ? "set" : "sets"} · top ${setText(top, u)}`)}</span></li>`;
		}).join("");
		session = `<div class="sess"><div class="sn" title="${e(name)}">${e(name)}</div><div class="k">Today · logged</div></div><ul class="list ex">${rows}</ul>`;
	} else {
		const next = nextRoutine(c), r = D.routines.find((x) => x.name === next);
		const items = r ? D.items.filter((i) => i.routine_id === r.id) : [];
		const plan = (i: Row) => {
			const reps = i.duration_s ? `${i.duration_s} s` : i.rep_min == null ? "" : i.rep_max != null && i.rep_max !== i.rep_min ? `${i.rep_min}-${i.rep_max}` : String(i.rep_min);
			const load = i.target_kg != null ? ` @ ${numx(w(i.target_kg), 1)} ${u}` : "";
			return `${i.sets ?? 1} × ${reps}${load}${i.target_rpe ? ` · RPE ${numx(i.target_rpe, 1)}` : ""}`;
		};
		session = r
			? `<div class="sess"><div class="sn" title="${e(r.name)}">${e(r.name)}</div><div class="k">${trainingDay(c) ? "Next session · today" : "Next session"}</div></div><ul class="list ex">${items.map((i) => `<li><span class="ln">${e(i.exercise)}</span><span class="lp num">${keep(plan(i))}</span></li>`).join("")}</ul>`
			: empty("No routines yet. Ask your AI to create one, for example \"make me a 3-day full-body routine\".");
	}

	// Week volume: working sets done and load × reps, Monday to today, against last week.
	const mon = addDays(today, -wd(today));
	const vol = (from: string, to: string) => {
		const s = D.sets.filter((x) => x.date >= from && x.date <= to && done(x));
		return { sessions: new Set(s.map((x) => x.date)).size, sets: s.length, load: s.reduce((t, x) => t + (x.weight_kg ?? 0) * (x.reps ?? 0), 0) };
	};
	const tw = vol(mon, today), lw = vol(addDays(mon, -7), addDays(mon, -1));
	const week = `<div class="row r3">${stat("Sessions", num(tw.sessions), "", `last week ${num(lw.sessions)}`)}${stat("Working sets", num(tw.sets), "", `last week ${num(lw.sets)}`)}${stat("Volume", num(w(tw.load)), u, `last week <span class="nw">${num(w(lw.load))}</span>`)}</div>`;

	// Main lifts: the first exercise of each routine (else the 3 most-trained), best estimated 1RM per session.
	const P = Math.max(W.n, 30), from = addDays(today, -(P - 1));
	const inP = D.sets.filter((s) => s.date >= from && s.date <= today && s.set_type !== "warmup" && s.weight_kg > 0 && s.reps >= 1);
	let main = [...new Set(D.routines.map((r) => D.items.find((i) => i.routine_id === r.id)?.exercise).filter(Boolean).map(lc))];
	if (!main.length) {
		const cnt = new Map<string, number>();
		for (const s of inP) cnt.set(lc(s.exercise), (cnt.get(lc(s.exercise)) ?? 0) + 1);
		main = [...cnt].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
	}
	let noChange = false;
	const prog = main.map((k) => {
		const s = inP.filter((x) => lc(x.exercise) === k);
		if (!s.length) return "";
		const byDay = new Map<string, Row>();
		for (const x of s) { const b = byDay.get(x.date); if (!b || epley(x.weight_kg, x.reps) > epley(b.weight_kg, b.reps)) byDay.set(x.date, x); }
		const days = [...byDay.values()], last = days[days.length - 1];
		const e1 = (x: Row) => w(epley(x.weight_kg, x.reps))!;
		const ch = liftChange(days as any);
		const delta = ch ? w(ch.kg)! : null;
		if (!ch) noChange = true;
		const head = ch ? `<span class="num ${delta! >= 0.5 ? "up" : delta! <= -0.5 ? "down" : ""}" title="${e(`${ch.range}-rep top sets`)}">${signed(delta!, 0)} ${u}</span>` : `<span class="num k" title="Not enough comparable sessions">–</span>`;
		return `<div class="lift"><div class="lh"><span class="ln">${e(last.exercise)}</span>${head}</div>
<div class="ls num">Last session best ${e(setText(last, u))} · e1RM ${num(e1(last))} ${u}</div>${days.length > 1 ? spark(days.map(e1), { label: `${last.exercise} estimated 1RM per session, last ${P} days`, h: 34, k: "k-primary", cap: "", x: [short(days[0].date), short(last.date)], unit: u }) : ""}</div>`;
	}).filter(Boolean).join("");
	const foot = noChange ? `<div class="k">– = not enough comparable sessions: a change needs 2+ sessions in the first and in the last 2 weeks with top sets in the same rep range (1-3, 4-6, 7-12, 13+).</div>` : "";

	const body = `<div class="cols"><div class="col">${session}</div><div class="col"><div class="k">This week</div>${week}
<div class="k">Main lifts · estimated 1RM per session · last ${P} days · change = best e1RM, last 2 weeks vs first 2 weeks, same rep range</div>${prog ? prog + foot : empty("No loaded working sets in this range yet.")}</div></div>`;
	return card("lifts", "s8", "Lifts", e(todaySets.length ? "today" : "plan and progress"), body);
}

function weight(c: Ctx) {
	const { D, today, u, W } = c;
	const ws = weights(c), series = W.dates.map((d) => fromKg(ws.get(d)?.kg ?? null, u));
	const inR = W.dates.filter((d) => ws.has(d));
	const g = goalsToday(c).weight;
	let wt: string;
	if (inR.length) {
		const last = ws.get(inR[inR.length - 1])!, first = ws.get(inR[0])!;
		const ch = fromKg(last.kg, u)! - fromKg(first.kg, u)!;
		const fat = [...inR].reverse().map((d) => ws.get(d)!.fat).find((v) => v != null) ?? null;
		const toGoal = g ? fromKg(last.kg, u)! - fromKg(g.target, u)! : null;
		// Green when the change moves toward the weight goal (down when there is none), amber when away from it.
		const good = (d: number) => (!d ? "" : (g ? Math.sign(fromKg(g.target, u)! - fromKg(first.kg, u)!) : -1) === Math.sign(d) ? "up" : "down");
		wt = `<div class="row r3">${stat(inR[inR.length - 1] === today ? "Today" : `Latest · ${short(inR[inR.length - 1])}`, num(fromKg(last.kg, u), 1), u, toGoal != null ? `<span class="nw">${num(Math.abs(toGoal), 1)} ${u}</span> ${toGoal > 0 ? "to" : "past"} goal` : "")}${stat("Change", `<span class="${good(ch)}">${inR.length > 1 ? signed(ch, 1) : "–"}</span>`, inR.length > 1 ? u : "", `since ${short(inR[0])}`)}${stat("Body fat", num(fat, 1), fat != null ? "%" : "")}</div>
${spark(series, { label: `Weight per day, ${W.note}`, goal: g ? fromKg(g.target, u) : null, h: 60, join: true, minSpan: u === "lb" ? 4 : 2, k: "k-info", cap: `Weight per day${g ? " · dashed line = goal" : ""}`, x: [short(W.dates[0]), W.isToday ? "Today" : short(today)], unit: u }) || `<div class="k">One weigh-in in this range: the chart starts with the second.</div>`}`;
	} else wt = empty("No weigh-ins in this range yet.");

	// Blood pressure: the latest reading, its category, and the range average.
	const bp = D.body.filter((r) => r.systolic != null && r.measured_at.slice(0, 10) >= W.start);
	const latestBp = bp[bp.length - 1] ?? D.body.filter((r) => r.systolic != null).pop();
	let bps: string;
	if (latestBp) {
		// AHA categories (adults, heart.org "Understanding blood pressure readings"): Normal <120 and <80; Elevated 120-129
		// and <80; Stage 1 130-139 or 80-89; Stage 2 >=140 or >=90; Hypertensive crisis >180 and/or >120.
		const cat = (s: number, d: number) => (s > 180 || d > 120 ? pill("Hypertensive crisis", "crisis") : s >= 140 || d >= 90 ? pill("Stage 2", "bad") : s >= 130 || d >= 80 ? pill("Stage 1", "warn") : s >= 120 ? pill("Elevated", "warn") : pill("Normal", "ok"));
		const aS = avg(bp.map((r) => r.systolic)), aD = avg(bp.map((r) => r.diastolic));
		bps = `<div class="bp"><div class="v num"><span class="n">${num(latestBp.systolic)} / ${num(latestBp.diastolic)}</span><small>mmHg</small></div>${cat(latestBp.systolic, latestBp.diastolic)}</div>
<div class="s num">${e(short(latestBp.measured_at.slice(0, 10)))}${bp.length ? ` · ${bp.length} reading${bp.length > 1 ? "s" : ""} in range, avg ${num(aS)} / ${num(aD)}` : " · none in this range"}</div>
<div class="k">Category of the latest reading: American Heart Association, adults.</div>`;
	} else bps = empty("No blood pressure readings yet.");
	return card("weight", "s4", "Weight", e(W.note), `${wt}<div class="div"></div><div class="k">Blood pressure</div>${bps}`);
}

function meds(c: Ctx) {
	const { today, W } = c, M = medDays(c);
	if (!M.names.size) return card("meds", "s4", "Meds", "today", empty("No medications or supplements yet. Ask your AI to add one, for example \"I take 2,000 IU vitamin D3 every morning\"."));
	const list: string[] = [];
	for (const [k, name] of M.names) {
		const x = M.on(k, today);
		if (!x.row && !x.logs.length) continue; // stopped and not taken today
		const dose = x.row ? `${numx(x.row.dose)}${x.row.unit ? ` ${x.row.unit}` : ""}` : "";
		const paused = x.row?.dose === 0;
		const st = paused ? pill("Paused", "off") : x.due && x.logs.length >= x.due ? pill(`✓ ${c.clock(x.logs[x.logs.length - 1].taken_at.slice(11, 16))}`, "ok")
			: x.due ? pill(x.logs.length ? `${x.logs.length} of ${x.due}` : x.due > 1 ? `${x.due}× due` : "Due", "info") : x.logs.length ? pill("Taken", "ok") : pill("Not today", "off");
		list.push(`<li><span class="ln clamp" title="${e(name)}">${e(name)}</span><span class="lp num">${e(paused ? "" : dose)}</span>${st}</li>`);
	}
	// Adherence over the range (today's open doses do not count), and the last 7 days as marks: taken = filled,
	// missed = outlined with a cross, due = outlined, off = dim (shape, not colour alone).
	const last7 = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
	const rows = [...M.names].map(([k, name]) => {
		let t = 0, missed = 0;
		for (const d of W.dates) {
			const x = M.on(k, d), took = Math.min(x.due, x.logs.length);
			t += took; if (d < today) missed += x.due - took;
		}
		const pct = t + missed ? Math.round((100 * t) / (t + missed)) : null;
		const dots = last7.map((d) => {
			const x = M.on(k, d);
			const cls = !x.due ? (x.logs.length ? "ok" : "off") : x.logs.length >= x.due ? "ok" : d < today ? "miss" : "open";
			return `<span class="dot ${cls}" title="${e(`${short(d)}: ${cls === "ok" ? "taken" : cls === "miss" ? "missed" : cls === "open" ? "due" : "not scheduled"}`)}">${cls === "miss" ? "×" : cls === "ok" ? "✓" : ""}</span>`;
		}).join("");
		return pct == null && !dots.includes("dot ok") ? "" : `<div class="adh"><span class="ln">${e(name)}</span><span class="dots">${dots}</span><span class="num pc">${pct == null ? "–" : `${pct}%`}</span></div>`;
	}).filter(Boolean).join("");
	const head = `<div class="adh hdr"><span></span><span class="dots">${last7.map((d) => `<span>${WEEKDAYS[wd(d)]}</span>`).join("")}</span><span class="pc">${W.isToday ? "7 d" : `${W.n} d`}</span></div>`;
	return card("meds", "s4", "Meds", "today",
		`<ul class="list meds">${list.join("") || `<li>${empty("Nothing scheduled today.")}</li>`}</ul><div class="k">Adherence · marks = last 7 days · % = ${e(W.isToday ? "last 7 days" : W.note)}</div>${head}${rows}
<div class="legend"><span><i class="dot ok">✓</i>taken</span><span><i class="dot miss">×</i>missed</span><span><i class="dot open"></i>due</span><span><i class="dot off"></i>off</span></div>`);
}

function bloodwork(c: Ctx) {
	const labs = c.D.labs;
	if (!labs.length) return card("labs", "s8", "Bloodwork", "", empty("No lab results yet. Give your AI a lab report and ask it to log the results."));
	// Markers match case-insensitively, shown with their first-seen spelling (as get_bloodwork does).
	const spelled = new Map<string, string>(), by = new Map<string, Row[]>();
	for (const r of [...labs].sort((a, b) => a.id - b.id)) if (!spelled.has(lc(r.marker))) spelled.set(lc(r.marker), r.marker);
	for (const r of labs) by.set(lc(r.marker), [...(by.get(lc(r.marker)) ?? []), r]);
	const lastDate = labs.reduce((m, r) => (r.date > m ? r.date : m), labs[0].date);
	const order = [...by.keys()].sort((a, b) => {
		const ga = lc(by.get(a)!.at(-1)!.grp), gb = lc(by.get(b)!.at(-1)!.grp);
		return ga === gb ? 0 : ga < gb ? -1 : 1;
	});
	const PILL = { high: ["High", "bad"], low: ["Low", "warn"], normal: ["In range", "ok"] } as const;
	const tiles: string[] = [], panels: string[] = [];
	order.forEach((k, i) => {
		const rs = by.get(k)!, r = rs[rs.length - 1], f = flagOf(r), name = spelled.get(k)!;
		const p = f ? pill(PILL[f][0], PILL[f][1]) : pill("No range", "off");
		tiles.push(`<button type="button" class="mk-t${f === "high" || f === "low" ? " flag" : ""}" data-panel="bw-${i}" aria-expanded="false" aria-controls="bw-${i}"><span class="mn clamp" title="${e(name)}">${e(name)}</span><span class="gp">${e(r.grp ?? "")}</span><span class="mv num"><span class="n">${e(labText(r.value_text))}</span>${r.unit ? `<small>${e(r.unit)}</small>` : ""}</span>${p}</button>`);
		const ref = r.ref_low != null || r.ref_high != null ? `reference ${r.ref_low ?? "–"} to ${r.ref_high ?? "–"}${r.unit ? ` ${r.unit}` : ""}` : "no reference range";
		const hist = rs.map((x) => `<li><span class="lt num">${e(short(x.date))}, ${e(x.date.slice(0, 4))}</span><span class="ln num">${e(labText(x.value_text))}${x.unit ? ` ${e(x.unit)}` : ""}</span>${(() => { const fx = flagOf(x); return fx ? pill(PILL[fx][0], PILL[fx][1]) : ""; })()}</li>`).join("");
		const trend = rs.length > 1 ? spark(rs.map((x) => x.value), { label: `${name} over time`, band: [r.ref_low, r.ref_high], h: 70, k: "k-info", cap: `${rs.length} tests${r.ref_low != null || r.ref_high != null ? " · shaded band = reference range" : ""}`, x: [`${short(rs[0].date)}, ${rs[0].date.slice(0, 4)}`, `${short(r.date)}, ${r.date.slice(0, 4)}`], unit: r.unit ?? "" }) : "";
		panels.push(`<div class="bwp" id="bw-${i}" hidden><div class="mk"><strong>${e(name)}</strong><span class="note">${rs.length} test${rs.length > 1 ? "s" : ""} · ${e(ref)}</span></div>
${trend}<ul class="list">${hist}</ul></div>`);
	});
	const flagged = order.filter((k) => { const f = flagOf(by.get(k)!.at(-1)!); return f === "high" || f === "low"; }).length;
	return card("labs", "s8", "Bloodwork", `latest test ${e(short(lastDate))}, ${e(lastDate.slice(0, 4))} · ${flagged ? `${flagged} out of range · ` : ""}tap a marker for its trend`,
		`<div class="bw">${tiles.join("")}</div>${panels.join("")}`);
}

// A plain lab number gets thousands separators (123456.789 -> 123,456.789); "<5", "1,234" and text stay as written.
const labText = (t: string) => (/^-?\d{4,}(\.\d+)?$/.test(t) ? labNumber(t).toLocaleString("en-US", { maximumFractionDigits: 6 }) : t);

// --- Style and script ---

// Page layout only; every component style comes from BASE_CSS (src/layout.ts).
const CSS = `${TOKENS_CSS}
${BASE_CSS}
${TZ_CSS}
${TOPBAR_CSS}
.dash{padding:var(--s4) var(--gutter) var(--s8)}.tzw{max-width:var(--max);margin:0 auto var(--s3)}
.shell{max-width:var(--max);margin:0 auto;background:var(--panel);border-radius:var(--r-lg);display:grid;grid-template-columns:280px minmax(0,1fr);overflow:hidden}
.side{background:var(--side);padding:var(--s6) var(--s5);display:flex;flex-direction:column;gap:var(--s6)}
.main{min-width:0;padding:var(--s6);display:flex;flex-direction:column;gap:var(--s5)}
.side-sec{display:flex;flex-direction:column;gap:var(--s2)}
.sh,.sh h2{display:flex;justify-content:space-between;font-size:var(--t-sm);font-weight:400;color:var(--muted)}
.tasks{display:flex;flex-direction:column;gap:var(--s2)}
.task{display:flex;align-items:center;background:var(--surface-2);border-radius:var(--r);padding:var(--s2) var(--s3);min-height:62px}
.task>a{flex:1;display:flex;align-items:center;gap:var(--s3);color:inherit;text-decoration:none;min-height:var(--tap);border-radius:var(--r-sm)}.task a>div{flex:1;min-width:0}
.stt{flex:none;font-size:var(--t-xs);font-weight:600;color:var(--muted)}.task.done .stt{color:var(--ok)}.task.setup .tt{color:var(--muted)}
.tt{font-size:var(--t-md);font-weight:600}.ts{font-size:var(--t-xs);color:var(--muted);margin-top:2px}
.src{display:flex;justify-content:space-between;gap:var(--s2);font-size:var(--t-sm);padding:var(--s1) 2px}.src .sw{border-radius:50%}.src .num{color:var(--muted)}
.conn .mono{color:var(--muted);word-break:break-all}.hl{display:inline-flex;align-items:center;min-height:var(--tap);align-self:flex-start}
.top{display:flex;align-items:center;justify-content:space-between;gap:var(--s4);flex-wrap:wrap}
.g{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:var(--s4)}
.g>.card{container-type:inline-size}.s4{grid-column:span 4}.s8{grid-column:span 8}.s12{grid-column:span 12}
.row{display:flex;gap:var(--s4) var(--s6);flex-wrap:wrap}.row>.st{flex:1 1 140px}
.row.r3,.row.r4{display:grid;gap:var(--s4)}.row.r3{grid-template-columns:repeat(3,minmax(0,1fr))}.row.r4{grid-template-columns:repeat(4,minmax(0,1fr))}
.r3 .v,.r4 .v{font-size:var(--t-fig-sm)}
.cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s5)}.col{display:flex;flex-direction:column;gap:var(--s3);min-width:0}
.macs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s3) var(--s4)}.mk{display:flex;justify-content:space-between;gap:var(--s2);font-size:var(--t-sm);margin-bottom:var(--s1);flex-wrap:wrap}
.list.ex .ln,.list.meds .ln{font-weight:600}.list.meds .lp{flex:none}
.sess{display:flex;flex-direction:column;gap:2px;min-width:0}.sn{font-size:var(--t-lg);font-weight:700;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:break-word}
.stg{display:flex;height:10px;border-radius:var(--r-pill);overflow:hidden;gap:2px}.stg>span{background:var(--c)}
.stl,.legend{display:flex;gap:var(--s1) var(--s3);flex-wrap:wrap;font-size:var(--t-xs);color:var(--muted)}
.lift{display:flex;flex-direction:column;gap:var(--s1);padding-top:var(--s2);border-top:1px solid var(--line)}.lh{display:flex;justify-content:space-between;gap:var(--s3);font-weight:600}.lh>.num{white-space:nowrap}.ls{font-size:var(--t-xs);color:var(--muted)}
.div{height:1px;background:var(--line)}
.bp{display:flex;align-items:center;gap:var(--s2) var(--s3);flex-wrap:wrap}
.adh{display:grid;grid-template-columns:minmax(7rem,1fr) auto 44px;gap:var(--s1) var(--s3);align-items:center;font-size:var(--t-sm)}.adh .ln{font-weight:600;overflow-wrap:break-word;hyphens:auto;min-width:0}
.adh.hdr{font-size:var(--t-xs);color:var(--muted)}.dots{display:grid;grid-template-columns:repeat(7,20px);gap:var(--s1);text-align:center}.pc{text-align:right;color:var(--muted)}
.dot{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:var(--r-sm);font-size:var(--t-xs);font-weight:700;font-style:normal;line-height:1}
.dot.ok{background:var(--ok);color:var(--on-primary)}.dot.miss{box-shadow:inset 0 0 0 2px var(--warn);color:var(--warn)}.dot.open{box-shadow:inset 0 0 0 2px var(--info)}.dot.off{background:var(--off)}
.legend i.dot{width:16px;height:16px;margin-right:var(--s1);vertical-align:middle}
.bw{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:var(--s2)}
.mk-t{border:0;cursor:pointer;font:inherit;text-align:left;background:var(--surface-2);border-radius:var(--r);padding:var(--s3);display:flex;flex-direction:column;align-items:flex-start;gap:var(--s1);color:var(--text);min-width:0}
.mk-t.flag{box-shadow:inset 0 0 0 2px var(--bad-line)}.mk-t[aria-expanded=true]{box-shadow:inset 0 0 0 2px var(--info)}
.mn{font-size:var(--t-md);font-weight:600;min-height:2.8em;max-width:100%}.gp{font-size:var(--t-xs);color:var(--muted)}
.mv{font-size:var(--t-lg);font-weight:700;display:flex;flex-wrap:wrap;align-items:baseline;column-gap:var(--s1);max-width:100%}.mv small{font-size:var(--t-xs);font-weight:500;color:var(--muted)}
.bwp{grid-column:1/-1;background:var(--surface-2);border-radius:var(--r);padding:var(--s3) var(--s4);display:flex;flex-direction:column;gap:var(--s2)}
.first .txt{max-width:var(--measure)}.first .val{max-width:640px}
@media (max-width:1180px){.s4,.s8{grid-column:span 12}}
@container (max-width:420px){.adh{grid-template-columns:minmax(0,1fr) auto}.adh .ln{grid-column:1/-1}.adh.hdr>span:first-child{display:none}}
@media (max-width:900px){.dash{padding:var(--s3) 0 0}.tzw{margin:0 var(--gutter) var(--s3)}
.shell{display:flex;flex-direction:column;gap:var(--s5);border-radius:0;padding:var(--s5) var(--gutter) var(--s8)}.side,.main{display:contents}
.top{order:1}.today{order:2}.g{order:3}.latest{order:4}.conn{order:5}}
@media (max-width:640px){.cols{grid-template-columns:minmax(0,1fr)}.row.r4{grid-template-columns:repeat(2,minmax(0,1fr))}.seg{width:100%}.seg a{flex:1;padding:0 var(--s1)}}`;

// Bloodwork: a marker tile opens its trend panel (one at a time), moved into the grid right after the tapped tile's row.
const SCRIPT = `document.querySelectorAll(".mk-t").forEach(function(b){b.addEventListener("click",function(){var open=b.getAttribute("aria-expanded")==="true";document.querySelectorAll(".mk-t").forEach(function(x){x.setAttribute("aria-expanded","false");document.getElementById(x.dataset.panel).hidden=true});if(!open){b.setAttribute("aria-expanded","true");var p=document.getElementById(b.dataset.panel),end=b;document.querySelectorAll(".mk-t").forEach(function(x){if(x.offsetTop===b.offsetTop)end=x});end.after(p);p.hidden=false;p.scrollIntoView({block:"nearest",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"})}})});`;
