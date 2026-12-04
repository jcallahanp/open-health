// MCP tools. Every tool reads and writes D1 only.
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerBodyTools } from "./body";
import { registerEntryTools } from "./entries";
import { registerNutritionTools } from "./nutrition";
import { registerWorkoutTools } from "./workouts";
import { registerMedTools } from "./meds";
import { registerBloodworkTools } from "./bloodwork";
import { err, getSettings, json, validTimezone } from "./util";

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
		if (timezone === undefined && units === undefined) return err("Give timezone and/or units.");
		if (timezone !== undefined && !validTimezone(timezone)) {
			return err(`Unknown time zone '${timezone}'. Use an IANA name such as 'America/New_York'.`);
		}
		const upsert = env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
		const writes = [];
		if (timezone !== undefined) writes.push(upsert.bind("timezone", timezone));
		if (units !== undefined) writes.push(upsert.bind("units", units));
		await env.DB.batch(writes);
		return json({ status: "ok", ...(await getSettings()) });
	});

	registerNutritionTools(server);
	registerBodyTools(server);
	registerWorkoutTools(server);
	registerMedTools(server);
	registerBloodworkTools(server);
	registerEntryTools(server);
}
