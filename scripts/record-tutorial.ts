/**
 * Records the landing page tutorial from a real Sietch run: start, open the console, start a
 * desktop, connect an agent, watch it work over MCP, answer its help request, take control.
 * Needs a fresh build (pnpm build) and Chrome or Edge. Writes web/landing/video/tutorial.mp4
 * and tutorial-poster.jpg. Run: pnpm tsx scripts/record-tutorial.ts
 */
import { chromium, type Page } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "web/landing/video");
const work = mkdtempSync(join(tmpdir(), "sietch-tut-"));
const home = join(work, "home");
const port = 8791;
const W = 1600, H = 900;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, SIETCH_HOME: home, NODE_NO_WARNINGS: "1" };
const cli = join(root, "dist/cli.js");

// 1. start the engine and catch the one-time sign-in link
const engine = spawn(process.execPath, [cli, "start", "--no-open", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
let banner = "";
const link: string = await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("engine did not start:\n" + banner)), 30000);
  engine.stdout.on("data", (d) => {
    banner += d.toString();
    const m = banner.match(/(http:\/\/localhost:\d+\/auth\/local\?key=\S+)/);
    if (m?.[1]) { clearTimeout(t); res(m[1]); }
  });
  engine.stderr.on("data", (d) => (banner += d.toString()));
});
const token = execFileSync(process.execPath, [cli, "token", "tutorial"], { env }).toString().trim().split(/\s+/).pop()!;

const CAPTION_CSS = `#tut-cap{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:14px;
padding:14px 22px 14px 14px;border-radius:14px;background:rgba(14,12,10,.92);border:1.5px solid rgba(233,180,108,.45);box-shadow:0 18px 50px rgba(0,0,0,.55);
font:500 22px/1.2 Inter,system-ui,sans-serif;color:#f6efe5;transition:opacity .35s;white-space:nowrap}
#tut-cap b{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:#e9b46c;color:#1d1408;font:700 18px/1 Inter,system-ui,sans-serif}
#tut-cap span{color:#b9afa3;font-weight:400;font-size:18px;margin-left:4px}`;
async function caption(page: Page, n: number, text: string, sub = "") {
  await page.evaluate(([css, n, text, sub]) => {
    if (!document.getElementById("tut-css")) { const s = document.createElement("style"); s.id = "tut-css"; s.textContent = css; document.head.append(s); }
    let c = document.getElementById("tut-cap");
    if (!c) { c = document.createElement("div"); c.id = "tut-cap"; document.body.append(c); }
    c.innerHTML = `<b>${n}</b>${text}${sub ? `<span>${sub}</span>` : ""}`;
  }, [CAPTION_CSS, n, text, sub] as const);
}

const terminal = (lines: string[]) => `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;700&display=block" rel="stylesheet">
<style>html,body{margin:0;height:100%;background:radial-gradient(ellipse at 50% 30%,#2a1c16,#0b0907 70%)}
.t{position:absolute;left:50%;top:46%;transform:translate(-50%,-50%);width:1080px;border-radius:14px;background:#12100e;border:1.5px solid rgba(255,255,255,.1);box-shadow:0 40px 100px rgba(0,0,0,.6);overflow:hidden}
.bar{height:40px;display:flex;align-items:center;gap:8px;padding:0 16px;background:#1a1714;border-bottom:1px solid rgba(255,255,255,.06)}.bar i{width:12px;height:12px;border-radius:50%;background:#3a342e}
.bar span{margin-left:12px;font:400 15px Inter,sans-serif;color:#8f877c}
pre{margin:0;padding:26px 30px 34px;font:400 21px/1.6 "IBM Plex Mono",monospace;color:#e6ddd1;white-space:pre-wrap;min-height:420px}
.g{color:#e9b46c}.d{color:#8f877c}.p{color:#9ad7ff}</style></head><body>
<div class="t"><div class="bar"><i></i><i></i><i></i><span>Terminal</span></div><pre id="o"></pre></div>
<script>window.__lines=${JSON.stringify(lines)}</script></body></html>`;

const bannerLines = [
  `<span class="p">~ $</span> npx sietch-mcp`,
  ``,
  `  <span class="g">◆</span> <b>Sietch</b> <span class="d">0.1.0</span>  ·  a desktop for your agents, on this machine`,
  ``,
  `  Console   <span class="g">http://localhost:8787/console</span>`,
  `  MCP       <span class="g">http://localhost:8787/mcp</span>`,
  ``,
  `  <span class="d">Connect an agent:</span> sietch connect`,
  `  <span class="d">Stop with Ctrl+C. Only this computer can reach it.</span>`,
];

const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: work, size: { width: W, height: H } }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
let agent: ReturnType<typeof spawn> | undefined;
try {
  // scene 1: one command
  await page.setContent(terminal(bannerLines), { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await caption(page, 1, "Start Sietch with one command", "Windows · macOS · Linux");
  await page.evaluate(async () => {
    const o = document.getElementById("o")!; const L = (window as any).__lines as string[];
    const first = "npx sietch-mcp"; o.innerHTML = `<span class="p">~ $</span> `;
    for (const ch of first) { o.innerHTML += ch; await new Promise((r) => setTimeout(r, 85)); }
    await new Promise((r) => setTimeout(r, 700));
    o.innerHTML = L.join("\n");
  });
  await sleep(3200);

  // scene 2: the console opens, signed in
  await page.goto(link);
  await page.waitForURL(/\/console/);
  await page.waitForLoadState("networkidle");
  await caption(page, 2, "Your console opens, already signed in");
  await sleep(2500);
  await caption(page, 2, "Start a desktop", "a real browser that keeps its tabs and logins");
  const start = page.locator("#startBig:visible, #startBtn:visible").first();
  await start.hover(); await sleep(500); await start.click();
  await page.waitForFunction(() => /running/i.test(document.getElementById("state")?.textContent ?? ""), null, { timeout: 60000 }).catch(() => {});
  await sleep(2500);

  // scene 3: connect an agent
  await caption(page, 3, "Connect your agent over MCP", "Claude Code, Cursor, Claude Desktop, any MCP client");
  const mcp = page.locator("#mcpUrl");
  if (await mcp.count()) { await mcp.scrollIntoViewIfNeeded(); await mcp.hover(); }
  await sleep(3500);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await sleep(800);

  // scene 4: the agent works, live
  await caption(page, 4, "Watch the agent work, live", "every tool call lands in the audit trail");
  agent = spawn(process.execPath, [join(root, "node_modules/tsx/dist/cli.mjs"), join(root, "scripts/agent-demo.ts"), "https://sietch.works/docs"], {
    env: { ...env, SIETCH_URL: `http://localhost:${port}`, SIETCH_TOKEN: token },
    stdio: ["ignore", "pipe", "pipe"],
  });
  agent.stdout!.on("data", () => {}); agent.stderr!.on("data", () => {});
  // wait for the help request card
  const done = page.locator("#help button.primary").first();
  await done.waitFor({ state: "visible", timeout: 90000 });
  await sleep(1200);

  // scene 5: the agent asks for help
  await caption(page, 5, "The agent asks for help, you answer", "2FA codes and passwords never reach the agent");
  await done.scrollIntoViewIfNeeded(); await done.hover(); await sleep(2200);
  await done.click();
  await sleep(2500);

  // scene 6: take control
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await caption(page, 6, "Take control any time, then hand it back");
  const hold = page.locator("#holdBtn");
  await hold.hover(); await sleep(600); await hold.click();
  await sleep(1200);
  const screen = page.locator("#screen, #frame").first();
  const box = await screen.boundingBox();
  if (box) { await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.35, { steps: 20 }); await sleep(400); await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35); }
  await sleep(2000);
  await hold.click().catch(() => {});
  await sleep(1200);
  await caption(page, 7, "npx sietch-mcp", "sietch.works");
  await sleep(3000);
} finally {
  agent?.kill();
  await page.close();
  await ctx.close();
  await browser.close();
  engine.kill();
}

// webm → mp4 (H.264, web friendly) and a poster frame
mkdirSync(outDir, { recursive: true });
const webm = readdirSync(work).find((f) => f.endsWith(".webm"));
if (!webm) throw new Error("no video recorded");
const src = join(work, webm);
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", join(outDir, "tutorial.mp4")]);
execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", "22", "-i", join(outDir, "tutorial.mp4"), "-frames:v", "1", "-q:v", "4", join(outDir, "tutorial-poster.jpg")]);
rmSync(work, { recursive: true, force: true });
console.log("wrote web/landing/video/tutorial.mp4");
