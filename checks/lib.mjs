// Tiny MCP client and check helpers for the round-trip scripts (chunk 3 on).
let failed = 0;
export const failedAny = () => failed;
export const line = (ok, name, msg) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${msg}`); if (!ok) failed = 1; };

export function client(BASE) {
	const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
	let rpcId = 0;
	async function rpc(method, params) {
		const r = await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }), signal: AbortSignal.timeout(30000) });
		const text = await r.text();
		const body = text.trimStart().startsWith("{") ? text : text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).pop();
		return { res: r, msg: JSON.parse(body) };
	}
	return {
		async init() {
			const { res, msg } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "checks", version: "1" } });
			headers["mcp-protocol-version"] = msg.result.protocolVersion;
			const sid = res.headers.get("mcp-session-id");
			if (sid) headers["mcp-session-id"] = sid;
		},
		// A tools/call: { isError, data, text } where data is the parsed JSON text (or the raw text).
		async call(name, args = {}) {
			const { msg } = await rpc("tools/call", { name, arguments: args });
			if (msg.error) return { isError: true, data: { rpc_error: msg.error }, text: JSON.stringify(msg.error) };
			const t = msg.result?.content?.[0]?.text ?? "";
			let data; try { data = JSON.parse(t); } catch { data = t; }
			return { isError: !!msg.result.isError, data, text: t };
		},
	};
}

// A check group: runs fn, which throws (via want) on the first wrong result.
export async function check(name, fn) {
	try { line(true, name, await fn()); } catch (e) { line(false, name, e.message); }
}
export function want(cond, what, got) {
	if (!cond) throw new Error(`${what}${got !== undefined ? ` (got ${JSON.stringify(got).slice(0, 400)})` : ""}`);
}
export const near = (a, b, eps = 0.051) => typeof a === "number" && Math.abs(a - b) < eps;
