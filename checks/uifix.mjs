// UI audit 2026-12-05 fixes: lift change compares like with like (the Blocker), set counts, the empty-account first step,
// and the recheck Majors (tool rows, list rows; CSS rules).
// Usage: node checks/uifix.mjs <base url>   (a local wrangler dev with LOCAL_NO_AUTH=1 on a fresh database, time zone UTC).
// Prints one PASS/FAIL line per check; exit 1 on any FAIL.
import { check, client, failedAny, want } from "./lib.mjs";

const [BASE] = process.argv.slice(2);
if (!BASE) { console.error("usage: node checks/uifix.mjs <base url>"); process.exit(2); }
const today = new Date().toISOString().slice(0, 10);
const d = (k) => new Date(Date.parse(`${today}T00:00:00Z`) + k * 86400000).toISOString().slice(0, 10);
const text = (h) => h.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const page = async (q = "") => (await fetch(`${BASE}/${q}`, { signal: AbortSignal.timeout(30000) })).text();
const lifts = (h) => { const i = h.indexOf('data-card="lifts"'); return h.slice(i, h.indexOf('data-card="', i + 20)); };
const c = client(BASE);
await c.init();

await check("uifix_first_step", async () => {
	const h = await page();
	want(h.includes("Start here: connect your AI") && h.includes(`${BASE}/mcp</code><button type="button" class="cp"`), "empty account: a 'Connect your AI' card with the URL and Copy, first in the grid");
	want(h.indexOf('id="start"') < h.indexOf('data-card="nutrition"'), "first-step card comes before the other cards");
	return "brand-new account shows the connect step first";
});

const W = (date, exercise, sets) => c.call("log_workout", { date, unit: "kg", exercises: [{ exercise, sets }] });
// Deadlift: the audit's case. Early window: one 5 x 120 kg volume day; late window: one heavy single. Not comparable.
await W(d(-25), "Deadlift", Array.from({ length: 5 }, () => ({ weight: 120, reps: 5 })));
await W(d(-3), "Deadlift", [{ weight: 190, reps: 1, rpe: 9 }]);
// Squat: two singles in each window -> a like-for-like change of +10 kg (160 vs 150).
await W(d(-26), "Squat", [{ weight: 150, reps: 1 }]);
await W(d(-20), "Squat", [{ weight: 145, reps: 1 }]);
await W(d(-8), "Squat", [{ weight: 155, reps: 1 }]);
await W(d(-2), "Squat", [{ weight: 160, reps: 1 }]);
// Today: one 300 kg single plus an empty 0 kg x 0 row (the audit's "2 × 300 kg x 1").
const t = await c.call("log_workout", { date: today, unit: "kg", exercises: [{ exercise: "Bench Press", sets: [{ set_type: "warmup", weight: 60, reps: 10 }, { weight: 300, reps: 1, rpe: 10 }, { weight: 0, reps: 0 }] }] });

await check("uifix_lift_change", async () => {
	const h = lifts(await page("?range=30")), tx = text(h);
	want(/Deadlift –/.test(tx), "Deadlift: one volume day vs one single -> '–', no change", tx.slice(0, 600));
	want(!/Deadlift [+−]/.test(tx), "Deadlift: no signed change");
	want(/Squat \+10 kg/.test(tx), "Squat: 2+ singles in each 2-week window -> +10 kg", tx.slice(0, 600));
	want(/not enough comparable sessions/.test(tx) && /same rep range/.test(tx), "footnote explains the '–'");
	return "Deadlift – (5-rep day vs single), Squat +10 kg (singles vs singles), footnote shown";
});

await check("uifix_set_count", async () => {
	want(!t.isError, "log_workout accepted", t.data);
	const h = await page(), tx = text(lifts(h));
	want(/Bench Press 1 set · top 300 kg × 1 @ RPE 10/.test(tx), "'1 set · top 300 kg × 1 @ RPE 10' (the 0-rep row and the warm-up not counted)", tx.slice(0, 400));
	want(!/2 sets/.test(tx) && !/kg x \d/.test(tx), "no '2 sets', no letter x as times sign");
	want(/Lifts Bench Press · 1 set done|1 set done/.test(text(h)), "Today list: 1 set done");
	return "1 set counted, × used";
});

await check("uifix_rows_fit", async () => {
	// Recheck 2026-12-05 N1/N2 (CSS rules; CI has no browser): tool rows keep their height inside the scrolling list,
	// list-row values shrink and wrap so names never split narrower than ~9em, the brand link is a full tap target.
	const con = await page("console"), dash = await page();
	want(/\.ti\{flex:none;/.test(con), ".ti{flex:none} so the .tl flex column cannot squeeze rows to --tap (descriptions clipped)");
	want(/\.list \.lv,\.list \.lp\{[^}]*flex:0 1 auto[;}]/.test(dash), "list values .lv/.lp shrink and wrap between words (not flex:none)");
	want(/\.list \.ln\{[^}]*min-width:min\(9em,40%\)/.test(dash) && !/\.list \.ln\{[^}]*hyphens:auto/.test(dash), "list names keep a 9em floor, no hyphenation");
	want(/\.brand\{[^}]*min-height:var\(--tap\)/.test(dash), "brand link at least --tap tall");
	return "tool rows flex:none; list values shrink; names 9em floor; brand 44 px";
});

process.exit(failedAny());
