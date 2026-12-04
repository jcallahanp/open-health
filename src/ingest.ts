// Wearable ingest: POST /ingest/apple-health (Health Auto Export "REST API" automation, JSON) and
// POST /ingest/health-connect (HC Webhook app, JSON). Payload formats and their sources: docs/DESIGN.md "Wearable ingest".
// - Auth: the ingest token (settings), as `Authorization: Bearer <token>` or `?token=`; SHA-256 compared in constant time.
//   Failed attempts limited per IP (KV counter, only written on a failure). Demo mode: 403 (read-only demo).
// - Body <= 5 MB (413, counted while streaming), JSON (400). One pass over the payload (plus one read of the stored rows
//   it may overlap: HC step / energy spans, HAE sleep segments), then one atomic db.batch.
// - Daily values: steps / active kcal summed, resting HR / HRV / VO2 max averaged over the day's records
//   (ingest_samples, keyed per docs/DESIGN.md "Keying rules", so a resend changes nothing); sleep per night; weight and body fat as body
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

	const tooBig = "Body larger than 5 MB. Export fewer days per request (or turn on batch requests).";
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return refuse(413, tooBig);
	const raw = await readCapped(request);
	if (!raw) return refuse(413, tooBig);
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
	if (p.spans.length) await resolveSpans(env, source, p);
	if (p.segs.length) await segmentNights(env, source, p);

	const stmts = writes(env, source, p);
	stmts.push(log(p.records, p.ignored, null));
	await env.DB.batch(stmts);

	return json(200, {
		ok: true, source, records: p.records, timezone,
		written: { samples: p.samples.size, days: p.days().length, nights: p.nights.size, readings: p.readings.size },
		ignored: { count: p.ignored, unknown: Object.fromEntries(p.unknown), skipped: p.skipped },
	});
}

// The body, read as a stream with a byte counter: null (and the read cancelled) once it passes 5 MB, so a chunked
// body without content-length is never buffered whole.
async function readCapped(request: Request): Promise<Uint8Array | null> {
	if (!request.body) return new Uint8Array(0);
	const reader = request.body.getReader(), parts: Uint8Array[] = [];
	let n = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		n += value.byteLength;
		if (n > MAX_BYTES) { await reader.cancel().catch(() => {}); return null; }
		parts.push(value);
	}
	const out = new Uint8Array(n);
	let at = 0;
	for (const x of parts) { out.set(x, at); at += x.byteLength; }
	return out;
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

// A stored ingest_samples row: kind, key, date, value, start_ms, end_ms (epoch ms; an instant has start = end).
// key = "<start_ms>:<end_ms>" (the vendor sample's identity: source, kind, start, end), or "id:<metadata.id>" for a
// Health Connect raw record (an edit is resent with the same id, possibly with other times).
type Row = [string, string, string, number, number, number];
const ADDITIVE = new Set<string>(["steps", "active_kcal"]);
const H = 3600000;
const MIN_MS = Date.UTC(2000, 0, 1);
const MAX_SPAN_MS = 36 * H; // a longer HC span is not a day's total: skipped
const spanKey = (s: number, e: number) => `${s}:${e}`;

class Parsed {
	samples = new Map<string, Row>(); // kind|key -> row (upserted)
	same = new Map<string, number>(); // kind|key -> how many records were combined into it (HAE, same timestamp)
	spans: Row[] = []; // HC steps / active kcal with a span, in payload order (resolved against stored rows in resolveSpans)
	dels: [string, string, string][] = []; // stored rows to delete: kind, key, date
	segs: Seg[] = []; // HAE sleep segments of this payload (nights built in segmentNights, with the stored ones)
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

	// how: "replace" = a later record with the key replaces it; "combine" = records with the same key in one payload are
	// different sources at one timestamp (summed, or averaged for HR/HRV/VO2), and the payload's value replaces the
	// stored one; "span" = an HC step / energy span, resolved against overlapping spans in resolveSpans.
	sample(kind: SampleKind, key: string, date: string | null, v: unknown, span: [number, number], how: "replace" | "combine" | "span" = "replace") {
		const [lo, hi] = BOUNDS[kind];
		if (!date || typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) return this.skip();
		const row: Row = [kind, key, date, v, span[0], span[1]];
		this.kinds.add(kind);
		if (how === "span") { this.spans.push(row); return; }
		const id = `${kind}|${key}`, had = this.samples.get(id);
		if (how === "combine" && had) {
			const n = this.same.get(id) ?? 1;
			row[3] = ADDITIVE.has(kind) ? had[3] + v : (had[3] * n + v) / (n + 1);
			this.same.set(id, n + 1);
		}
		this.samples.set(id, row);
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

// Epoch ms -> a usable sample time, or null (skipped): before 2000 or more than a day in the future is a broken clock.
const inRange = (ms: number) => Number.isFinite(ms) && ms >= MIN_MS && ms <= Date.now() + 24 * H;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const hm = (local: string | null) => (local ? local.slice(11, 16) : null);
const r1 = (v: number | null) => (v == null ? null : round(v, 2));

// Sleep segments -> one night: stage hours, bed and wake time (local), dated by the local wake date. Overlapping
// segments (two stagings of one stretch, In Bed under the stages) count once: each moment goes to the strongest stage
// covering it (awake > deep > rem > light > asleep > in bed), so the hours never exceed the wall-clock span.
const STAGE_RANK: Stage[] = ["awake", "deep", "rem", "light", "asleep", "inbed"];
function nightOf(segs: Seg[], p: Parsed): Night | null {
	if (!segs.length) return null;
	const hours = new Map<Stage, number>();
	const cuts = [...new Set(segs.flatMap((x) => [x.start, x.end]))].sort((a, b) => a - b);
	for (let i = 0; i + 1 < cuts.length; i++) {
		const [a, b] = [cuts[i], cuts[i + 1]];
		const stage = STAGE_RANK.find((st) => segs.some((x) => x.stage === st && x.start <= a && x.end >= b));
		if (stage) hours.set(stage, (hours.get(stage) ?? 0) + (b - a) / H);
	}
	const h = (s: Stage) => hours.get(s) ?? 0;
	const staged = segs.some((x) => x.stage === "deep" || x.stage === "rem" || x.stage === "light");
	const asleep = h("deep") + h("rem") + h("light") + h("asleep");
	const start = Math.min(...segs.map((x) => x.start)), end = Math.max(...segs.map((x) => x.end));
	const wake = p.local(end);
	return {
		date: wake.slice(0, 10), sleep_h: round(asleep, 2), deep_h: staged ? r1(h("deep")) : null, rem_h: staged ? r1(h("rem")) : null,
		light_h: staged ? r1(h("light")) : null, awake_h: segs.some((x) => x.stage === "awake") ? r1(h("awake")) : null, bed_time: hm(p.local(start)), wake_time: hm(wake),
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
	if (!inRange(ms)) return null;
	const local = p.local(ms);
	return { ms, local, day: hh === "00" && mi === "00" && (ss ?? "00") === "00" ? `${y}-${mo}-${d}` : local.slice(0, 10) };
}

// Lookups by payload text are Maps, so a name like "constructor" or "__proto__" is just unknown.
const HAE_SAMPLES = new Map<string, SampleKind>(Object.entries({
	step_count: "steps", active_energy: "active_kcal", resting_heart_rate: "resting_hr", heart_rate_variability: "hrv_ms",
	vo2max: "vo2max", vo2_max: "vo2max",
}));
const HAE_STAGE = new Map<string, Stage>(Object.entries({ core: "light", deep: "deep", rem: "rem", asleep: "asleep", unspecified: "asleep", awake: "awake", "in bed": "inbed", inbed: "inbed" }));

function parseAppleHealth(data: any, p: Parsed) {
	for (const m of Array.isArray(data.metrics) ? data.metrics : []) {
		const name = String(m?.name ?? "(no name)"), units = String(m?.units ?? "").toLowerCase();
		const rows: any[] = Array.isArray(m?.data) ? m.data : [];
		const kind = HAE_SAMPLES.get(name);
		if (kind) {
			// Energy may be exported in kJ (iPhone set to kilojoules).
			const f = kind === "active_kcal" && units === "kj" ? 1 / 4.184 : 1;
			for (const r of rows) {
				p.records++;
				// Keyed by the instant (epoch ms) alone: the source text can change between exports ("iPhone" ->
				// "Apple Watch|iPhone") for the same value, so the latest export is authoritative for a timestamp.
				const t = haeTime(r?.date, p), q = num(r?.qty);
				if (!t) { p.skip(); continue; }
				p.sample(kind, spanKey(t.ms, t.ms), t.day, q === undefined ? q : q * f, [t.ms, t.ms], "combine");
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
			const a = haeTime(r.startDate ?? r.start, p), b = haeTime(r.endDate ?? r.end, p), stage = HAE_STAGE.get(r.value.toLowerCase());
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
	p.segs.push(...segs);
}

// Unsummarized sleep segments are kept (ingest_samples kind 'sleep_<stage>', key = start:end ms), so a night sent in
// two syncs is rebuilt from all its segments. The payload is authoritative for the stretches it covers (its runs:
// segments with gaps under 2 h): stored segments inside a run are deleted, ones sticking out are cut at the run's
// edges, so a re-staged night replaces the old staging instead of adding to it. The payload's nights are then rebuilt
// from its segments plus the remaining stored ones within 12 h; only runs holding a segment of this payload are written.
const runsOf = <T extends Seg>(segs: T[]) => {
	const out: T[][] = [];
	let end = -Infinity;
	for (const s of [...segs].sort((a, b) => a.start - b.start)) {
		if (!out.length || s.start > end + 2 * H) { out.push([]); end = -Infinity; }
		out[out.length - 1].push(s); end = Math.max(end, s.end);
	}
	return out;
};

async function segmentNights(env: Env, source: Source, p: Parsed) {
	const ranges = runsOf(p.segs).map((r) => [Math.min(...r.map((x) => x.start)), Math.max(...r.map((x) => x.end))]);
	const lo = ranges[0][0] - 12 * H, hi = ranges[ranges.length - 1][1] + 12 * H;
	const { results } = await env.DB.prepare(`SELECT kind, key, date, start_ms, end_ms FROM ingest_samples WHERE source = ?1 AND date BETWEEN ?2 AND ?3
AND kind GLOB 'sleep_*' AND end_ms >= ?4 AND start_ms <= ?5`).bind(source, p.local(lo).slice(0, 10), p.local(hi + 24 * H).slice(0, 10), lo, hi)
		.all<{ kind: string; key: string; date: string; start_ms: number; end_ms: number }>();
	const segRow = (s: Seg): Row => [`sleep_${s.stage}`, spanKey(s.start, s.end), p.local(s.end).slice(0, 10), round((s.end - s.start) / H, 4), s.start, s.end];
	const all = new Map<string, Seg & { mine: boolean }>();
	for (const r of results) {
		const stage = r.kind.slice(6) as Stage;
		let pieces = [[r.start_ms, r.end_ms]];
		for (const [a, b] of ranges) pieces = pieces.flatMap(([s, e]) => e <= a || s >= b ? [[s, e]] : [...(s < a ? [[s, a]] : []), ...(e > b ? [[b, e]] : [])]);
		const cut = pieces.length !== 1 || pieces[0][0] !== r.start_ms || pieces[0][1] !== r.end_ms;
		if (cut) p.dels.push([r.kind, r.key, r.date]);
		for (const [s, e] of pieces) {
			const seg = { start: s, end: e, stage, mine: false };
			if (cut) { const row = segRow(seg); p.samples.set(`${row[0]}|${row[1]}`, row); }
			all.set(`${r.kind}|${spanKey(s, e)}`, seg);
		}
	}
	for (const s of p.segs) {
		const row = segRow(s);
		p.samples.set(`${row[0]}|${row[1]}`, row);
		all.set(`${row[0]}|${row[1]}`, { ...s, mine: true });
	}
	// "In Bed" alone says nothing about sleep
	for (const run of runsOf([...all.values()])) if (run.some((x) => x.mine)) p.night(nightOf(run.filter((x) => x.stage !== "inbed"), p));
}

// HC steps / active kcal spans (raw records, 1/5/15-min buckets, daily totals) against the stored ones of this source,
// in payload order. For a new span N and an overlapping stored or earlier span E of the same kind:
// N covers E (or the same span) -> E is replaced; E covers N -> N is dropped (already counted); partial overlap -> one
// row over both spans with the larger value (the overlap is unknown). A raw record replaces its own id first. So the
// kept spans never overlap and a day's sum never exceeds what non-overlapping samples allow.
async function resolveSpans(env: Env, source: Source, p: Parsed) {
	const lo = Math.min(...p.spans.map((r) => r[4])), hi = Math.max(...p.spans.map((r) => r[5]));
	const kinds = [...new Set(p.spans.map((r) => r[0]))];
	const { results } = await env.DB.prepare(`SELECT kind, key, date, value, start_ms, end_ms FROM ingest_samples WHERE source = ?1
AND kind IN (SELECT value FROM json_each(?2)) AND date BETWEEN ?3 AND ?4 AND end_ms >= ?5 AND start_ms <= ?6`)
		.bind(source, JSON.stringify(kinds), p.local(lo - MAX_SPAN_MS).slice(0, 10), p.local(hi + MAX_SPAN_MS).slice(0, 10), lo, hi)
		.all<{ kind: string; key: string; date: string; value: number; start_ms: number; end_ms: number }>();
	const stored = new Set<Row>(), sets = new Map<string, Row[]>(kinds.map((k) => [k, []]));
	for (const r of results) {
		const row: Row = [r.kind, r.key, r.date, r.value, r.start_ms, r.end_ms];
		stored.add(row); sets.get(r.kind)!.push(row);
	}
	// Half-open [start, end); an instant occupies 1 ms.
	const span = (r: Row) => [r[4], Math.max(r[5], r[4] + 1)];
	const drop = (set: Row[], i: number) => { const [e] = set.splice(i, 1); if (stored.has(e)) p.dels.push([e[0], e[1], e[2]]); };
	for (let n of p.spans) {
		const set = sets.get(n[0])!;
		if (n[1].startsWith("id:")) { const i = set.findIndex((e) => e[1] === n[1]); if (i >= 0) drop(set, i); }
		let keep = true;
		for (let i = 0; i < set.length; i++) {
			const [es, ee] = span(set[i]), [ns, ne] = span(n);
			if (ne <= es || ee <= ns) continue;
			if (ns <= es && ee <= ne) { drop(set, i--); continue; }
			if (es <= ns && ne <= ee) { keep = false; break; }
			const e = set[i], s0 = Math.min(n[4], e[4]), e0 = Math.max(n[5], e[5]);
			drop(set, i);
			n = [n[0], spanKey(s0, e0), p.local(s0).slice(0, 10), Math.max(n[3], e[3]), s0, e0];
			i = -1; // the merged span may now overlap rows already passed
		}
		if (keep) set.push(n);
	}
	for (const set of sets.values()) for (const r of set) if (!stored.has(r)) p.samples.set(`${r[0]}|${r[1]}`, r);
}

// --- Android: Health Connect Webhook (mcnaveen/health-connect-webhook) ---
// {"timestamp", "app_version", "timezone", "steps": [{"count", "start_time", "end_time", "metadata": {"id", ...}}], ...}
// Times ISO-8601 with Z or an offset.

function isoTime(v: unknown, p: Parsed) {
	if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
	const ms = Date.parse(v);
	return inRange(ms) ? { ms, local: p.local(ms) } : null;
}
// Health Connect SleepSessionRecord stage constants (androidx), sent as their number in text; names also accepted.
const HC_STAGE = new Map<string, Stage | null>(Object.entries({
	"0": null, unknown: null, "1": "awake", awake: "awake", "2": "asleep", sleeping: "asleep", "3": null, out_of_bed: null,
	"4": "light", light: "light", "5": "deep", deep: "deep", "6": "rem", rem: "rem", "7": "awake", awake_in_bed: "awake",
}));
const HC_SAMPLES = new Map<string, { kind: SampleKind; value: (r: any) => unknown; time: string }>(Object.entries({
	steps: { kind: "steps" as SampleKind, value: (r: any) => r.count, time: "start_time" },
	active_calories: { kind: "active_kcal" as SampleKind, value: (r: any) => r.calories, time: "start_time" },
	resting_heart_rate: { kind: "resting_hr" as SampleKind, value: (r: any) => r.bpm, time: "time" },
	heart_rate_variability: { kind: "hrv_ms" as SampleKind, value: (r: any) => r.avg ?? r.rmssd_millis, time: "time" },
	vo2_max: { kind: "vo2max" as SampleKind, value: (r: any) => r.ml_per_kg_per_min, time: "time" },
}));
const HC_META = new Set(["timestamp", "app_version", "timezone"]);

function parseHealthConnect(body: any, p: Parsed) {
	for (const [name, rows] of Object.entries<any>(body)) {
		if (HC_META.has(name)) continue;
		if (!Array.isArray(rows)) { p.ignore(name, 1); continue; }
		const s = HC_SAMPLES.get(name);
		if (s) {
			for (const r of rows) {
				p.records++;
				// Times parsed to epoch ms: the same sample sent with a UTC or a local offset is one sample.
				const t = isoTime(r?.[s.time], p), e = r?.end_time == null ? t : isoTime(r.end_time, p), id = r?.metadata?.id, v = num(s.value(r ?? {}));
				if (!t || !e || e.ms < t.ms || e.ms - t.ms > MAX_SPAN_MS) { p.skip(); continue; }
				// A day's total (resolution "Daily") starts at local midnight or at the app's 48 h window start (issue #72),
				// a bucket at its aligned start, a raw record when it began: the day is the local date of the start.
				const key = id != null ? `id:${id}` : spanKey(t.ms, e.ms);
				p.sample(s.kind, key, t.local.slice(0, 10), v, [t.ms, e.ms], ADDITIVE.has(s.kind) ? "span" : "replace");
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
					const a = isoTime(st?.start_time, p), b = isoTime(st?.end_time, p), stage = HC_STAGE.get(String(st?.stage ?? "").toLowerCase());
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

	// 1. Vendor records: stored rows a newer sample replaced are deleted, then this payload's rows upserted (newer export
	//    wins for the same key). Then each touched day's totals / averages are rebuilt from all its records (only the
	//    columns this payload carries; a day without such records keeps what it had).
	const samples = [...p.samples.values()];
	const dels = p.dels.filter(([kind, key]) => !p.samples.has(`${kind}|${key}`)); // a row rewritten under its own key is updated in place
	for (const part of chunks(dels)) {
		out.push(db.prepare(`DELETE FROM ingest_samples WHERE source = ?1 AND (kind, key) IN (SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]') FROM json_each(?2) j)`)
			.bind(source, JSON.stringify(part)));
	}
	for (const part of chunks(samples)) {
		const x = (i: number) => `json_extract(j.value, '$[${i}]')`;
		out.push(db.prepare(`INSERT INTO ingest_samples (source, kind, key, date, value, start_ms, end_ms)
SELECT ?1, ${[0, 1, 2, 3, 4, 5].map(x).join(", ")} FROM json_each(?2) j WHERE true
ON CONFLICT (source, kind, key) DO UPDATE SET date = excluded.date, value = excluded.value, start_ms = excluded.start_ms, end_ms = excluded.end_ms`)
			.bind(source, JSON.stringify(part)));
	}
	const kinds = (Object.keys(SAMPLE_COLS) as SampleKind[]).filter((k) => p.kinds.has(k));
	if (kinds.length) {
		const dates = [...new Set([...samples.map((s) => s[2]), ...dels.map((d) => d[2])])];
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
