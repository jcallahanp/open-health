// Chunk 6: the dashboard on the seeded demo database, every range.
// Usage: node checks/chunk6.mjs <base url>   (a local wrangler dev with DEMO_MODE=1 on a freshly seeded database).
// Prints one PASS/FAIL line per check; exit 1 on any FAIL.
import { check, failedAny, want } from "./lib.mjs";

const [BASE] = process.argv.slice(2);
if (!BASE) { console.error("usage: node checks/chunk6.mjs <base url>"); process.exit(2); }
const CARDS = ["today", "nutrition", "sleep", "lifts", "weight", "meds", "labs"];
const MAX_STATEMENTS = 15;

// The HTML of one card: from its data-card attribute to the next card (or the end of the grid).
function cardHtml(html, id) {
	const i = html.indexOf(`data-card="${id}"`);
	if (i < 0) return null;
	const rest = html.slice(i + 1), j = rest.search(/data-card="|<\/main>|<section class="side-sec"/);
	return rest.slice(0, j < 0 ? undefined : j);
}
const text = (h) => h.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

for (const range of ["today", "7", "30", "90"]) {
	await check(`dashboard_demo_${range}`, async () => {
		const r = await fetch(`${BASE}/?range=${range}`, { redirect: "manual" });
		want(r.status === 200, "200 without sign-in in demo mode", r.status);
		const html = await r.text();
		want(html.includes("Demo: fake data"), "demo banner");
		const st = /d1;desc="(\d+) batch(?:es)?, (\d+) statements"/.exec(r.headers.get("server-timing") ?? "");
		want(st && st[1] === "1" && Number(st[2]) <= MAX_STATEMENTS, `D1 per render: 1 batch of at most ${MAX_STATEMENTS} statements`, r.headers.get("server-timing"));
		const out = [];
		for (const id of CARDS) {
			const h = cardHtml(html, id);
			want(h, `card ${id} present`);
			want(!h.includes('class="empty"'), `card ${id} has data (no empty state)`, text(h).slice(0, 200));
			const t = text(h);
			want(/\d/.test(t), `card ${id} shows numbers`, t.slice(0, 200));
			out.push(id);
		}
		const t = (id) => text(cardHtml(html, id));
		want(/kcal/.test(t("nutrition")) && /Protein/.test(t("nutrition")), "nutrition: kcal and macros");
		want(/Resting HR/.test(t("sleep")) && /HRV/.test(t("sleep")) && /Steps/.test(t("sleep")) && /\dh \d\dm/.test(t("sleep")), "sleep: hours, RHR, HRV, steps");
		want(/Squat|Bench Press|Deadlift/.test(t("lifts")) && /Working sets/.test(t("lifts")) && /e1RM \d/.test(t("lifts")), "lifts: session, week volume, main-lift progression");
		want(/\d+\.\d lb/.test(t("weight")) && /\d+ \/ \d+ mmHg/.test(t("weight")), "weight (lb) and blood pressure");
		want(/Vitamin D3/.test(t("meds")) && /\d+%/.test(t("meds")), "meds: today and adherence %");
		want(/LDL/.test(t("labs")) && /High/.test(t("labs")) && /<0\.3|&lt;0\.3/.test(cardHtml(html, "labs")), "bloodwork: latest markers with flags");
		want((html.match(/class="bwp"/g) ?? []).length >= 10 && /<div class="bwp" id="bw-0" hidden>/.test(html) && html.includes('data-panel="bw-0"'), "a hidden trend panel per marker, opened by its tile");
		const tasks = (cardHtml(html, "today").match(/class="task/g) ?? []).length;
		want(tasks === 4, "Today list: 4 tasks (weigh-in, lifts, meds, calories)", tasks);
		want(r.headers.get("cache-control") === "private, no-store", "cache-control private, no-store", r.headers.get("cache-control"));
		return `${out.join(", ")} filled; ${st[0]}`;
	});
}
// Chart honesty, every range: weight is one continuous line (weigh-ins joined across missing days); calorie and sleep
// bars are coloured by meaning (today's calories in progress grey, never the red accent; sleep at/above goal purple);
// BP shows the AHA category; lift change is labelled; 90-day med adherence is not diluted by days before the plans.
// Bar colours are token classes (k-…): grey = today in progress, purple/amber = sleep vs goal, info (blue)/warn (amber)
// = calories vs goal; a day with nothing logged is a zero-height "gap" rect.
const COL = { bar: "k-grey", purple: "k-purple", amber: "k-warn", blue: "k-info", red: ["k-primary", "k-bad"] };
const svgs = (h) => h.match(/<svg[\s\S]*?<\/svg>/g) ?? [];
const rects = (svg) => [...svg.matchAll(/<rect (?:class="gap" )?x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"(?: rx="2")?(?: class="([^"]+)")?\/>/g)]
	.map((m) => ({ y: +m[2], h: +m[4], fill: m[5] ?? (+m[4] === 0 ? "gap" : "") }));
const goalY = (svg) => { const m = /<polyline class="gl" points="[\d.]+,([\d.]+) /.exec(svg); return m ? +m[1] : null; };
for (const range of ["today", "7", "30", "90"]) {
	await check(`dashboard_charts_${range}`, async () => {
		const html = await (await fetch(`${BASE}/?range=${range}`)).text();
		const days = range === "today" ? 7 : Number(range);
		// Weight: one polyline, fewer points than days when a weigh-in was skipped.
		const w = svgs(cardHtml(html, "weight"))[0];
		const lines = w.match(/<polyline class="ln" points="([^"]*)"/g) ?? [];
		const pts = lines.length ? lines[0].split('"')[3].trim().split(/\s+/).length : 0;
		want(lines.length === 1, "weight: one continuous line", lines.length);
		// Calories: the last bar (today) neutral grey; no red; past days blue or amber.
		const kc = rects(svgs(cardHtml(html, "nutrition")).at(-1));
		want(kc.length === days, "calories: one bar per day", kc.length);
		const lastKc = kc.at(-1);
		want(lastKc.fill === COL.bar || lastKc.h <= 2, "calories: today's bar grey (in progress)", lastKc);
		want(kc.slice(0, -1).every((r) => [COL.blue, COL.amber, "gap"].includes(r.fill)), "calories: past days blue/amber (or a gap)", kc.map((r) => r.fill));
		// Sleep: no red; a bar reaching the goal line is purple, one below it amber.
		const ss = svgs(cardHtml(html, "sleep")).at(-1), sr = rects(ss), gy = goalY(ss);
		want(gy != null, "sleep: goal line", null);
		want(sr.every((r) => !COL.red.includes(r.fill)), "sleep: no red bar", sr.map((r) => r.fill));
		want(sr.every((r) => r.h <= 2 || Math.abs(r.y - gy) <= 0.2 || (r.y < gy ? r.fill === COL.purple : r.fill === COL.amber)), "sleep: above goal purple, below amber (bars within rounding of the line: either)", sr.map((r) => [r.y, r.fill]));
		want(/<div class="ya num" aria-hidden="true"><span>[\d,.]+ (lb|kg)<\/span><span>[\d,.]+<\/span><\/div><div class="xa num"/.test(cardHtml(html, "weight")), "weight chart: top and bottom scale values, first and last date");
		const wt = text(cardHtml(html, "weight")), lt = text(cardHtml(html, "lifts")), mt = text(cardHtml(html, "meds"));
		want(/mmHg (Normal|Elevated|Stage 1|Stage 2|Hypertensive crisis)\b/.test(wt) && !/\bHigh\b/.test(wt), "BP: AHA category label", wt.slice(-160));
		want(/last 2 weeks vs first 2 weeks/.test(lt) && /Last session best/.test(lt), "lifts: change labelled", lt.slice(0, 200));
		const pcts = [...mt.matchAll(/(\d+)%/g)].map((m) => +m[1]);
		want(pcts.length >= 3 && pcts.every((p) => p >= 75), "meds: adherence over the range >= 75% on the demo (plans start within the logged days)", pcts);
		return `weight 1 line / ${pts} weigh-ins over ${days} days; ${kc.length} calorie bars, today grey; ${sr.length} sleep bars by goal; BP ${/mmHg (\S+( \d)?)/.exec(wt)[1]}; adherence ${pcts.join("/")}%`;
	});
}
process.exit(failedAny());
