/**
 * Renders the Sietch banners: the site's hero background with the name on it, nothing else.
 * Run: pnpm tsx scripts/brand-banner.ts
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { markInner } from "../src/http/mark.js";

type Size = { name: string; w: number; h: number; nameScale?: number };
const sizes: Size[] = [
  { name: "x-1500x500", w: 1500, h: 500, nameScale: 0.65 },
  { name: "linkedin-1584x396", w: 1584, h: 396 },
  { name: "github-1280x640", w: 1280, h: 640 },
];

const out = (f: string) => fileURLToPath(new URL(`../brand/banner/${f}`, import.meta.url));
const bg = `data:image/webp;base64,${readFileSync(fileURLToPath(new URL("../web/landing/img/usecases.webp", import.meta.url))).toString("base64")}`;

function page({ w, h, nameScale = 1 }: Size): string {
  const name = Math.round(Math.min(h * 0.3, w * 0.1) * nameScale);
  return `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,400&display=block" rel="stylesheet">
<style>
html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:#0b0907}
.bg{position:absolute;inset:0;background:url(${bg}) center 42%/cover no-repeat}
.shade{position:absolute;inset:0;background:radial-gradient(ellipse 60% 70% at 50% 50%,rgba(8,6,5,.45),rgba(8,6,5,0) 70%),linear-gradient(180deg,rgba(8,6,5,.15),rgba(8,6,5,.35))}
.name{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:${Math.round(name * 0.28)}px}
.name svg{width:${Math.round(name * 0.95)}px;height:${Math.round(name * 0.95)}px;filter:drop-shadow(0 6px 30px rgba(0,0,0,.5))}
.name span{font:400 ${name}px/1 Newsreader,Georgia,serif;letter-spacing:-.02em;color:#f6efe5;text-shadow:0 4px 40px rgba(0,0,0,.55);transform:translateY(-${Math.round(name * 0.04)}px)}
</style></head><body>
<div class="bg"></div><div class="shade"></div>
<div class="name"><svg viewBox="0 0 40 40">${markInner("n")}</svg><span>Sietch</span></div>
</body></html>`;
}

const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
try {
  for (const s of sizes) {
    for (const scale of [1, 2]) {
      const p = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: scale });
      await p.setContent(page(s), { waitUntil: "networkidle" });
      await p.evaluate(() => document.fonts.ready);
      await p.screenshot({ path: out(`${s.name}${scale === 2 ? "@2x" : ""}.png`) });
      await p.close();
    }
    console.log("rendered", s.name);
  }
} finally {
  await browser.close();
}
