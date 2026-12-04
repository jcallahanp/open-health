import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { consolePage, consoleRpc } from "./console";
import { dashboard } from "./dashboard";
import { exportData, settingsPage } from "./settings";
import { defaultHandler, isDemo, isLocal, isOwner, localBypass, signin, signout } from "./auth";
import { DEMO_DEFAULTS, demoSeed, localNow } from "./demo-seed.js";
import { INGEST_ROUTES, ingest } from "./ingest";
import { FAVICON_SVG } from "./layout";
import { registerTools } from "./tools";

const VERSION = "0.1.0";

function createServer() {
	const server = new McpServer({ name: "open-health", version: VERSION });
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
			if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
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
