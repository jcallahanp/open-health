// Wearable ingest: POST /ingest/apple-health (Health Auto Export "REST API" automation, JSON) and
// POST /ingest/health-connect (HC Webhook app, JSON). Payload formats and their sources: docs/DESIGN.md "Wearable ingest".
// - Auth: the ingest token (settings), as `Authorization: Bearer <token>` or `?token=`; SHA-256 compared in constant time.
//   Failed attempts limited per IP (KV counter, only written on a failure). Demo mode: 403 (read-only demo).
// - Body <= 5 MB (413), JSON (400). One pass over the payload, then one atomic db.batch.
// - Daily values: steps / active kcal summed, resting HR / HRV / VO2 max averaged over the day's records
//   (ingest_samples, keyed by vendor record, so a resend changes nothing); sleep per night; weight and body fat as body
//   readings (one per source and minute) plus the day's latest as the daily value. Only fields the payload carries are
//   written. Unknown metrics are counted and ignored. Every authorised request is recorded in ingest_log.
import { isDemo } from "./auth";
import { hashToken } from "./settings";
import { getSettings, KG_PER_LB, localTime, round } from "./util";

export const INGEST_ROUTES: Record<string, Source> = { "/ingest/apple-health": "apple_health", "/ingest/health-connect": "health_connect" };
type Source = "apple_health" | "health_connect";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FAILS = 30; // per IP per 10 minutes: generous for a misconfigured app, useless for guessing a 256-bit token
const FAIL_WINDOW_S = 600;
const ROWS_PER_STMT = 2000; // rows per json_each parameter (one bound string, well under D1's 2 MB)

type SampleKind = "steps" | "active_kcal" | "resting_hr" | "hrv_ms" | "vo2max";
const BOUNDS: Record<SampleKind, [number, number]> = {
	steps: [0, 100000], active_kcal: [0, 10000], resting_hr: [20, 200], hrv_ms: [1, 400], vo2max: [10, 95],
};
type Reading = { weight_kg?: number; body_fat_pct?: number; systolic?: number; diastolic?: number };
type Night = { date: string; sleep_h: number; deep_h: number | null; rem_h: number | null; light_h: number | null; awake_h: number | null; bed_time: string | null; wake_time: string | null };
type Stage = "deep" | "rem" | "light" | "asleep" | "awake" | "inbed";
type Seg = { start: number; end: number; stage: Stage };

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// --- Request ---

export async function ingest(request: Request, env: Env, source: Source) {
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
	if (isDemo(env)) return json(403, { error: "This is the read-only demo: ingest is off." });

	const token = bearer(request) ?? new URL(request.url).searchParams.get("token");
	if (!(await tokenOk(env, token))) {
		const key = `ratelimit:ingest:${request.headers.get("cf-connecting-ip") ?? "unknown"}`;
		const fails = Number((await env.OAUTH_KV.get(key)) ?? 0);
		if (fails >= MAX_FAILS) return json(429, { error: "Too many failed attempts. Wait 10 minutes." });
		await env.OAUTH_KV.put(key, String(fails + 1), { expirationTtl: FAIL_WINDOW_S });
		return json(401, { error: token ? "Wrong or old ingest token. Copy the current one from Settings." : "Missing ingest token: send the header Authorization: Bearer <token>." });
	}

	const log = (records: number, ignored: number, error: string | null) =>
		env.DB.prepare("INSERT INTO ingest_log (received_at, source, records, error, ignored) VALUES (?, ?, ?, ?, ?)")
			.bind(new Date().toISOString().slice(0, 19) + "Z", source, records, error, ignored);
	const refuse = async (status: number, error: string) => {
		await log(0, 0, error).run();
		return json(status, { error });
	};

	if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return refuse(413, "Body larger than 5 MB. Export fewer days per request (or turn on batch requests).");
	const raw = await request.arrayBuffer();
	if (raw.byteLength > MAX_BYTES) return refuse(413, "Body larger than 5 MB. Export fewer days per request (or turn on batch requests).");
	let body: any;
	try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return refuse(400, "Body is not JSON. Choose the JSON export format."); }
	if (!body || typeof body !== "object" || Array.isArray(body)) return refuse(400, "Body must be a JSON object.");
	if (source === "apple_health" && (!body.data || typeof body.data !== "object")) {
		return refuse(400, "Not a Health Auto Export payload: no top-level \"data\" object. Choose JSON as the export format.");
	}

	const { timezone } = await getSettings();
	const p = new Parsed(timezone);
	if (source === "apple_health") parseAppleHealth(body.data, p);
	else parseHealthConnect(body, p);

	const stmts = writes(env, source, p);
	stmts.push(log(p.records, p.ignored, null));
	await env.DB.batch(stmts);

	return json(200, {
		ok: true, source, records: p.records, timezone,
		written: { samples: p.samples.size, days: p.days().length, nights: p.nights.size, readings: p.readings.size },
		ignored: { count: p.ignored, unknown: Object.fromEntries(p.unknown), skipped: p.skipped },
	});
}

function bearer(request: Request) {
	const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
	return m ? m[1] : null;
}

async function tokenOk(env: Env, token: string | null) {
	if (!token) return false;
	const stored = await env.DB.prepare("SELECT value FROM settings WHERE key = 'ingest_token_hash'").first<string>("value");
	if (!stored) return false;
	const enc = new TextEncoder(), a = enc.encode(await hashToken(token)), b = enc.encode(stored);
	return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

// --- What a payload holds, in stored form ---

class Parsed {
	samples = new Map<string, [SampleKind, string, string, number]>(); // kind|key -> [kind, key, date, value]
	readings = new Map<string, Reading>(); // local measured_at -> values (one row per minute)
	nights = new Map<string, Night>(); // date -> the longest sleep ending that day
	kinds = new Set<string>(); // daily_metrics columns this payload fills from samples
	records = 0;
	ignored = 0;
	skipped = 0;
	unknown = new Map<string, number>();
	constructor(public tz: string) {}

	local(ms: number) { return localTime(this.tz, ms); }
	skip() { this.skipped++; this.ignored++; }
	ignore(name: string, n: number) { this.unknown.set(name, (this.unknown.get(name) ?? 0) + n); this.ignored += n; this.records += n; }

	sample(kind: SampleKind, key: string, date: string | null, v: unknown) {
		const [lo, hi] = BOUNDS[kind];
		if (!date || typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) return this.skip();
		this.samples.set(`${kind}|${key}`, [kind, key, date, v]);
		this.kinds.add(kind);
	}
	reading(at: string | null, r: Reading) {
		const ok = (v: number | undefined, lo: number, hi: number) => v === undefined || (Number.isFinite(v) && v >= lo && v <= hi);
		if (!at || !ok(r.weight_kg, 20, 400) || !ok(r.body_fat_pct, 2, 75) || !ok(r.systolic, 60, 260) || !ok(r.diastolic, 30, 160)
			|| (r.systolic !== undefined) !== (r.diastolic !== undefined) || (r.systolic !== undefined && r.diastolic! >= r.systolic)) return this.skip();
		this.readings.set(at, { ...this.readings.get(at), ...r });
	}
	night(n: Night | null) {
		if (!n || !(n.sleep_h > 0 && n.sleep_h <= 24)) return this.skip();
		const had = this.nights.get(n.date);
		if (!had || n.sleep_h > had.sleep_h) this.nights.set(n.date, n);
	}
	// Dates whose daily weight / body fat come from this payload's readings.
	days() { return [...new Set([...this.readings].filter(([, r]) => r.weight_kg !== undefined || r.body_fat_pct !== undefined).map(([at]) => at.slice(0, 10)))]; }
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const hm = (local: string | null) => (local ? local.slice(11, 16) : null);
const r1 = (v: number | null) => (v == null ? null : round(v, 2));

// Sleep segments -> one night: stage hours, bed and wake time (local), dated by the local wake date.
function nightOf(segs: Seg[], p: Parsed): Night | null {
	if (!segs.length) return null;
	const h = (s: Stage) => segs.filter((x) => x.stage === s).reduce((a, x) => a + (x.end - x.start) / 3600000, 0);
	const staged = segs.some((x) => x.stage === "deep" || x.stage === "rem" || x.stage === "light");
	const awake = h("awake"), asleep = h("deep") + h("rem") + h("light") + h("asleep");
	const start = Math.min(...segs.map((x) => x.start)), end = Math.max(...segs.map((x) => x.end));
	const wake = p.local(end);
	return {
		date: wake.slice(0, 10), sleep_h: round(asleep, 2), deep_h: staged ? r1(h("deep")) : null, rem_h: staged ? r1(h("rem")) : null,
		light_h: staged ? r1(h("light")) : null, awake_h: segs.some((x) => x.stage === "awake") ? r1(awake) : null, bed_time: hm(p.local(start)), wake_time: hm(wake),
	};
}

// --- Apple Health: Health Auto Export ---
// {"data": {"metrics": [{"name", "units", "data": [{"date": "2024-02-06 14:30:00 -0800", "qty", "source"}]}], "workouts": [...]}}

// "yyyy-MM-dd HH:mm:ss Z" -> { ms, day }; day = the date as written when the time is midnight (a day or hour bucket
// HAE already grouped on the phone's calendar), else the local date in the owner's time zone.
function haeTime(v: unknown, p: Parsed): { ms: number; local: string; day: string } | null {
	if (typeof v !== "string") return null;
	const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*(?:([+-])(\d{2}):?(\d{2})|Z)?$/.exec(v.trim());
	if (!m) return null;
	const [, y, mo, d, hh, mi, ss, sign, oh, om] = m;
	let ms = Date.UTC(+y, +mo - 1, +d, +hh, +mi, +(ss ?? 0));
	if (!Number.isFinite(ms) || +mo > 12 || +d > 31 || +hh > 23 || +mi > 59) return null;
	if (sign) ms -= (sign === "-" ? -1 : 1) * (+oh * 60 + +om) * 60000;
	const local = p.local(ms);
	return { ms, local, day: hh === "00" && mi === "00" && (ss ?? "00") === "00" ? `${y}-${mo}-${d}` : local.slice(0, 10) };
}

const HAE_SAMPLES: Record<string, SampleKind> = {
	step_count: "steps", active_energy: "active_kcal", resting_heart_rate: "resting_hr", heart_rate_variability: "hrv_ms",
	vo2max: "vo2max", vo2_max: "vo2max",
};
const HAE_STAGE: Record<string, Stage> = { core: "light", deep: "deep", rem: "rem", asleep: "asleep", unspecified: "asleep", awake: "awake", "in bed": "inbed", inbed: "inbed" };

function parseAppleHealth(data: any, p: Parsed) {
	for (const m of Array.isArray(data.metrics) ? data.metrics : []) {
		const name = String(m?.name ?? "(no name)"), units = String(m?.units ?? "").toLowerCase();
		const rows: any[] = Array.isArray(m?.data) ? m.data : [];
		const kind = HAE_SAMPLES[name];
		if (kind) {
			// Energy may be exported in kJ (iPhone set to kilojoules).
			const f = kind === "active_kcal" && units === "kj" ? 1 / 4.184 : 1;
			for (const r of rows) {
				p.records++;
				const t = haeTime(r?.date, p), q = num(r?.qty);
				p.sample(kind, `${r?.date}|${r?.source ?? ""}`, t?.day ?? null, q === undefined ? q : q * f);
			}
		} else if (name === "weight_body_mass") {
			const f = units === "kg" ? 1 : units === "lb" || units === "lbs" ? KG_PER_LB : units === "g" ? 0.001 : NaN;
			for (const r of rows) {
				p.records++;
				const q = num(r?.qty);
				p.reading(haeTime(r?.date, p)?.local ?? null, { weight_kg: q === undefined ? NaN : round(q * f, 2) });
			}
		} else if (name === "body_fat_percentage") {
			for (const r of rows) {
				p.records++;
				p.reading(haeTime(r?.date, p)?.local ?? null, { body_fat_pct: num(r?.qty) ?? NaN });
			}
		} else if (name === "blood_pressure") {
			for (const r of rows) {
				p.records++;
				const s = num(r?.systolic), d = num(r?.diastolic);
				p.reading(haeTime(r?.date, p)?.local ?? null, { systolic: s === undefined ? NaN : Math.round(s), diastolic: d === undefined ? NaN : Math.round(d) });
			}
		} else if (name === "sleep_analysis") {
			haeSleep(rows, units, p);
		} else {
			p.ignore(name, rows.length || 1);
		}
	}
	if (Array.isArray(data.workouts) && data.workouts.length) p.ignore("workouts", data.workouts.length);
	for (const k of Object.keys(data)) if (k !== "metrics" && k !== "workouts" && Array.isArray(data[k]) && data[k].length) p.ignore(k, data[k].length);
}

// Summarized (one entry per night: totalSleep/asleep/core/deep/rem/awake hours, sleepStart/sleepEnd) or not
// (one entry per segment: startDate/endDate + value "Core" | "Deep" | "REM" | "Awake" | "Asleep" | "In Bed").
function haeSleep(rows: any[], units: string, p: Parsed) {
	const f = units === "min" ? 1 / 60 : 1;
	const segs: Seg[] = [];
	for (const r of rows) {
		p.records++;
		if (typeof r?.value === "string") {
			const a = haeTime(r.startDate ?? r.start, p), b = haeTime(r.endDate ?? r.end, p), stage = HAE_STAGE[r.value.toLowerCase()];
			if (!a || !b || !stage || b.ms <= a.ms) { p.skip(); continue; }
			segs.push({ start: a.ms, end: b.ms, stage });
			continue;
		}
		const h = (k: string) => { const v = num(r?.[k]); return v === undefined ? null : round(v * f, 2); };
		const deep = h("deep"), rem = h("rem"), core = h("core"), asleep = h("asleep"), awake = h("awake");
		const total = h("totalSleep") ?? ((deep ?? 0) + (rem ?? 0) + (core ?? 0) + (asleep ?? 0));
		const day = haeTime(r?.date, p), start = haeTime(r?.sleepStart ?? r?.inBedStart, p), end = haeTime(r?.sleepEnd ?? r?.inBedEnd, p);
		const staged = deep != null || rem != null || core != null;
		p.night(day ? {
			date: day.day, sleep_h: round(total, 2), deep_h: staged ? deep ?? 0 : null, rem_h: staged ? rem ?? 0 : null, light_h: staged ? core ?? 0 : null,
			awake_h: awake, bed_time: hm(start?.local ?? null), wake_time: hm(end?.local ?? null),
		} : null);
	}
	// Segments: one night = a run of segments with gaps under 2 hours.
	segs.sort((a, b) => a.start - b.start);
	let run: Seg[] = [], end = -Infinity;
	for (const s of [...segs, null]) {
		if (!s || s.start > end + 2 * 3600000) {
			if (run.length) p.night(nightOf(run.filter((x) => x.stage !== "inbed"), p)); // "In Bed" alone says nothing about sleep
			run = []; end = -Infinity;
		}
		if (s) { run.push(s); end = Math.max(end, s.end); }
	}
}

// --- Android: Health Connect Webhook (mcnaveen/health-connect-webhook) ---
// {"timestamp", "app_version", "timezone", "steps": [{"count", "start_time", "end_time", "metadata": {"id", ...}}], ...}
// Times ISO-8601 with Z or an offset.

function isoTime(v: unknown, p: Parsed) {
	if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
	const ms = Date.parse(v);
	return Number.isFinite(ms) ? { ms, local: p.local(ms) } : null;
}
// Health Connect SleepSessionRecord stage constants (androidx), sent as their number in text; names also accepted.
const HC_STAGE: Record<string, Stage | null> = {
	"0": null, unknown: null, "1": "awake", awake: "awake", "2": "asleep", sleeping: "asleep", "3": null, out_of_bed: null,
	"4": "light", light: "light", "5": "deep", deep: "deep", "6": "rem", rem: "rem", "7": "awake", awake_in_bed: "awake",
};
const HC_SAMPLES: Record<string, { kind: SampleKind; value: (r: any) => unknown; time: string }> = {
	steps: { kind: "steps", value: (r) => r.count, time: "start_time" },
	active_calories: { kind: "active_kcal", value: (r) => r.calories, time: "start_time" },
	resting_heart_rate: { kind: "resting_hr", value: (r) => r.bpm, time: "time" },
	heart_rate_variability: { kind: "hrv_ms", value: (r) => r.avg ?? r.rmssd_millis, time: "time" },
	vo2_max: { kind: "vo2max", value: (r) => r.ml_per_kg_per_min, time: "time" },
};
const HC_META = new Set(["timestamp", "app_version", "timezone"]);

function parseHealthConnect(body: any, p: Parsed) {
	for (const [name, rows] of Object.entries<any>(body)) {
		if (HC_META.has(name)) continue;
		if (!Array.isArray(rows)) { p.ignore(name, 1); continue; }
		const s = HC_SAMPLES[name];
		if (s) {
			for (const r of rows) {
				p.records++;
				const t = isoTime(r?.[s.time], p);
				// Raw records carry metadata.id (an edit is resent with the same id); N-minute or daily buckets do not
				// and are keyed by their start, so a rebuilt bucket replaces the old one.
				p.sample(s.kind, String(r?.metadata?.id ?? r?.[s.time]), t ? t.local.slice(0, 10) : null, num(s.value(r ?? {})));
			}
		} else if (name === "weight") {
			for (const r of rows) { p.records++; p.reading(isoTime(r?.time, p)?.local ?? null, { weight_kg: num(r?.kilograms) === undefined ? NaN : round(r.kilograms, 2) }); }
		} else if (name === "body_fat") {
			for (const r of rows) { p.records++; p.reading(isoTime(r?.time, p)?.local ?? null, { body_fat_pct: num(r?.percentage) ?? NaN }); }
		} else if (name === "blood_pressure") {
			for (const r of rows) {
				p.records++;
				const sy = num(r?.systolic), di = num(r?.diastolic);
				p.reading(isoTime(r?.time, p)?.local ?? null, { systolic: sy === undefined ? NaN : Math.round(sy), diastolic: di === undefined ? NaN : Math.round(di) });
			}
		} else if (name === "sleep") {
			for (const r of rows) {
				p.records++;
				const end = isoTime(r?.session_end_time, p), dur = num(r?.duration_seconds);
				if (!end || !dur || dur <= 0) { p.skip(); continue; }
				const segs: Seg[] = [];
				for (const st of Array.isArray(r.stages) ? r.stages : []) {
					const a = isoTime(st?.start_time, p), b = isoTime(st?.end_time, p), stage = HC_STAGE[String(st?.stage ?? "").toLowerCase()];
					if (a && b && stage && b.ms > a.ms) segs.push({ start: a.ms, end: b.ms, stage });
				}
				// No usable stages: the whole session counts as sleep.
				if (!segs.some((x) => x.stage !== "awake")) segs.push({ start: end.ms - dur * 1000, end: end.ms, stage: "asleep" });
				const n = nightOf(segs, p);
				if (n) n.bed_time = hm(p.local(end.ms - dur * 1000));
				p.night(n);
			}
		} else {
			p.ignore(name, rows.length || 1);
		}
	}
}

// --- Writes (one atomic batch; lists go in as one JSON parameter each, expanded with json_each) ---

function chunks<T>(xs: T[]) {
	const out: T[][] = [];
	for (let i = 0; i < xs.length; i += ROWS_PER_STMT) out.push(xs.slice(i, i + ROWS_PER_STMT));
	return out;
}

const SAMPLE_COLS: Record<SampleKind, string> = {
	steps: "CAST(ROUND(SUM(CASE WHEN kind = 'steps' THEN value END)) AS INTEGER)",
	active_kcal: "ROUND(SUM(CASE WHEN kind = 'active_kcal' THEN value END), 1)",
	resting_hr: "ROUND(AVG(CASE WHEN kind = 'resting_hr' THEN value END), 1)",
	hrv_ms: "ROUND(AVG(CASE WHEN kind = 'hrv_ms' THEN value END), 1)",
	vo2max: "ROUND(AVG(CASE WHEN kind = 'vo2max' THEN value END), 1)",
};

function writes(env: Env, source: Source, p: Parsed) {
	const now = new Date().toISOString().slice(0, 19) + "Z";
	const db = env.DB, out: D1PreparedStatement[] = [];

	// 1. Vendor records, then each touched day's totals / averages rebuilt from all its records (only the columns this
	//    payload carries; a day without such records keeps what it had).
	const samples = [...p.samples.values()];
	for (const part of chunks(samples)) {
		out.push(db.prepare(`INSERT INTO ingest_samples (source, kind, key, date, value)
SELECT ?1, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]') FROM json_each(?2) j WHERE true
ON CONFLICT (source, kind, key) DO UPDATE SET date = excluded.date, value = excluded.value`).bind(source, JSON.stringify(part)));
	}
	const kinds = (Object.keys(SAMPLE_COLS) as SampleKind[]).filter((k) => p.kinds.has(k));
	if (kinds.length) {
		const dates = [...new Set(samples.map((s) => s[2]))];
		for (const part of chunks(dates)) {
			out.push(db.prepare(`INSERT INTO daily_metrics (date, ${kinds.join(", ")}, source, updated_at)
SELECT date, ${kinds.map((k) => SAMPLE_COLS[k]).join(", ")}, ?1, ?3 FROM ingest_samples WHERE source = ?1 AND date IN (SELECT value FROM json_each(?2)) GROUP BY date
ON CONFLICT (date) DO UPDATE SET ${kinds.map((k) => `${k} = COALESCE(excluded.${k}, ${k})`).join(", ")}, source = excluded.source, updated_at = excluded.updated_at`)
				.bind(source, JSON.stringify(part), now));
		}
	}

	// 2. Body readings: one row per source and minute; a resend fills in / replaces only the values it carries.
	const readings = [...p.readings].map(([at, r]) => [at, r.weight_kg ?? null, r.body_fat_pct ?? null, r.systolic ?? null, r.diastolic ?? null]);
	for (const part of chunks(readings)) {
		out.push(db.prepare(`INSERT INTO body_readings (entry_id, measured_at, weight_kg, body_fat_pct, systolic, diastolic, source, created_at)
SELECT 'ingest:' || ?1 || ':' || json_extract(j.value, '$[0]'), json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'),
  json_extract(j.value, '$[3]'), json_extract(j.value, '$[4]'), ?1, ?3 FROM json_each(?2) j WHERE true
ON CONFLICT (entry_id) WHERE entry_id GLOB 'ingest:*' DO UPDATE SET weight_kg = COALESCE(excluded.weight_kg, weight_kg),
  body_fat_pct = COALESCE(excluded.body_fat_pct, body_fat_pct), systolic = COALESCE(excluded.systolic, systolic), diastolic = COALESCE(excluded.diastolic, diastolic)`)
			.bind(source, JSON.stringify(part), now));
	}
	// The day's weight / body fat = this source's latest reading that day.
	for (const part of chunks(p.days())) {
		const latest = (col: string) => `(SELECT ${col} FROM body_readings WHERE entry_id GLOB 'ingest:' || ?1 || ':*' AND ${col} IS NOT NULL AND measured_at >= d.value AND measured_at < d.value || 'U' ORDER BY measured_at DESC LIMIT 1)`;
		out.push(db.prepare(`INSERT INTO daily_metrics (date, weight_kg, body_fat_pct, source, updated_at)
SELECT d.value, ${latest("weight_kg")}, ${latest("body_fat_pct")}, ?1, ?3 FROM json_each(?2) d WHERE true
ON CONFLICT (date) DO UPDATE SET weight_kg = COALESCE(excluded.weight_kg, weight_kg), body_fat_pct = COALESCE(excluded.body_fat_pct, body_fat_pct),
  source = excluded.source, updated_at = excluded.updated_at`).bind(source, JSON.stringify(part), now));
	}

	// 3. Sleep: the night ending on a date. It replaces the stored night when it is the same night (same bed time) or
	//    longer, so a nap never overwrites the main sleep and a resend changes nothing.
	const nights = [...p.nights.values()].map((n) => [n.date, n.sleep_h, n.deep_h, n.rem_h, n.light_h, n.awake_h, n.bed_time, n.wake_time]);
	for (const part of chunks(nights)) {
		const x = (i: number) => `json_extract(j.value, '$[${i}]')`;
		out.push(db.prepare(`INSERT INTO daily_metrics (date, sleep_h, deep_h, rem_h, light_h, awake_h, bed_time, wake_time, source, updated_at)
SELECT ${[0, 1, 2, 3, 4, 5, 6, 7].map(x).join(", ")}, ?1, ?3 FROM json_each(?2) j WHERE true
ON CONFLICT (date) DO UPDATE SET sleep_h = excluded.sleep_h, deep_h = excluded.deep_h, rem_h = excluded.rem_h, light_h = excluded.light_h,
  awake_h = excluded.awake_h, bed_time = COALESCE(excluded.bed_time, bed_time), wake_time = COALESCE(excluded.wake_time, wake_time),
  source = excluded.source, updated_at = excluded.updated_at
WHERE daily_metrics.sleep_h IS NULL OR daily_metrics.bed_time IS excluded.bed_time OR excluded.sleep_h >= daily_metrics.sleep_h`)
			.bind(source, JSON.stringify(part), now));
	}
	return out;
}
