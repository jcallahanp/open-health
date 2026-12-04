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
process.exit(failedAny());
