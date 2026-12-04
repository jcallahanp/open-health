import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { consolePage, consoleRpc } from "./console";
import { dashboard } from "./dashboard";
import { exportData, settingsPage } from "./settings";
import { defaultHandler, isDemo, isLocal, isOwner, localBypass, signin, signout } from "./auth";
import { DEMO_DEFAULTS, demoSeed, localNow } from "./demo-seed.js";
import { INGEST_ROUTES, ingest } from "./ingest";
import { FAVICON_SVG, errorPage } from "./layout";
import { registerTools } from "./tools";

const VERSION = "0.1.0";

// Sent to every client in the initialize reply. Keep in step with AGENTS.md and skills/open-health/SKILL.md.
const INSTRUCTIONS = `open-health is the user's own health log: meals and macros, workouts (set by set), body readings, wearable daily metrics, medications and bloodwork. It stores what you send and does no estimating or advice itself.
- Call get_settings first: times are local YYYY-MM-DDTHH:MM in the owner's time zone, dates YYYY-MM-DD, weights in the owner's units unless you pass unit.
- Duplicates and retries: leave entry_id out on a first send of a log_* call; the reply returns one. Pass that entry_id again only to retry the same call: a repeat returns 'already_logged' and writes nothing. Never make up a fresh entry_id per call (that turns off the duplicate check). 'possible_duplicate' means nothing was written: ask the user, then call again with force=true if it really happened twice (log_bloodwork has no force: the same results for a date are one entry).
- Meals: always give kcal, protein_g, carbs_g, fat_g. If the user gives no numbers, estimate them yourself from the description and portion (labels or published nutrition first). Also estimate fiber_g, sugar_g, sodium_mg when you can. Tell the user your estimate.
- Workouts: log sets as they happen; a single set per call is fine and becomes the next set. Mark warm-ups with set_type 'warmup'.
- Corrections: update_entry or delete_entry by kind + entry_id (get_* tools return entry_ids). Confirm with the user before delete_entry or delete_routine; deletes cannot be undone.
- Reading: prefer summaries (get_nutrition_summary, get_exercise_history, get_goals, get_med_log adherence) before raw lists (get_meals, get_workouts).
- Health data is private: do not repeat it outside this conversation. This is a log, not medical advice.`;

function createServer() {
	const server = new McpServer({ name: "open-health", version: VERSION }, { instructions: INSTRUCTIONS });
	registerTools(server);
	return server;
}

const mcpHandler = createMcpHandler(createServer);

// OAuth 2.1 provider with dynamic client registration. /mcp needs a bearer token it issued;
// /authorize asks for the owner's passphrase (src/auth.ts). Every token is bound to the URL clients
// connect to, <origin>/mcp. Self-hosted copies run on hostnames unknown at build time, so the
// provider is built per origin. Plain http is allowed only on loopback; any other http origin
// (local tests with a fake Host) is treated as its https form.
const providers = new Map<string, OAuthProvider<Env>>();
function providerFor(url: URL) {
	const origin = url.protocol === "https:" || isLocal(url) ? url.origin : `https://${url.host}`;
	let p = providers.get(origin);
	if (!p) {
		p = new OAuthProvider<Env>({
			apiHandler: { fetch: (request: Request, env: Env, ctx: ExecutionContext) => mcpHandler(request, env, ctx) },
			apiRoute: "/mcp",
			authorizeEndpoint: "/authorize",
			clientRegistrationEndpoint: "/register",
			tokenEndpoint: "/token",
			defaultHandler: defaultHandler as any,
			resourceMetadata: { resource: `${origin}/mcp`, resource_name: "open-health" },
		});
		providers.set(origin, p);
	}
	return p;
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const url = new URL(request.url);
		const path = url.pathname;

		if (path === "/healthz") return Response.json({ ok: true, version: VERSION, demo: isDemo(env) });
		if (path === "/signin") return signin(request, env);
		if (path === "/signout") return signout(request);
		if (path === "/favicon.ico" || path === "/favicon.svg") {
			return new Response(FAVICON_SVG, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
		}
		// Wearable push: its own token (settings), not the owner session (src/ingest.ts).
		if (path in INGEST_ROUTES) return ingest(request, env, INGEST_ROUTES[path]);

		// Demo mode skips all auth; LOCAL_NO_AUTH=1 skips it for localhost requests only.
		if (path === "/mcp" && (isDemo(env) || localBypass(env, url))) return mcpHandler(request, env, ctx);

		const page = { demo: isDemo(env), signOut: !isDemo(env) && !localBypass(env, url) };
		if (path === "/") {
			if (!(await isOwner(env, request))) return Response.redirect(`${url.origin}/signin`, 302);
			if (request.method !== "GET" && request.method !== "HEAD") return errorPage(405);
			return dashboard(env, url, page);
		}
		// Web MCP console: its RPC runs the same mcpHandler in-process (owner + same-origin only, src/console.ts).
		if (path === "/console") return consolePage(request, env, page);
		if (path === "/console/rpc") return consoleRpc(request, env, ctx, mcpHandler);
		if (path === "/settings") return settingsPage(request, env, page);
		if (path === "/export") return exportData(request, env);

		return providerFor(url).fetch(request, env, ctx);
	},

	// Hourly cron. Demo mode only: re-seed the fake data once a day (the first run after midnight in the demo time zone),
	// so the hosted demo always shows the last 60 days and visitors' writes are wiped. Never runs on a real instance.
	async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext) {
		if (!isDemo(env)) return;
		const now = localNow(DEMO_DEFAULTS.timezone);
		const seeded = await env.DB.prepare("SELECT value FROM settings WHERE key = 'demo_seeded_on'").first<string>("value");
		if (seeded === now.slice(0, 10)) return;
		await env.DB.batch(demoSeed({ now }).map((sql) => env.DB.prepare(sql)));
	},
} satisfies ExportedHandler<Env>;
