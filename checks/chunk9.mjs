// Chunk 9: agent guidance and README.
// Usage: node checks/chunk9.mjs <base url>   (a local wrangler dev with LOCAL_NO_AUTH=1).
// Prints one PASS/FAIL line per check; exit 1 on any FAIL.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check, failedAny, want } from "./lib.mjs";

const [BASE] = process.argv.slice(2);
if (!BASE) { console.error("usage: node checks/chunk9.mjs <base url>"); process.exit(2); }
const read = (f) => readFileSync(f, "utf8");
const MAIN_TOOLS = ["get_settings", "log_meal", "log_workout", "log_body_reading", "log_medication", "log_bloodwork",
	"get_nutrition_summary", "get_exercise_history", "update_entry", "delete_entry"];

async function rpc(method, params, headers = {}) {
	const r = await fetch(`${BASE}/mcp`, {
		method: "POST", signal: AbortSignal.timeout(30000),
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	const text = await r.text();
	const body = text.trimStart().startsWith("{") ? text : text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).pop();
	return { res: r, msg: JSON.parse(body) };
}

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "checks", version: "1" } });
const h = { "mcp-protocol-version": init.msg.result?.protocolVersion ?? "2025-06-18" };
const sid = init.res.headers.get("mcp-session-id"); if (sid) h["mcp-session-id"] = sid;
const tools = ((await rpc("tools/list", {}, h)).msg.result?.tools ?? []).map((t) => t.name);

await check("guide_instructions", async () => {
	const ins = init.msg.result?.instructions ?? "";
	want(ins.length > 200 && ins.length < 4000, "initialize returns instructions (200-4000 chars)", ins.length);
	const missing = ["get_settings", "entry_id", "estimate", "force", "delete_entry", "delete_routine", "get_nutrition_summary", "get_exercise_history", "single set"]
		.filter((w) => !ins.includes(w));
	want(missing.length === 0, "instructions cover settings, entry_id, estimates, duplicates, confirm deletes, summaries, single sets", missing);
	return `initialize.instructions ${ins.length} chars, covers settings/entry_id/estimates/force/confirm deletes/summaries/single sets`;
});

await check("guide_skill", async () => {
	const f = "skills/open-health/SKILL.md", s = read(f), lines = s.split("\n");
	want(lines[0] === "---", "frontmatter opens on line 1");
	const end = lines.indexOf("---", 1);
	want(end > 0, "frontmatter closes");
	const fm = Object.fromEntries(lines.slice(1, end).map((l) => /^([a-z_-]+):\s*(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
	want(fm.name === "open-health", "name = folder name 'open-health'", fm.name);
	want(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(fm.name) && fm.name.length <= 64, "name: lowercase letters, digits, hyphens, <= 64");
	want(fm.description && fm.description.length <= 1024 && !/[<>]/.test(fm.description), "description 1-1024 chars, no angle brackets", fm.description?.length);
	want(lines.length <= 160, "under ~150 lines", lines.length);
	const missing = MAIN_TOOLS.filter((t) => !s.includes(t));
	want(missing.length === 0, "SKILL.md names the main tools", missing);
	const unknown = [...s.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((m) => m[1]).filter((n) => /^(get|set|log|update|delete|create)_/.test(n) && !tools.includes(n));
	want(unknown.length === 0, "SKILL.md names no tool the server lacks", unknown);
	return `frontmatter name=${fm.name}, description ${fm.description.length} chars, ${lines.length} lines, main tools named`;
});

await check("guide_agents", async () => {
	const s = read("AGENTS.md");
	const missing = MAIN_TOOLS.filter((t) => !s.includes(t));
	want(missing.length === 0, "AGENTS.md names the main tools", missing);
	const clients = ["claude mcp add --transport http open-health", "ChatGPT", "Cursor", "mcp.json", "mcp-remote", "claude.ai"].filter((c) => !s.includes(c));
	want(clients.length === 0, "AGENTS.md covers each client", clients);
	return "AGENTS.md: main tools + Claude, Claude Code, ChatGPT, Cursor, mcp-remote";
});

await check("guide_readme_tools", async () => {
	const s = read("README.md");
	const rows = s.split("\n").filter((l) => l.startsWith("|"));
	const missing = tools.filter((t) => !rows.some((r) => r.includes(`\`${t}\``)));
	want(tools.length >= 20, "tools/list answered", tools.length);
	want(missing.length === 0, "every tool in tools/list has a README tools-table row", missing);
	return `all ${tools.length} tools from tools/list in the README tools table`;
});

await check("guide_links", async () => {
	const bad = [];
	for (const f of ["README.md", "AGENTS.md", "skills/open-health/SKILL.md"]) {
		for (const m of read(f).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
			const target = m[1];
			if (/^(https?:|mailto:|#)/.test(target)) continue;
			const p = join(dirname(f), decodeURIComponent(target.split("#")[0]));
			if (!existsSync(p)) bad.push(`${f} -> ${target}`);
		}
	}
	want(bad.length === 0, "relative links resolve to files that exist", bad);
	const r = read("README.md");
	want(r.includes("https://deploy.workers.cloudflare.com/?url=https://github.com/jcallahanp/open-health"), "README has the Deploy to Cloudflare button");
	want(/```mermaid[\s\S]*?```/.test(r), "README has a mermaid diagram");
	const scripts = JSON.parse(read("package.json")).scripts;
	const named = [...r.matchAll(/npm run ([a-z:-]+)/g)].map((m) => m[1]).filter((n) => !scripts[n]);
	want(named.length === 0, "every `npm run X` in the README is a package.json script", named);
	return "README/AGENTS/SKILL relative links exist; deploy button; mermaid; npm scripts named exist";
});

process.exit(failedAny());
