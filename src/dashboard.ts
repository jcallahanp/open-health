// Owner dashboard at "/": server-rendered HTML, a little inline JS (bloodwork marker trend), no build step.
// One D1 batch per render (all statements in one round trip); the numbers reuse the tool modules' logic
// (goalsOn, dueOn/inEffect/anchorOf, flagOf, epley/setText). Every stored text is escaped with esc().
import { esc, noFrame, noStore } from "./auth";
import { FAVICON_LINK, TOKENS_CSS, TOPBAR_CSS, TZ_CSS, topbar, tzPrompt } from "./layout";
import { flagOf, labNumber } from "./bloodwork";
import { anchorOf, byName, dueOn, inEffect, lc } from "./meds";
import { goalsOn, type GoalRow } from "./nutrition";
import { addDays, fromKg, localTime, round } from "./util";
import { epley, setText } from "./workouts";

type Row = Record<string, any>;
type U = "kg" | "lb";
const RANGES: [string, string][] = [["today", "Today"], ["7", "7 days"], ["30", "30 days"], ["90", "90 days"]];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const C = { text: "#f1f2f4", muted: "#9aa1ab", dim: "#8b929c", track: "#31363e", green: "#3ecf8e", amber: "#f2b84b", blue: "#6c8cff", purple: "#b48cff", red: "#ef6f8c", accent: "#ff5c70", sand: "#e9c9a6", bar: "#4a505a" };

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

// --- Inline SVG ---

// A line over a series, x by index (one per day for day series). Nulls break the line, unless join: then the line
// runs straight from one value to the next across them. band = shaded reference range; goal = dashed line.
// Fewer than 2 values: no chart (""); the caller shows a short note instead.
function spark(vals: (number | null)[], o: { label: string; color?: string; h?: number; band?: [number | null, number | null]; goal?: number | null; join?: boolean }) {
	const W = 300, H = o.h ?? 56, v = nums(vals);
	if (v.length < 2) return "";
	const extra = nums([o.band?.[0], o.band?.[1], o.goal]);
	let lo = Math.min(...v, ...extra), hi = Math.max(...v, ...extra);
	if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
	const pad = (hi - lo) * 0.12;
	lo -= pad; hi += pad;
	const y = (x: number) => round(H - ((x - lo) / (hi - lo)) * H, 1);
	const x = (i: number) => round(vals.length > 1 ? (i * W) / (vals.length - 1) : W / 2, 1);
	const segs: string[][] = [[]];
	vals.forEach((val, i) => {
		if (val == null) { if (!o.join && segs[segs.length - 1].length) segs.push([]); return; }
		segs[segs.length - 1].push(`${x(i)},${y(val)}`);
	});
	const lines = segs.filter((s) => s.length).map((s) => (s.length === 1 ? `${s[0]} ${Number(s[0].split(",")[0]) + 3},${s[0].split(",")[1]}` : s.join(" ")))
		.map((p) => `<polyline points="${p}" fill="none" stroke="${o.color ?? C.blue}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`).join("");
	let band = "";
	if (o.band && (o.band[0] != null || o.band[1] != null)) {
		const top = o.band[1] != null ? y(o.band[1]) : 0, bot = o.band[0] != null ? y(o.band[0]) : H;
		band = `<rect x="0" y="${Math.max(0, top)}" width="${W}" height="${Math.max(0, Math.min(H, bot) - Math.max(0, top))}" fill="rgba(62,207,142,0.10)"/>`;
	}
	const goal = o.goal != null ? `<line x1="0" x2="${W}" y1="${y(o.goal)}" y2="${y(o.goal)}" stroke="${C.dim}" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>` : "";
	return `<svg class="ch" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px" role="img" aria-label="${e(o.label)}">${band}${goal}${lines}</svg>`;
}

// One bar per day; goals (per day, may step) as a dashed line. fill(value, index) picks a bar's colour (default: color).
// No value above 0: no chart (""); the caller shows a short note instead.
function bars(vals: (number | null)[], o: { label: string; goals?: (number | null)[]; color?: string; h?: number; max?: number; fill?: (v: number, i: number) => string }) {
	const W = 300, H = o.h ?? 64, n = vals.length;
	if (!nums(vals).some((v) => v > 0)) return "";
	const top = Math.max(1, ...nums(vals), ...nums(o.goals ?? [])) * 1.08;
	const max = o.max ?? top, bw = W / n, gap = Math.min(4, bw * 0.25);
	const rects = vals.map((v, i) => {
		const h = v == null || v <= 0 ? 2 : Math.max(2, (v / max) * H);
		const fill = v == null || v <= 0 ? C.track : o.fill ? o.fill(v, i) : (o.color ?? C.blue);
		return `<rect x="${round(i * bw + gap / 2, 1)}" y="${round(H - h, 1)}" width="${round(bw - gap, 1)}" height="${round(h, 1)}" rx="2" fill="${fill}"/>`;
	}).join("");
	let goal = "";
	if (o.goals?.some((g) => g != null)) {
		const pts = o.goals.map((g, i) => (g == null ? null : `${round(i * bw, 1)},${round(H - (g / max) * H, 1)} ${round((i + 1) * bw, 1)},${round(H - (g / max) * H, 1)}`));
		goal = pts.filter(Boolean).length ? `<polyline points="${pts.filter(Boolean).join(" ")}" fill="none" stroke="${C.text}" stroke-opacity="0.7" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>` : "";
	}
	return `<svg class="ch" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px" role="img" aria-label="${e(o.label)}">${rects}${goal}</svg>`;
}

const meter = (v: number | null, goal: number | null, color: string) => {
	const pct = v != null && goal ? Math.min(100, (v / goal) * 100) : 0;
	return `<span class="bar"><span style="width:${round(pct, 1)}%;background:${color}"></span></span>`;
};
const pill = (text: string, kind: "ok" | "warn" | "bad" | "info" | "off") => `<span class="pill ${kind}">${e(text)}</span>`;
const stat = (k: string, v: string, unit = "", sub = "") =>
	`<div class="st"><div class="k">${e(k)}</div><div class="v num"><span class="n">${v}</span>${unit ? `<small>${e(unit)}</small>` : ""}</div>${sub ? `<div class="s num">${sub}</div>` : ""}</div>`;
const empty = (t: string) => `<div class="empty">${e(t)}</div>`;
// A chart with its caption, or (no chart: too little data) one short muted line.
const chartOr = (chart: string, caption: string, none: string) => (chart ? `<div class="k">${caption}</div>${chart}` : `<div class="k">${e(none)}</div>`);
const card = (id: string, cls: string, title: string, note: string, body: string) =>
	`<section class="card ${cls}" id="${id}" data-card="${id}" aria-labelledby="${id}-h"><div class="hd"><h2 class="ct" id="${id}-h">${e(title)}</h2><span class="note">${note}</span></div>${body}</section>`;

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

	const body = `${topbar("dashboard", o)}
<div class="wrap">${D.tzUnset && !o.demo ? `<div class="tzw">${tzPrompt(D.units, "/")}</div>` : ""}<div class="shell">
<aside>
${parts.today}
<section class="side-sec"><div class="sh">Latest data</div>${sources}</section>
<section class="side-sec foot"><div class="sh">Connect your AI</div><div class="mono">${e(url.origin)}/mcp</div><a href="/settings#connect">How to connect</a></section>
</aside>
<main>
<div class="top"><div><h1>${greet}</h1><div class="sub">${e(longDate(today))} · ${e(W.isToday ? "today" : W.note)}</div></div>
<nav class="seg" aria-label="Range">${nav}</nav></div>
<div class="g">
<div class="gc s8">${parts.nutrition}${parts.lifts}</div>
<div class="gc s4">${parts.sleep}${parts.weight}${parts.meds}</div>
${parts.labs}
</div>
</main>
</div></div>
<script>${SCRIPT}</script>`;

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

	const todaySets = D.sets.filter((s) => s.date === today && s.set_type !== "warmup");
	if (todaySets.length) {
		const r = todaySets.find((s) => s.routine)?.routine;
		tasks.push({ title: "Lifts", sub: `${r ? `${r} · ` : ""}${todaySets.length} sets done`, done: true });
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

	const done = tasks.filter((x) => x.done).length, tracked = tasks.filter((x) => !x.setup).length;
	// Each row links to its card; the status is a text pill (not an empty box that looks like a checkbox).
	const cards = ["weight", "lifts", "meds", "nutrition"]; // the card of each task, in push order
	const li = tasks.map((x, i) => `<li class="task${x.done ? " done" : x.setup ? " setup" : ""}"><a href="#${cards[i]}"><div><div class="tt">${e(x.title)}</div><div class="ts num">${e(x.sub)}</div></div><span class="stt">${x.done ? "✓ Done" : x.setup ? "Set up" : "To do"}</span></a></li>`).join("");
	return `<section class="side-sec" aria-labelledby="today-h"><div class="sh"><span id="today-h">Today</span><span class="num">${done} of ${tracked} done</span></div><ul class="tasks" data-card="today">${li}</ul></section>`;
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
	if (!latest.size) return `<div class="ts">Nothing logged yet.</div>`;
	return [...latest].sort((a, b) => (a[1] < b[1] ? 1 : -1)).slice(0, 4).map(([s, at]) => {
		const d = at.slice(0, 10), when = d === c.today ? "today" : d === addDays(c.today, -1) ? "yesterday" : short(d);
		const fresh = daysBetween(d, c.today) <= 1;
		return `<div class="src"><span>${e(s)}</span><span class="num"><i style="background:${fresh ? C.green : C.amber}"></i>${e(when)}${at.length > 10 ? ` ${e(c.clock(at.slice(11, 16)))}` : ""}</span></div>`;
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
		return d === today ? C.bar : gl != null && v > gl * 1.05 ? C.amber : C.blue;
	};
	const chart = bars(kc, { label: `Calories per day, ${W.note}, dashed line = goal, grey = today so far, amber = over goal`, goals: W.dates.map((d) => goalOn(d, "kcal")), fill: kcalFill });
	const kcalKey = `grey = today so far · amber = over goal`;
	const MAC: [string, string, string, string][] = [["protein", "protein_g", "Protein", C.green], ["carbs", "carbs_g", "Carbs", C.amber], ["fat", "fat_g", "Fat", C.purple], ["fiber", "fiber_g", "Fiber", C.sand]];
	let body: string;
	if (W.isToday) {
		const t = tot.get(today), kcal = t?.kcal ?? 0, goal = g.kcal?.target ?? null;
		const left = goal != null ? goal - kcal : null;
		const macros = MAC.map(([m, col, label, color]) => {
			const v = t?.[col] ?? 0, gt = g[m]?.target ?? null;
			return `<div class="mac"><div class="mk"><span>${label}</span><span class="num">${num(v)}${gt ? ` / ${num(gt)}` : ""} g</span></div>${meter(v, gt ?? v, color)}</div>`;
		}).join("");
		const list = c.D.meals.filter((m) => m.logged_at.slice(0, 10) === today);
		const meals = list.length
			? `<ul class="list">${list.map((m) => `<li><span class="lt num">${e(c.clock(m.logged_at.slice(11, 16)))}</span><span class="ln">${e(m.description)}</span><span class="lv num">${num(m.kcal)}</span></li>`).join("")}</ul>`
			: empty("No meals logged today yet");
		body = `<div class="cols"><div class="col">
<div class="row">${stat("Eaten", num(kcal), "kcal", goal ? `of ${num(goal)} goal` : "no kcal goal set")}${left != null ? stat(left >= 0 ? "Left" : "Over", num(Math.abs(left)), "kcal") : ""}</div>
${meter(kcal, goal ?? kcal, kcal > (goal ?? Infinity) * 1.05 ? C.amber : C.accent)}
<div class="macs">${macros}</div></div>
<div class="col"><div class="k">Meals today</div>${meals}</div></div>
${chartOr(chart, `Calories · last 7 days · ${kcalKey}`, "No calories logged in the last 7 days.")}`;
	} else {
		const done = W.dates.filter((d) => d < today && tot.get(d));
		const a = (col: string) => avg(nums(done.map((d) => tot.get(d)![col])));
		const vs = (m: string, col: string) => {
			const ds = done.filter((d) => goalOn(d, m) != null);
			const v = avg(ds.map((d) => (tot.get(d)![col] ?? 0) / goalOn(d, m)!));
			return v == null ? "" : `${Math.round(v * 100)}% of goal`;
		};
		const st = [stat("Calories avg", num(a("kcal")), "kcal", vs("kcal", "kcal")), ...MAC.slice(0, 3).map(([m, col, label]) => stat(`${label} avg`, num(a(col)), "g", vs(m, col)))].join("");
		body = done.length ? `<div class="row r4">${st}</div>${chart}<div class="k">${done.length} of ${W.dates.filter((d) => d < today).length} past days logged · dashed line = calorie goal · ${kcalKey}</div>`
			: empty("No meals logged in this range yet");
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
	const sleepBars = bars(W.dates.map((d) => rows.get(d)?.sleep_h ?? null), { label: `Sleep hours per night, ${W.note}${sg != null ? ", amber = under goal" : ""}`, color: C.purple, h: 48, goals: W.dates.map(() => sg), fill: (v) => (sg != null && v < sg ? C.amber : C.purple) });
	const stages = (r: { deep_h?: number | null; rem_h?: number | null; light_h?: number | null; awake_h?: number | null }) => {
		const parts: [string, number | null | undefined, string][] = [["Deep", r.deep_h, C.blue], ["REM", r.rem_h, C.green], ["Light", r.light_h, C.amber], ["Awake", r.awake_h, "#59606b"]];
		if (parts.every(([, v]) => v == null)) return "";
		return `<div class="stg" role="img" aria-label="${e(parts.map(([k, v]) => `${k} ${dur(v ?? null)}`).join(", "))}">${parts.map(([, v, col]) => `<span style="flex:${v ?? 0};background:${col}"></span>`).join("")}</div>
<div class="stl num">${parts.map(([k, v, col]) => `<span><i style="background:${col}"></i>${k} ${dur(v ?? null)}</span>`).join("")}</div>`;
	};
	const mean = (k: string) => avg(nums(inRange.map((r) => r[k])));
	let body: string, note: string;
	if (W.isToday) {
		const last = rows.get(today) ?? [...D.daily].filter((r) => r.date <= today && r.sleep_h != null).pop();
		if (!last) return card("sleep", "s4", "Sleep & recovery", "today", empty("No sleep or recovery data yet. Connect a wearable or log it by hand."));
		const week = (k: string, p = 0) => { const v = mean(k); return v == null ? "" : `7-day avg ${num(v, p)}`; };
		note = last.date === today ? "last night" : `latest · ${short(last.date)}`;
		body = `<div class="row">${stat("Sleep", e(dur(last.sleep_h)), "", last.bed_time ? `${e(c.clock(last.bed_time))} → ${e(c.clock(last.wake_time))}` : "")}</div>${stages(last)}
<div class="row r3">${stat("Resting HR", num(last.resting_hr), "bpm", week("resting_hr"))}${stat("HRV", num(last.hrv_ms), "ms", week("hrv_ms"))}${stat("Steps", num(rows.get(today)?.steps ?? null), "", last.date === today ? "so far today" : "")}</div>
${chartOr(sleepBars, `Sleep · last 7 nights${g.sleep ? ` · dashed line = ${num(g.sleep.target, 1)} h goal · amber = under goal` : ""}`, "No sleep logged in the last 7 nights.")}`;
	} else {
		if (!inRange.length) return card("sleep", "s4", "Sleep & recovery", e(W.note), empty("No sleep or recovery data in this range yet."));
		note = `${W.note} · averages`;
		body = `<div class="row">${stat("Sleep avg", e(dur(mean("sleep_h"))), "", `${inRange.filter((r) => r.sleep_h != null).length} nights`)}</div>
${stages({ deep_h: mean("deep_h"), rem_h: mean("rem_h"), light_h: mean("light_h"), awake_h: mean("awake_h") })}
<div class="row r3">${stat("Resting HR", num(mean("resting_hr")), "bpm")}${stat("HRV", num(mean("hrv_ms")), "ms")}${stat("Steps", num(avg(nums(inRange.filter((r) => r.date < today).map((r) => r.steps)))), "", "a day")}</div>
${chartOr(sleepBars, `Sleep per night${g.sleep ? ` · dashed line = ${num(g.sleep.target, 1)} h goal · amber = under goal` : ""}`, "No sleep logged in this range.")}`;
	}
	return card("sleep", "s4", "Sleep & recovery", e(note), body);
}

function lifts(c: Ctx) {
	const { D, today, u, W } = c;
	const w = (kg: number | null) => fromKg(kg, u);
	// Session: today's logged one, else the next routine's plan.
	const todaySets = D.sets.filter((s) => s.date === today);
	let session: string;
	if (todaySets.length) {
		const name = todaySets.find((s) => s.routine)?.routine ?? "Workout";
		const groups = new Map<string, Row[]>();
		for (const s of todaySets) if (s.set_type !== "warmup") groups.set(lc(s.exercise), [...(groups.get(lc(s.exercise)) ?? []), s]);
		const rows = [...groups.values()].map((g) => {
			const top = g.reduce((b, s) => ((s.weight_kg ?? 0) > (b.weight_kg ?? 0) ? s : b), g[0]);
			return `<li><span class="ln">${e(g[0].exercise)}</span><span class="lv num">${g.length} × </span><span class="lp num">${e(setText(top, u))}</span></li>`;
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
			? `<div class="sess"><div class="sn" title="${e(r.name)}">${e(r.name)}</div><div class="k">${trainingDay(c) ? "Next session · today" : "Next session"}</div></div><ul class="list ex">${items.map((i) => `<li><span class="ln">${e(i.exercise)}</span><span class="lp num">${e(plan(i))}</span></li>`).join("")}</ul>`
			: empty("No routines yet. Ask your AI to create one, for example \"make me a 3-day full-body routine\".");
	}

	// Week volume: working sets and load x reps, Monday to today, against last week.
	const mon = addDays(today, -wd(today));
	const vol = (from: string, to: string) => {
		const s = D.sets.filter((x) => x.date >= from && x.date <= to && x.set_type !== "warmup");
		return { sessions: new Set(s.map((x) => x.date)).size, sets: s.length, load: s.reduce((t, x) => t + (x.weight_kg ?? 0) * (x.reps ?? 0), 0) };
	};
	const tw = vol(mon, today), lw = vol(addDays(mon, -7), addDays(mon, -1));
	const week = `<div class="row r3">${stat("Sessions", num(tw.sessions), "", `last week ${num(lw.sessions)}`)}${stat("Working sets", num(tw.sets), "", `last week ${num(lw.sets)}`)}${stat("Volume", num(w(tw.load)), u, `last week ${num(w(lw.load))}`)}</div>`;

	// Main lifts: the first exercise of each routine (else the 3 most-trained), best estimated 1RM per session.
	const P = Math.max(W.n, 30), from = addDays(today, -(P - 1));
	const inP = D.sets.filter((s) => s.date >= from && s.date <= today && s.set_type !== "warmup" && s.weight_kg > 0 && s.reps >= 1);
	let main = [...new Set(D.routines.map((r) => D.items.find((i) => i.routine_id === r.id)?.exercise).filter(Boolean).map(lc))];
	if (!main.length) {
		const cnt = new Map<string, number>();
		for (const s of inP) cnt.set(lc(s.exercise), (cnt.get(lc(s.exercise)) ?? 0) + 1);
		main = [...cnt].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
	}
	const prog = main.map((k) => {
		const s = inP.filter((x) => lc(x.exercise) === k);
		if (!s.length) return "";
		const byDay = new Map<string, Row>();
		for (const x of s) { const b = byDay.get(x.date); if (!b || epley(x.weight_kg, x.reps) > epley(b.weight_kg, b.reps)) byDay.set(x.date, x); }
		const days = [...byDay.values()], last = days[days.length - 1];
		const e1 = (x: Row) => w(epley(x.weight_kg, x.reps))!;
		// Change: best e1RM in the last 14 days against the best in the first 14 days of the period (a deload or an
		// easy session on either end does not set the baseline).
		const best = (a: Row[]) => (a.length ? Math.max(...a.map(e1)) : null);
		const early = best(days.filter((x) => x.date < addDays(from, 14))), late = best(days.filter((x) => x.date > addDays(today, -14)));
		const delta = early != null && late != null ? late - early : null;
		return `<div class="lift"><div class="lh"><span class="ln">${e(last.exercise)}</span><span class="num ${delta == null ? "" : delta > 0 ? "up" : delta < 0 ? "down" : ""}">${delta != null ? `${signed(delta, 0)} ${u}` : ""}</span></div>
<div class="ls num">Last session best ${e(setText(last, u))} · e1RM ${num(e1(last))} ${u}</div>${days.length > 1 ? spark(days.map(e1), { label: `${last.exercise} estimated 1RM per session, last ${P} days`, color: C.accent, h: 34 }) : ""}</div>`;
	}).filter(Boolean).join("");

	const body = `<div class="cols"><div class="col">${session}</div><div class="col"><div class="k">This week</div>${week}
<div class="k">Main lifts · estimated 1RM per session · last ${P} days · change = best e1RM, last 2 weeks vs first 2 weeks</div>${prog || empty("No loaded working sets in this range yet")}</div></div>`;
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
		wt = `<div class="row r3">${stat(inR[inR.length - 1] === today ? "Today" : `Latest · ${short(inR[inR.length - 1])}`, num(fromKg(last.kg, u), 1), u, toGoal != null ? `${num(Math.abs(toGoal), 1)} ${u} ${toGoal > 0 ? "to" : "past"} goal` : "")}${stat("Change", `<span class="${good(ch)}">${inR.length > 1 ? signed(ch, 1) : "–"}</span>`, inR.length > 1 ? u : "", `since ${short(inR[0])}`)}${stat("Body fat", num(fat, 1), fat != null ? "%" : "")}</div>
${spark(series, { label: `Weight per day, ${W.note}`, goal: g ? fromKg(g.target, u) : null, h: 60, join: true }) || `<div class="k">One weigh-in in this range: the chart starts with the second.</div>`}`;
	} else wt = empty("No weigh-ins in this range yet");

	// Blood pressure: the latest reading, its category, and the range average.
	const bp = D.body.filter((r) => r.systolic != null && r.measured_at.slice(0, 10) >= W.start);
	const latestBp = bp[bp.length - 1] ?? D.body.filter((r) => r.systolic != null).pop();
	let bps: string;
	if (latestBp) {
		// AHA categories (adults): Normal <120 and <80; Elevated 120-129 and <80; Stage 1 130-139 or 80-89; Stage 2 >=140 or >=90.
		const cat = (s: number, d: number) => (s >= 140 || d >= 90 ? pill("Stage 2", "bad") : s >= 130 || d >= 80 ? pill("Stage 1", "warn") : s >= 120 ? pill("Elevated", "warn") : pill("Normal", "ok"));
		const aS = avg(bp.map((r) => r.systolic)), aD = avg(bp.map((r) => r.diastolic));
		bps = `<div class="bp"><div class="v num"><span class="n">${num(latestBp.systolic)} / ${num(latestBp.diastolic)}</span><small>mmHg</small></div>${cat(latestBp.systolic, latestBp.diastolic)}</div>
<div class="s num">${e(short(latestBp.measured_at.slice(0, 10)))}${bp.length ? ` · ${bp.length} reading${bp.length > 1 ? "s" : ""} in range, avg ${num(aS)} / ${num(aD)}` : " · none in this range"}</div>`;
	} else bps = empty("No blood pressure readings yet");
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
		list.push(`<li><span class="ln">${e(name)}</span><span class="lp num">${e(paused ? "" : dose)}</span>${st}</li>`);
	}
	// Adherence over the range (today's open doses do not count), and the last 7 days as dots.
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
			return `<span class="dot ${cls}" title="${e(`${short(d)}: ${cls === "ok" ? "taken" : cls === "miss" ? "missed" : cls === "open" ? "due" : "not scheduled"}`)}"></span>`;
		}).join("");
		return pct == null && !dots.includes("dot ok") ? "" : `<div class="adh"><span class="ln">${e(name)}</span><span class="dots">${dots}</span><span class="num pc">${pct == null ? "–" : `${pct}%`}</span></div>`;
	}).filter(Boolean).join("");
	const head = `<div class="adh hdr"><span></span><span class="dots">${last7.map((d) => `<span>${WEEKDAYS[wd(d)][0]}</span>`).join("")}</span><span class="pc">${W.isToday ? "7 d" : `${W.n} d`}</span></div>`;
	return card("meds", "s4", "Meds", "today",
		`<ul class="list meds">${list.join("") || `<li>${empty("Nothing scheduled today")}</li>`}</ul><div class="k">Adherence · dots = last 7 days · % = ${e(W.isToday ? "last 7 days" : W.note)}</div>${head}${rows}
<div class="legend"><span><i class="dot ok"></i>taken</span><span><i class="dot miss"></i>missed</span><span><i class="dot open"></i>due</span><span><i class="dot off"></i>off</span></div>`);
}

function bloodwork(c: Ctx) {
	const labs = c.D.labs;
	if (!labs.length) return card("labs", "s12", "Bloodwork", "", empty("No lab results yet. Give your AI a lab report and ask it to log the results."));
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
		tiles.push(`<button type="button" class="mk-t${f === "high" || f === "low" ? " flag" : ""}" data-panel="bw-${i}" aria-expanded="false" aria-controls="bw-${i}"><span class="gp">${e(r.grp ?? "")}</span><span class="mn">${e(name)}</span><span class="mv num"><span class="n">${e(labText(r.value_text))}</span>${r.unit ? `<small>${e(r.unit)}</small>` : ""}</span>${p}</button>`);
		const ref = r.ref_low != null || r.ref_high != null ? `reference ${r.ref_low ?? "–"} to ${r.ref_high ?? "–"}${r.unit ? ` ${r.unit}` : ""}` : "no reference range";
		const hist = rs.map((x) => `<li><span class="lt num">${e(short(x.date))} ${e(x.date.slice(0, 4))}</span><span class="ln num">${e(labText(x.value_text))}${x.unit ? ` ${e(x.unit)}` : ""}</span>${(() => { const fx = flagOf(x); return fx ? pill(PILL[fx][0], PILL[fx][1]) : ""; })()}</li>`).join("");
		panels.push(`<div class="bwp" id="bw-${i}" hidden><div class="mk"><strong>${e(name)}</strong><span class="note">${rs.length} test${rs.length > 1 ? "s" : ""} · ${e(ref)}${rs.length > 1 ? " · shaded band = reference range" : ""}</span></div>
${rs.length > 1 ? spark(rs.map((x) => x.value), { label: `${name} over time`, band: [r.ref_low, r.ref_high], h: 70 }) : ""}<ul class="list">${hist}</ul></div>`);
	});
	const flagged = order.filter((k) => { const f = flagOf(by.get(k)!.at(-1)!); return f === "high" || f === "low"; }).length;
	return card("labs", "s12", "Bloodwork", `latest test ${e(short(lastDate))} ${e(lastDate.slice(0, 4))} · ${flagged ? `${flagged} out of range · ` : ""}tap a marker for its trend`,
		`<div class="bw">${tiles.join("")}</div>${panels.join("")}`);
}

// A plain lab number gets thousands separators (123456.789 -> 123,456.789); "<5", "1,234" and text stay as written.
const labText = (t: string) => (/^-?\d{4,}(\.\d+)?$/.test(t) ? labNumber(t).toLocaleString("en-US", { maximumFractionDigits: 6 }) : t);

// --- Style and script ---

const CSS = `${TOKENS_CSS}
${TZ_CSS}
body{line-height:1.35}.num{font-variant-numeric:tabular-nums}
h1,h2{margin:0}ul{margin:0;padding:0;list-style:none}
${TOPBAR_CSS}
.wrap{padding:16px 16px 48px}
.shell{max-width:1440px;margin:0 auto;background:#1a1d22;border-radius:28px;display:flex;flex-wrap:wrap;overflow:hidden}
aside{flex:1 1 260px;max-width:100%;background:#16181c;padding:28px 20px;display:flex;flex-direction:column;gap:24px}
main{flex:999 1 720px;min-width:0;padding:28px;display:flex;flex-direction:column;gap:20px}
.side-sec{display:flex;flex-direction:column;gap:8px}.side-sec.foot{margin-top:auto}
.sh{display:flex;justify-content:space-between;font-size:13px;color:${C.muted}}
.tasks{display:flex;flex-direction:column;gap:8px}
.task{display:flex;align-items:center;gap:12px;background:#1f2228;border-radius:16px;padding:10px 14px;min-height:62px}
.task a>div{flex:1;min-width:0}
.task>a{flex:1;display:flex;align-items:center;gap:12px;color:inherit;text-decoration:none;min-height:42px;border-radius:12px}
.stt{flex:none;font-size:12px;font-weight:600;color:${C.muted}}.task.done .stt{color:${C.green}}.task.setup .tt{color:${C.muted}}
.tt{font-size:14px;font-weight:600}.ts{font-size:12px;color:${C.muted};margin-top:2px}
.src{display:flex;justify-content:space-between;font-size:13px;padding:3px 2px}.src i{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px}.src .num{color:${C.muted}}
.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;color:${C.muted};word-break:break-all}
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
h1{font-size:28px;font-weight:700;letter-spacing:-.01em}.sub{font-size:13px;color:${C.muted};margin-top:4px}
.seg{display:inline-flex;background:#16181c;border-radius:14px;padding:4px;gap:2px}
.seg a{border-radius:10px;padding:0 14px;min-height:var(--tap);display:grid;place-items:center;color:${C.muted};font-size:13px;font-weight:600;text-decoration:none}
.seg a[aria-current]{background:#2f343c;color:${C.text}}
.g{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:16px;align-items:start}
.s4{grid-column:span 4}.s8{grid-column:span 8}.s12{grid-column:span 12}
.gc{display:flex;flex-direction:column;gap:16px;min-width:0}.tzw{max-width:1440px;margin:0 auto 14px}
.card{background:#23272e;border-radius:22px;padding:18px 20px;display:flex;flex-direction:column;gap:12px;min-width:0;container-type:inline-size}
.hd{display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap}
.note{font-size:12px;color:${C.muted}}
.k{font-size:12px;color:${C.muted}}
.row{display:flex;gap:16px 24px;flex-wrap:wrap}.row.r3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.row.r4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
.st{min-width:0;container-type:inline-size}.row:not(.r3):not(.r4)>.st{flex:1 1 140px}
.st .v{font-size:clamp(15px,22cqi,26px)}
.st .v,.bp .v{font-weight:700;display:flex;flex-wrap:wrap;align-items:baseline;column-gap:4px;min-width:0}
.v .n,.mv .n{white-space:nowrap}
.st small,.bp small,.mv small{font-size:12px;font-weight:500;color:${C.muted};white-space:nowrap}
.st .s{font-size:12px;color:${C.muted};margin-top:2px}
.up{color:${C.green}}.down{color:${C.amber}}
.cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}.col{display:flex;flex-direction:column;gap:12px;min-width:0}
.bar{display:block;height:8px;border-radius:4px;background:${C.track};overflow:hidden}.bar>span{display:block;height:100%;border-radius:4px}
.macs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}.mk{display:flex;justify-content:space-between;gap:8px;font-size:13px;margin-bottom:5px;flex-wrap:wrap}
.list li{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid #2c3038;font-size:13px}
.list .lt{color:${C.muted};flex:none;min-width:58px}.list .ln{flex:1;min-width:0;overflow-wrap:break-word;hyphens:auto}.list .lv{color:${C.muted};flex:none}.list .lp{color:${C.muted};flex:none;text-align:right}
.list.ex .ln{font-weight:600}.list.meds .ln{font-weight:600}
.sess{display:flex;flex-direction:column;gap:2px;min-width:0}.sn{font-size:18px;font-weight:700;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:break-word}
.ch{width:100%;display:block}
.stg{display:flex;height:10px;border-radius:5px;overflow:hidden;gap:2px}
.stl{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:${C.muted}}.stl i,.legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px}
.lift{display:flex;flex-direction:column;gap:4px;padding-top:8px;border-top:1px solid #2c3038}.lh{display:flex;justify-content:space-between;gap:12px;font-weight:600}.lh>.num{white-space:nowrap}.ls{font-size:12px;color:${C.muted}}
.div{height:1px;background:#2c3038}
.bp{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.bp .v{font-size:26px}.s{font-size:12px;color:${C.muted}}
.pill{font-size:11px;font-weight:600;border-radius:999px;padding:3px 9px;white-space:nowrap;flex:none}
.pill.ok{color:${C.green};background:rgba(62,207,142,.12)}.pill.warn{color:${C.amber};background:rgba(242,184,75,.13)}.pill.bad{color:${C.red};background:rgba(239,111,140,.14)}
.pill.info{color:#9db3ff;background:rgba(108,140,255,.14)}.pill.off{color:${C.muted};background:#2a2e35}
.adh{display:grid;grid-template-columns:minmax(7rem,1fr) auto 44px;gap:4px 10px;align-items:center;font-size:13px}.adh .ln{font-weight:600;overflow-wrap:break-word;hyphens:auto;min-width:0}
.adh.hdr{font-size:11px;color:${C.muted}}.dots{display:grid;grid-template-columns:repeat(7,18px);gap:5px;text-align:center}.pc{text-align:right;color:${C.muted}}
.dot{display:inline-block;width:18px;height:18px;border-radius:6px}.dot.ok{background:${C.green}}.dot.miss{background:${C.amber}}.dot.open{border:2px solid ${C.blue}}.dot.off{background:#2a2e35;box-shadow:inset 0 0 0 1px #4a505a}
.legend{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:${C.muted}}.legend i.dot{width:10px;height:10px;border-radius:3px;vertical-align:-1px}
.bw{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:8px}
.mk-t{border:0;cursor:pointer;font:inherit;text-align:left;background:#1d2026;border-radius:14px;padding:10px 12px;display:flex;flex-direction:column;align-items:flex-start;gap:4px;color:${C.text};min-width:0}
.mk-t.flag{box-shadow:inset 0 0 0 1.5px rgba(239,111,140,.5)}.mk-t[aria-expanded=true]{box-shadow:inset 0 0 0 2px ${C.blue}}
.mk-t:focus-visible,.seg a:focus-visible{outline:2px solid ${C.accent};outline-offset:2px}
.gp{font-size:12px;color:${C.muted}}.mn{font-size:12px;color:#c9ced6;min-height:30px;display:flex;align-items:center;overflow-wrap:break-word;max-width:100%}.mv{font-size:17px;font-weight:700;display:flex;flex-wrap:wrap;align-items:baseline;column-gap:4px;max-width:100%}
.bwp{grid-column:1/-1;background:#1d2026;border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:8px}
.empty{font-size:13px;color:${C.muted};background:#1d2026;border-radius:12px;padding:14px}
@media (max-width:1180px){.s4,.s8{grid-column:span 12}}
@container (max-width:420px){.adh{grid-template-columns:minmax(0,1fr) auto}.adh .ln{grid-column:1/-1}.adh.hdr>span:first-child{display:none}}
@media (max-width:640px){.wrap{padding:14px 0 0}.tzw{margin:0 16px 14px}.shell{border-radius:0}main{padding:20px 16px}aside{padding:20px 16px}.cols{grid-template-columns:minmax(0,1fr)}.row.r4{grid-template-columns:repeat(2,minmax(0,1fr))}.seg{width:100%}.seg a{flex:1;padding:0 6px}h1{font-size:24px}.card{padding:16px}.side-sec.foot{margin-top:0}}`;

// Bloodwork: a marker tile opens its trend panel (one at a time), moved into the grid right after the tapped tile's row.
const SCRIPT = `document.querySelectorAll(".mk-t").forEach(function(b){b.addEventListener("click",function(){var open=b.getAttribute("aria-expanded")==="true";document.querySelectorAll(".mk-t").forEach(function(x){x.setAttribute("aria-expanded","false");document.getElementById(x.dataset.panel).hidden=true});if(!open){b.setAttribute("aria-expanded","true");var p=document.getElementById(b.dataset.panel),end=b;document.querySelectorAll(".mk-t").forEach(function(x){if(x.offsetTop===b.offsetTop)end=x});end.after(p);p.hidden=false;p.scrollIntoView({block:"nearest",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"})}})});`;
