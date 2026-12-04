// MCP tools. Every tool reads and writes D1 only.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

const DEFAULTS = { timezone: "UTC", units: "metric" } as const;

export function validTimezone(tz: string) {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

// The owner's settings with defaults filled in. The ingest token hash never leaves the server.
export async function getSettings() {
	const { results } = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('timezone', 'units')").all<{ key: string; value: string }>();
	const s: { timezone: string; units: string } = { ...DEFAULTS };
	for (const r of results) if (r.key === "timezone" || r.key === "units") s[r.key] = r.value;
	return s;
}

export function registerTools(server: McpServer) {
	server.registerTool("get_settings", {
		description: "Read the owner's settings: timezone (IANA name, e.g. 'Europe/Berlin'; all logged times are local to it) "
			+ "and units ('metric' or 'imperial'; the default unit for weights and display).",
		inputSchema: z.object({}),
	}, async () => json(await getSettings()));

	server.registerTool("set_settings", {
		description: "Change the owner's settings. Give only what changes. timezone: an IANA time zone name such as "
			+ "'America/New_York'. units: 'metric' (kg) or 'imperial' (lb). Returns the settings after the change.",
		inputSchema: z.object({
			timezone: z.string().optional().describe("IANA time zone name, e.g. 'America/New_York'"),
			units: z.enum(["metric", "imperial"]).optional(),
		}),
	}, async ({ timezone, units }) => {
		if (timezone === undefined && units === undefined) return json({ status: "error", message: "Give timezone and/or units." });
		if (timezone !== undefined && !validTimezone(timezone)) {
			return json({ status: "error", message: `Unknown time zone '${timezone}'. Use an IANA name such as 'America/New_York'.` });
		}
		const upsert = env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
		const writes = [];
		if (timezone !== undefined) writes.push(upsert.bind("timezone", timezone));
		if (units !== undefined) writes.push(upsert.bind("units", units));
		await env.DB.batch(writes);
		return json({ status: "ok", ...(await getSettings()) });
	});
}
