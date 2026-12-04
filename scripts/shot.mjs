// Screenshot a URL with headless Chrome over CDP (localhost-only debug port). No dependencies.
// Usage: node scripts/shot.mjs <url> <out.png> [--w 1440] [--h 900] [--dpr 2] [--full] [--dark]
//        [--clip x,y,w,h] [--selector css] [--wait ms] [--eval "js"] [--reduce]
// --selector: screenshots that element's box. --eval: runs JS in the page before the shot.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) { console.error("usage: shot.mjs <url> <out.png> [options]"); process.exit(2); }
const opt = { w: 1440, h: 900, dpr: 2, wait: 1200 };
for (let i = 0; i < rest.length; i++) {
  const k = rest[i].replace(/^--/, "");
  if (k === "full" || k === "reduce" || k === "dark") opt[k] = true;
  else opt[k] = rest[++i];
}
const port = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), "shot-"));
const chrome = spawn("google-chrome", [
  "--headless=new", `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1",
  `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "--mute-audio", "about:blank",
], { stdio: "ignore" });
setTimeout(() => { console.error("timeout"); chrome.kill("SIGKILL"); process.exit(1); }, 90000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws, seq = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});

try {
  let target;
  for (let i = 0; i < 200 && !target; i++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {}
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  ws.addEventListener("message", (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); }
  });
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: +opt.w, height: +opt.h, deviceScaleFactor: +opt.dpr, mobile: +opt.w < 600 });
  const media = [];
  if (opt.reduce) media.push({ name: "prefers-reduced-motion", value: "reduce" });
  if (opt.dark) media.push({ name: "prefers-color-scheme", value: "dark" });
  if (media.length) await send("Emulation.setEmulatedMedia", { features: media });
  await send("Page.navigate", { url });
  await sleep(+opt.wait);
  const evalJS = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
  await evalJS("document.fonts && document.fonts.ready.then(() => true)");
  if (opt.eval) { const v = await evalJS(opt.eval); if (v !== undefined) console.log("eval:", JSON.stringify(v)); await sleep(600); }
  let clip;
  if (opt.selector) {
    const r = await evalJS(`(() => { const e = document.querySelector(${JSON.stringify(opt.selector)}); e.scrollIntoView({block:"start"}); const b = e.getBoundingClientRect(); return {x:b.x + scrollX, y:b.y + scrollY, width:b.width, height:b.height}; })()`);
    clip = { ...r, scale: 1 };
  } else if (opt.clip) {
    const [x, y, w, h] = opt.clip.split(",").map(Number);
    clip = { x, y, width: w, height: h, scale: 1 };
  } else if (opt.full) {
    const h = await evalJS("document.documentElement.scrollHeight");
    clip = { x: 0, y: 0, width: +opt.w, height: h, scale: 1 };
  }
  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !!clip, ...(clip ? { clip } : {}) });
  writeFileSync(out, Buffer.from(shot.data, "base64"));
  console.log(`saved ${out}`);
} catch (e) {
  console.error(e.message); process.exitCode = 1;
} finally {
  ws?.close(); chrome.kill(); await sleep(300); try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  process.exit(process.exitCode ?? 0);
}
