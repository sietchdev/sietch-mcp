/**
 * Renders the Sietch banners: a desert at dusk, the mark's sun half set behind the dunes,
 * its forked path cut into the sand and agents of light walking it. Tagline right, domain
 * bottom right. Run: pnpm tsx scripts/brand-banner.ts
 */
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { markInner } from "../src/http/mark.js";

type Size = { name: string; w: number; h: number; safeLeft: number };
const sizes: Size[] = [
  { name: "x-1500x500", w: 1500, h: 500, safeLeft: 0 },
  { name: "linkedin-1584x396", w: 1584, h: 396, safeLeft: 0 },
  { name: "github-1280x640", w: 1280, h: 640, safeLeft: 0 },
];

// deterministic noise so every render is the same
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function dune(w: number, base: number, amp: number, waves: number, phase: number): string {
  const pts: string[] = [];
  for (let x = -20; x <= w + 20; x += 10) {
    const t = x / w;
    const y = base - amp * (0.55 * Math.sin(t * Math.PI * waves + phase) + 0.3 * Math.sin(t * Math.PI * waves * 2.3 + phase * 1.7) + 0.15 * Math.sin(t * Math.PI * waves * 5.1));
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return `M${pts[0]} L${pts.slice(1).join(" L")} L${w + 20},2000 L-20,2000 Z`;
}

function ripples(w: number, top: number, bottom: number, n: number, phase: number): string {
  let d = "";
  for (let i = 0; i < n; i++) {
    const y0 = top + ((bottom - top) * i) / n;
    const a = 3 + 5 * (i / n);
    let p = "";
    for (let x = -20; x <= w + 20; x += 14) {
      const y = y0 + a * Math.sin(x / (60 + 30 * (i % 3)) + phase + i * 0.9) + 2 * Math.sin(x / 23 + i);
      p += (p ? " L" : "M") + `${x.toFixed(1)},${y.toFixed(1)}`;
    }
    d += `<path d="${p}" />`;
  }
  return d;
}

function page(s: Size): string {
  const { w, h } = s;
  seed = 7;
  const sunX = w * 0.27, sunY = h * 0.66, sunR = Math.min(h * 0.62, w * 0.2);
  const horizon = h * 0.7;
  // the forked path: from the sun's foot down to the viewer, splitting in two
  const fx = sunX, fy = horizon + h * 0.02;
  const roadL = `M${fx},${fy} C${fx - w * 0.01},${h * 0.85} ${fx - w * 0.08},${h * 0.93} ${fx - w * 0.2},${h + 30}`;
  const roadR = `M${fx},${fy} C${fx + w * 0.01},${h * 0.85} ${fx + w * 0.1},${h * 0.93} ${fx + w * 0.24},${h + 30}`;
  const stars = Array.from({ length: Math.round(w / 9) }, () => {
    const x = rnd() * w, y = rnd() * h * 0.55, r = rnd() < 0.08 ? 1.3 : 0.6 + rnd() * 0.5;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" opacity="${(0.25 + rnd() * 0.6).toFixed(2)}"/>`;
  }).join("");
  const walkers = (id: string, n: number, dur: number) =>
    Array.from({ length: n }, (_, k) => {
      const t = (k + 0.5) / n; // static positions for the still render
      return `<circle class="walker" r="${(2.2 + 2.2 * t).toFixed(1)}"><animateMotion dur="${dur}s" repeatCount="indefinite" begin="-${(t * dur).toFixed(2)}s" keyPoints="0;1" keyTimes="0;1" calcMode="linear"><mpath href="#${id}"/></animateMotion></circle>`;
    }).join("");
  const tagSize = Math.round(Math.min(h * 0.15, w * 0.045));
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;1,6..72,400&family=Inter:wght@400;500&family=IBM+Plex+Mono:wght@400;500&display=block" rel="stylesheet">
<style>
html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:#0b0907}
.stage{position:relative;width:${w}px;height:${h}px}
svg.scene{position:absolute;inset:0}
.walker{fill:#ffe3b0;filter:drop-shadow(0 0 4px #ffb347) drop-shadow(0 0 10px #ff8a2a)}
.copy{position:absolute;right:${Math.round(w * 0.055)}px;top:50%;transform:translateY(-58%);text-align:right}
.eyebrow{display:inline-flex;align-items:center;gap:${Math.round(h * 0.022)}px;font:500 ${Math.round(h * 0.034)}px/1 "IBM Plex Mono",monospace;letter-spacing:.18em;text-transform:uppercase;color:#e9b46c;margin-bottom:${Math.round(h * 0.045)}px}
.eyebrow svg{width:${Math.round(h * 0.07)}px;height:${Math.round(h * 0.07)}px}
h1{margin:0;white-space:nowrap;font:400 ${tagSize}px/1.02 Newsreader,Georgia,serif;letter-spacing:-.02em;color:#f6efe5;text-shadow:0 2px 30px rgba(0,0,0,.6)}
h1 em{font-style:italic;color:#f6cf92}
.sub{margin-left:auto;max-width:${Math.round(w * 0.44)}px;margin-top:${Math.round(h * 0.04)}px;font:400 ${Math.round(h * 0.038)}px/1.4 Inter,sans-serif;color:#c9bfb2}
.domain{position:absolute;right:${Math.round(w * 0.03)}px;bottom:${Math.round(h * 0.06)}px;display:flex;align-items:center;gap:10px;font:500 ${Math.round(h * 0.04)}px/1 "IBM Plex Mono",monospace;color:#f6efe5;letter-spacing:.02em}
.domain i{width:8px;height:8px;border-radius:50%;background:#3ddc84;box-shadow:0 0 10px #3ddc84}
.grain{position:absolute;inset:0;opacity:.13;mix-blend-mode:overlay;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>")}
</style></head><body><div class="stage">
<svg class="scene" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#0d1018"/><stop offset=".45" stop-color="#2a2230"/><stop offset=".68" stop-color="#7a4636"/><stop offset=".78" stop-color="#c2643a"/>
  </linearGradient>
  <radialGradient id="glow" cx="${sunX}" cy="${sunY}" r="${sunR * 2.2}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#ff9a3c" stop-opacity=".55"/><stop offset=".35" stop-color="#e2582f" stop-opacity=".22"/><stop offset="1" stop-color="#e2582f" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="d1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a3426"/><stop offset="1" stop-color="#2a1812"/></linearGradient>
  <linearGradient id="d2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a2219"/><stop offset="1" stop-color="#170d09"/></linearGradient>
  <linearGradient id="d3" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2a1710"/><stop offset=".3" stop-color="#4a2a1b"/><stop offset=".6" stop-color="#1a0f0a"/><stop offset="1" stop-color="#0e0806"/></linearGradient>
  <linearGradient id="road" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffcf8a" stop-opacity=".9"/><stop offset="1" stop-color="#ff8a3c" stop-opacity=".25"/></linearGradient>
  <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset=".35" stop-color="#0b0907" stop-opacity="0"/><stop offset=".95" stop-color="#0b0907" stop-opacity=".78"/></linearGradient>
  <clipPath id="above"><rect x="0" y="0" width="${w}" height="${horizon + 4}"/></clipPath>
</defs>
<rect width="${w}" height="${h}" fill="url(#sky)"/>
<g fill="#fff">${stars}</g>
<rect width="${w}" height="${h}" fill="url(#glow)"/>
<!-- the sun: the Sietch mark, setting -->
<g clip-path="url(#above)" opacity=".97">
  <g transform="translate(${sunX - sunR},${sunY - sunR}) scale(${(sunR * 2) / 40})">${markInner("sun")}</g>
</g>
<!-- sun reflected as heat shimmer -->
<g opacity=".18" stroke="#ffb35a" stroke-width="1.2" fill="none">${ripples(w, horizon + 6, horizon + 24, 4, 0.4).replace(/<path /g, `<path clip-path="url(#none)" `)}</g>
<path d="${dune(w, horizon + 4, h * 0.035, 3.1, 0.6)}" fill="url(#d1)"/>
<g opacity=".22" stroke="#ffb98a" stroke-width="1" fill="none">${ripples(w, horizon + 18, h * 0.86, 7, 1.2)}</g>
<path d="${dune(w, h * 0.84, h * 0.05, 2.2, 2.4)}" fill="url(#d2)"/>
<g opacity=".16" stroke="#ffb98a" stroke-width="1" fill="none">${ripples(w, h * 0.86, h * 1.02, 5, 2.8)}</g>
<path d="${dune(w, h * 0.97, h * 0.07, 1.4, 4.1)}" fill="url(#d3)"/>
<!-- the forked path -->
<path id="rl" d="${roadL}" fill="none" stroke="url(#road)" stroke-width="${(h * 0.012).toFixed(1)}" stroke-linecap="round"/>
<path id="rr" d="${roadR}" fill="none" stroke="url(#road)" stroke-width="${(h * 0.012).toFixed(1)}" stroke-linecap="round"/>
<path d="${roadL}" fill="none" stroke="#fff3df" stroke-width="1" stroke-dasharray="6 9" opacity=".55"/>
<path d="${roadR}" fill="none" stroke="#fff3df" stroke-width="1" stroke-dasharray="6 9" opacity=".55"/>
${walkers("rl", 4, 9)}${walkers("rr", 5, 10)}
<rect width="${w}" height="${h}" fill="url(#fade)"/>
</svg>
<div class="grain"></div>
<div class="copy">
  <div class="eyebrow"><svg viewBox="0 0 40 40">${markInner("eb")}</svg>Sietch · MCP desktop engine</div>
  <h1>A computer that stays on<br>for <em>every agent</em>.</h1>
  <div class="sub">Same tabs, same logins, same files. Watched live, yours to take over.</div>
</div>
<div class="domain"><i></i>sietch.works</div>
</div></body></html>`;
}

const out = new URL("../brand/banner/", import.meta.url);
const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
try {
  for (const s of sizes) {
    const html = page(s);
    const p = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2 });
    await p.setContent(html, { waitUntil: "networkidle" });
    await p.evaluate(() => document.fonts.ready);
    // freeze the walkers mid-stride for the still
    await p.evaluate(() => (document.querySelector("svg.scene") as SVGSVGElement).pauseAnimations());
    await p.waitForTimeout(300);
    await p.screenshot({ path: fileURLToPath(new URL(`${s.name}@2x.png`, out)) });
    const p1 = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 1 });
    await p1.setContent(html, { waitUntil: "networkidle" });
    await p1.evaluate(() => document.fonts.ready);
    await p1.evaluate(() => (document.querySelector("svg.scene") as SVGSVGElement).pauseAnimations());
    await p1.waitForTimeout(300);
    await p1.screenshot({ path: fileURLToPath(new URL(`${s.name}.png`, out)) });
    await p.close(); await p1.close();
    console.log("rendered", s.name);
  }
} finally {
  await browser.close();
}
