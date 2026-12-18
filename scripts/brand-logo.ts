/** Exports the Sietch mark: SVG, transparent PNGs and round avatars. Run: pnpm tsx scripts/brand-logo.ts */
import sharp from "sharp";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { markInner } from "../src/http/mark.js";

const here = (f: string) => fileURLToPath(new URL(`../brand/logo/${f}`, import.meta.url));
const mark = (size: number, id = "m") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="${size}" height="${size}">${markInner(id)}</svg>`;
const avatar = (size: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="${size}" height="${size}">
<defs><radialGradient id="bg" cx="50%" cy="42%" r="70%"><stop offset="0" stop-color="#2a1c16"/><stop offset=".6" stop-color="#120d0a"/><stop offset="1" stop-color="#0b0907"/></radialGradient>
<radialGradient id="halo" cx="50%" cy="46%" r="40%"><stop offset="0" stop-color="#ff8a3c" stop-opacity=".35"/><stop offset="1" stop-color="#ff8a3c" stop-opacity="0"/></radialGradient></defs>
<rect width="400" height="400" fill="url(#bg)"/><rect width="400" height="400" fill="url(#halo)"/>
<g transform="translate(70 70) scale(6.5)">${markInner("av")}</g></svg>`;

writeFileSync(here("sietch-mark.svg"), mark(40));
writeFileSync(here("sietch-avatar.svg"), avatar(400));
for (const s of [64, 256, 512, 1024]) await sharp(Buffer.from(mark(s))).png().toFile(here(`sietch-mark-${s}.png`));
for (const s of [400, 1000]) await sharp(Buffer.from(avatar(s))).png().toFile(here(`sietch-avatar-${s}.png`));
// wordmark: mark + "Sietch" in the serif, for light and dark grounds
for (const [name, ink] of [["dark", "#f6efe5"], ["light", "#1a1410"]] as const) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="360" viewBox="0 0 1200 360">
<g transform="translate(40 40) scale(7)">${markInner("wm" + name)}</g>
<text x="370" y="238" font-family="Newsreader, Georgia, 'Times New Roman', serif" font-size="190" letter-spacing="-4" fill="${ink}">Sietch</text></svg>`;
  writeFileSync(here(`sietch-wordmark-${name}.svg`), svg);
}
console.log("logo files written");

// wordmark PNGs rendered in Chrome so the serif is the real Newsreader
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
try {
  for (const name of ["dark", "light"]) {
    const svg = readFileSync(here(`sietch-wordmark-${name}.svg`), "utf8");
    const p = await browser.newPage({ viewport: { width: 1200, height: 360 }, deviceScaleFactor: 2 });
    await p.setContent(`<!doctype html><link href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,400&display=block" rel="stylesheet"><style>html,body{margin:0;background:transparent}</style>${svg}`, { waitUntil: "networkidle" });
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: here(`sietch-wordmark-${name}.png`), omitBackground: true, clip: { x: 0, y: 0, width: 1200, height: 360 } });
    await p.close();
  }
} finally { await browser.close(); }
console.log("wordmarks rendered");
