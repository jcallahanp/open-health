// Types for demo-seed.js (plain JS so Node runs it without a build step).
export declare const DEMO_DEFAULTS: { timezone: string; units: "metric" | "imperial" };
export declare function addDays(d: string, n: number): string;
export declare function localNow(tz: string, ms?: number): string;
export declare function demoSeed(o: { now: string; timezone?: string; units?: string }): string[];
