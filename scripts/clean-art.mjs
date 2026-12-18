// Prepares the landing art: removes the baked-in text and UI the page redraws, then widens each picture
// so it reaches both screen edges.
//   fill  rects: visible around the page's own text. Only the strokes of the baked text are found
//                (morphological top-hat) and replaced with content-aware fill (PatchMatch); the
//                background between the letters stays untouched, so nothing looks smudged.
//   cover rects: hidden under a page panel. The inside gets a plain fill; a band along the edge gets
//                content-aware fill so nothing shows around the panel.
// Coordinates are in the 2576 x 1449 frame the page uses.
// Usage: node scripts/clean-art.mjs [name]   (reads web/art-src/*.jpg, writes web/landing/img/*.webp)
import sharp from "sharp";
import { inpaint } from "./inpaint.mjs";

const FRAME_W = 2576;
export const EXT = 451; // frame pixels added on each side: covers screens up to ~2.4:1

const JOBS = {
  // the user's clean plate, scaled/offset to line up with the mockup (found with a search, see README)
  hero: { src: { file: "hero.bg.jpg", s: 1.165, ox: 0, oy: -196 }, fill: [], cover: [], widen: "dark" },
  console: {
    contrast: 80,
    fill: [
      [1143, 108, 1432, 162],
      [788, 190, 1788, 400, { mode: "v", grow: 7 }],
      [742, 416, 1833, 470, { mode: "v", grow: 6 }],
    ],
    cover: [[486, 528, 2092, 1449]],
  },
  usecases: { src: { file: "usecases.bg.jpg", s: 1.17, ox: -4, oy: -256 }, fill: [], cover: [], widen: "fade" },
  connect: {
    fill: [
      [1084, 101, 1492, 154, "r"],
      [848, 176, 1725, 392],
      [912, 400, 1663, 486],
    ],
    cover: [[560, 542, 2017, 1449]],
  },
  pricing: {
    fill: [
      [1168, 102, 1408, 154, "r"],
      [886, 170, 1692, 362],
      [822, 370, 1753, 425],
    ],
    cover: [
      [476, 497, 1000, 1250],
      [1025, 497, 1551, 1250],
      [1575, 497, 2100, 1250],
      [818, 1288, 1758, 1352],
    ],
  },
  // the mockup is a darker, closer view: fill the whole widened frame from the plate, then grade it
  // same scene as the use cases, fading into the footer
  faq: { src: { file: "usecases.bg.jpg", full: true, oy: -607 }, fill: [], cover: [], grade: "footer" },
};

const FILL_PAD = 6, COVER_PAD = 4, BAND = 26, MARGIN = 150;
const STROKE_R = 9, GROW = 5, CONTRAST = 24;

/** Separable square min/max filter over a crop. */
function rankFilter(src, w, h, r, max) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const pick = max ? Math.max : Math.min;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = src[y * w + x];
    for (let d = -r; d <= r; d++) { const X = x + d; if (X >= 0 && X < w) v = pick(v, src[y * w + X]); }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = tmp[y * w + x];
    for (let d = -r; d <= r; d++) { const Y = y + d; if (Y >= 0 && Y < h) v = pick(v, tmp[Y * w + x]); }
    out[y * w + x] = v;
  }
  return out;
}

/**
 * Pixels of small bright or dark marks (letters, icons, thin outlines) inside a rect:
 * white/black top-hat on luminance, thresholded, then grown to catch anti-aliasing and glow.
 * Returns image indices.
 */
function strokeMask(img, w, h, x0, y0, x1, y1, r, grow, contrast = CONTRAST, polarity = "both") {
  const pad = r + grow + 2;
  const X0 = Math.max(0, x0 - pad), Y0 = Math.max(0, y0 - pad), X1 = Math.min(w, x1 + pad), Y1 = Math.min(h, y1 + pad);
  const cw = X1 - X0, ch = Y1 - Y0;
  const L = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const i = ((Y0 + y) * w + X0 + x) * 3;
    L[y * cw + x] = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
  }
  const open = rankFilter(rankFilter(L, cw, ch, r, false), cw, ch, r, true);
  const close = rankFilter(rankFilter(L, cw, ch, r, true), cw, ch, r, false);
  let m = new Float32Array(cw * ch);
  for (let i = 0; i < m.length; i++) {
    const y = (i / cw) | 0, x = i % cw;
    const inside = X0 + x >= x0 && X0 + x < x1 && Y0 + y >= y0 && Y0 + y < y1;
    const bright = polarity !== "dark" && L[i] - open[i] > contrast;
    const dark = polarity !== "bright" && close[i] - L[i] > contrast;
    m[i] = inside && (bright || dark) ? 1 : 0;
  }
  m = rankFilter(m, cw, ch, grow, true);
  const out = [];
  for (let i = 0; i < m.length; i++) if (m[i]) out.push((Y0 + ((i / cw) | 0)) * w + X0 + (i % cw));
  return out;
}

/** Smooth fill of unknown pixels from known ones (for areas nobody sees, and as a starting guess). */
function pushPull(img, known, w, h) {
  const go = (im, k, w, h) => {
    if (w <= 2 || h <= 2) {
      const s = [0, 0, 0]; let t = 0;
      for (let i = 0; i < w * h; i++) { for (let c = 0; c < 3; c++) s[c] += im[i * 3 + c]; t += k[i]; }
      const o = new Float32Array(w * h * 3);
      for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) o[i * 3 + c] = t ? s[c] / t : 0;
      return o;
    }
    const w2 = Math.ceil(w / 2), h2 = Math.ceil(h / 2);
    const im2 = new Float32Array(w2 * h2 * 3), k2 = new Float32Array(w2 * h2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const j = (y >> 1) * w2 + (x >> 1), i = y * w + x;
      k2[j] += k[i] / 4;
      for (let c = 0; c < 3; c++) im2[j * 3 + c] += im[i * 3 + c] / 4;
    }
    const coarse = go(im2, k2, w2, h2);
    const o = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, j = (y >> 1) * w2 + (x >> 1);
      const a = Math.min(1, k[i]);
      for (let c = 0; c < 3; c++) o[i * 3 + c] = (k[i] > 0 ? im[i * 3 + c] / k[i] : 0) * a + coarse[j * 3 + c] * (1 - a);
    }
    return o;
  };
  const im = new Float32Array(img.length), k = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { k[i] = known[i]; for (let c = 0; c < 3; c++) im[i * 3 + c] = img[i * 3 + c] * known[i]; }
  const o = go(im, k, w, h);
  for (let i = 0; i < w * h; i++) if (!known[i]) for (let c = 0; c < 3; c++) img[i * 3 + c] = o[i * 3 + c];
}

function rectPx([a, b, c, d], s, pad, w, h) {
  return [Math.max(0, Math.floor(a * s) - pad), Math.max(0, Math.floor(b * s) - pad), Math.min(w, Math.ceil(c * s) + pad), Math.min(h, Math.ceil(d * s) + pad)];
}

async function clean(name) {
  const job = JOBS[name];
  const { width: w, height: h } = await sharp(`web/art-src/${name}.jpg`).metadata();
  const e0 = Math.round(EXT * (w / FRAME_W));
  let data;
  if (job.src) {
    const p = job.src;
    const meta = await sharp(`web/art-src/${p.file}`).metadata();
    const outW = p.full ? w + 2 * e0 : w;
    const s2 = p.full ? outW / meta.width : p.s;
    const rw = Math.round(meta.width * s2), rh = Math.round(meta.height * s2);
    const left = p.full ? 0 : -p.ox, top = -p.oy;
    // pad with edge colour when the plate is a few pixels short
    const big = await sharp(`web/art-src/${p.file}`).resize(rw, rh).extend({ right: Math.max(0, left + outW - rw), bottom: Math.max(0, top + h - rh), extendWith: "copy" }).toBuffer();
    data = await sharp(big).extract({ left, top, width: outW, height: h }).removeAlpha().raw().toBuffer();
    if (p.full) return finish(name, Float32Array.from(data), outW, h, e0, job);
  } else data = await sharp(`web/art-src/${name}.jpg`).removeAlpha().raw().toBuffer();
  const s = w / FRAME_W;
  const img = Float32Array.from(data);
  const hole = new Uint8Array(w * h); // every pixel that gets replaced
  const target = new Uint8Array(w * h); // pixels the content-aware fill produces
  const groups = [];
  const vRuns = []; // strokes filled by a vertical mirror blend instead of PatchMatch

  for (const r of job.fill) {
    const [x0, y0, x1, y1] = rectPx(r, s, Math.round(FILL_PAD * s), w, h);
    if (r[4] === "r") {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { hole[y * w + x] = 1; target[y * w + x] = 1; }
    } else {
      const opt = typeof r[4] === "object" ? r[4] : {};
      const m = strokeMask(img, w, h, x0, y0, x1, y1, Math.round(STROKE_R * s), Math.round((opt.grow ?? GROW) * s), opt.contrast ?? job.contrast ?? CONTRAST, opt.polarity ?? "both");
      if (opt.mode === "v") vRuns.push({ m, dir: opt.dir ?? [0, 1] });
      else for (const i of m) { hole[i] = 1; target[i] = 1; }
    }
    groups.push([x0, y0, x1, y1]);
  }
  for (const r of job.cover) {
    const [x0, y0, x1, y1] = rectPx(r, s, Math.round(COVER_PAD * s), w, h);
    const b = Math.round(BAND * s);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      hole[y * w + x] = 1;
      const edge = (x < x0 + b && x0 > 0) || (x >= x1 - b && x1 < w) || (y < y0 + b && y0 > 0) || (y >= y1 - b && y1 < h);
      if (edge) target[y * w + x] = 1;
    }
    groups.push([x0, y0, x1, y1]);
  }
  if (process.env.MASK) {
    const o = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) o[i * 3 + k] = target[i] ? (k === 0 ? 255 : 0) : data[i * 3 + k] * 0.6;
    await sharp(o, { raw: { width: w, height: h, channels: 3 } }).resize(1400).jpeg({ quality: 80 }).toFile(`${process.env.MASK}/${name}.mask.jpg`);
    return;
  }
  pushPull(img, hole.map((v) => 1 - v), w, h);

  // directional mirror blend: along a direction (vertical by default, or the grain of a texture), each
  // gap is filled with the texture before it, mirrored, cross-faded into the texture after it. Sources
  // skip every gap pixel, so no letter is ever copied.
  const gapAll = new Uint8Array(w * h);
  for (const { m } of vRuns) for (const i of m) gapAll[i] = 1;
  const filled = new Float32Array(img.length);
  for (const { m, dir } of vRuns) {
    const [dx, dy] = dir;
    const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
    // the n-th non-gap pixel walking from (x, y) in direction (sx, sy)
    const nth = (x, y, sx, sy, n) => {
      let lx = x, ly = y;
      for (let k = 0; k < 4000; k++) {
        x += sx; y += sy;
        if (!inside(x, y)) return [lx, ly];
        if (!gapAll[y * w + x]) { lx = x; ly = y; if (--n <= 0) return [x, y]; }
      }
      return [lx, ly];
    };
    for (const i of m) {
      const x = i % w, y = (i / w) | 0;
      let t1 = 0, t2 = 0;
      while (inside(x - (t1 + 1) * dx, y - (t1 + 1) * dy) && gapAll[(y - (t1 + 1) * dy) * w + x - (t1 + 1) * dx]) t1++;
      while (inside(x + (t2 + 1) * dx, y + (t2 + 1) * dy) && gapAll[(y + (t2 + 1) * dy) * w + x + (t2 + 1) * dx]) t2++;
      const g = t1 + t2 + 1, al = (t1 + 0.5) / g;
      const sx0 = x - t1 * dx, sy0 = y - t1 * dy, ex = x + t2 * dx, ey = y + t2 * dy;
      const [ux, uy] = nth(sx0, sy0, -dx, -dy, t1 + 1);
      const [vx, vy] = nth(ex, ey, dx, dy, t2 + 1);
      for (let k = 0; k < 3; k++) filled[i * 3 + k] = img[(uy * w + ux) * 3 + k] * (1 - al) + img[(vy * w + vx) * 3 + k] * al;
    }
  }
  for (const { m } of vRuns) for (const i of m) for (let k = 0; k < 3; k++) img[i * 3 + k] = filled[i * 3 + k];

  // merge groups that sit close together, then fill each in its own crop
  const m = Math.round(MARGIN * s);
  const boxes = groups.map(([a, b, c, d]) => [a - m, b - m, c + m, d + m]);
  for (let again = true; again; ) {
    again = false;
    outer: for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      if (A[0] < B[2] && B[0] < A[2] && A[1] < B[3] && B[1] < A[3]) {
        boxes[i] = [Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.max(A[2], B[2]), Math.max(A[3], B[3])];
        boxes.splice(j, 1);
        again = true;
        break outer;
      }
    }
  }
  for (const [a, b, c, d] of boxes) {
    const x0 = Math.max(0, a), y0 = Math.max(0, b), x1 = Math.min(w, c), y1 = Math.min(h, d);
    const cw = x1 - x0, ch = y1 - y0;
    const ci = new Float32Array(cw * ch * 3), ct = new Uint8Array(cw * ch), cv = new Uint8Array(cw * ch);
    let n = 0;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const i = (y0 + y) * w + x0 + x, o = y * cw + x;
      for (let k = 0; k < 3; k++) ci[o * 3 + k] = img[i * 3 + k];
      ct[o] = target[i]; cv[o] = hole[i];
      n += ct[o];
    }
    if (!n) continue;
    const t0 = Date.now();
    inpaint(ci, cw, ch, ct, cv, { seed: x0 * 31 + y0 });
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const i = (y0 + y) * w + x0 + x, o = y * cw + x;
      if (ct[o]) for (let k = 0; k < 3; k++) img[i * 3 + k] = ci[o * 3 + k];
    }
    console.log(`  ${name}: filled ${n} px (${cw}x${ch} crop) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }

  // widen: start from a mirror of the outer strip (keeps the layout of the scene), then let PatchMatch
  // rebuild it from real patches so it reads as more of the same place, not a reflection
  const e = Math.round(EXT * s);
  const W2 = w + 2 * e;
  const ui = new Uint8Array(w * h); // page UI drawn over the art: never a source for the side strips
  for (const r of [...job.cover, ...(job.nosrc ?? [])]) {
    const [x0, y0, x1, y1] = rectPx(r, s, Math.round(10 * s), w, h);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) ui[y * w + x] = 1;
  }
  const base = Float32Array.from(img);
  pushPull(base, ui.map((v) => 1 - v), w, h);
  const out = new Float32Array(W2 * h * 3);
  const tgt = new Uint8Array(W2 * h), bad = new Uint8Array(W2 * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < W2; x++) {
    const inner = x >= e && x < e + w;
    const edge = x < e ? job.widen === "edge" || job.widen === "edge-left" : job.widen === "edge";
    const sx = x < e ? (edge ? 0 : e - 1 - x) : x >= e + w ? (edge ? w - 1 : 2 * w + e - 1 - x) : x - e;
    const src = Math.min(w - 1, Math.max(0, sx));
    const from = inner ? img : base;
    for (let k = 0; k < 3; k++) out[(y * W2 + x) * 3 + k] = from[(y * w + src) * 3 + k];
    if (!inner) { tgt[y * W2 + x] = 1; bad[y * W2 + x] = 1; } else if (ui[y * w + src]) bad[y * W2 + x] = 1;
  }
  if (job.widen === "dark") {
    // cinematic: the plate's own edge colour (smoothed) sinks into the page dark; no copied texture at all
    const D = [8, 7, 7], R = 60, span = Math.round(e * 0.75);
    for (const side of [0, 1]) {
      const col = side ? e + w - 1 : e;
      const edge = new Float32Array(h * 3);
      for (let y = 0; y < h; y++) {
        let s0 = 0, s1 = 0, s2 = 0, n = 0;
        for (let dy = -R; dy <= R; dy++) for (let dx = 0; dx < 12; dx++) {
          const Y = Math.min(h - 1, Math.max(0, y + dy)), X = side ? col - dx : col + dx;
          const i = (Y * W2 + X) * 3; s0 += out[i]; s1 += out[i + 1]; s2 += out[i + 2]; n++;
        }
        edge[y * 3] = s0 / n; edge[y * 3 + 1] = s1 / n; edge[y * 3 + 2] = s2 / n;
      }
      for (let y = 0; y < h; y++) for (let d = 1; d <= e; d++) {
        const x = side ? col + d : col - d;
        const t = Math.min(1, d / span), k = (1 - t) * (1 - t) * 0.85;
        const i = (y * W2 + x) * 3;
        for (let q = 0; q < 3; q++) out[i + q] = edge[y * 3 + q] * k + D[q] * (1 - k);
      }
      // let the plate's outer band lean into it, so there is no hard seam
      const band = Math.round(e * 0.35);
      for (let y = 0; y < h; y++) for (let d = 0; d < band; d++) {
        const x = side ? col - d : col + d;
        const t = 1 - d / band, mix = 0.15 * t * t;
        const i = (y * W2 + x) * 3;
        for (let q = 0; q < 3; q++) out[i + q] = out[i + q] * (1 - mix) + edge[y * 3 + q] * 0.85 * mix;
      }
    }
  } else if (job.widen === "fade") {
    // no invented texture: a mirror of the edge that softens and sinks into the dark toward the screen edge
    const tmp = Float32Array.from(out);
    for (let y = 0; y < h; y++) for (let x = 0; x < W2; x++) {
      if (x >= e && x < e + w) continue;
      const d = x < e ? (e - x) / e : (x - e - w + 1) / e;
      const rad = Math.round(1 + 22 * d);
      let s0 = 0, s1 = 0, s2 = 0, n = 0;
      for (let dy = -rad; dy <= rad; dy += Math.max(1, rad >> 2)) for (let dx = -rad; dx <= rad; dx += Math.max(1, rad >> 2)) {
        const X = Math.min(W2 - 1, Math.max(0, x + dx)), Y = Math.min(h - 1, Math.max(0, y + dy));
        const i = (Y * W2 + X) * 3; s0 += tmp[i]; s1 += tmp[i + 1]; s2 += tmp[i + 2]; n++;
      }
      const k = 1 - 0.8 * Math.pow(d, 1.3);
      const i = (y * W2 + x) * 3;
      out[i] = (s0 / n) * k + 8 * (1 - k); out[i + 1] = (s1 / n) * k + 7 * (1 - k); out[i + 2] = (s2 / n) * k + 7 * (1 - k);
    }
  } else {
    const t0 = Date.now();
    inpaint(out, W2, h, tgt, bad, { seed: 99, keepInit: true });
    console.log(`  ${name}: widened by ${e}px each side in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < W2; x++) {
    const d = x < e ? (e - x) / e : x >= e + w ? (x - e - w + 1) / e : 0;
    if (!d) continue;
    const dark = 1 - 0.22 * d * d;
    for (let k = 0; k < 3; k++) out[(y * W2 + x) * 3 + k] *= dark;
  }

  return finish(name, out, W2, h, e, job);
}

async function finish(name, out, W2, h, e, job) {
  const w = W2 - 2 * e;
  if (job.grade === "footer") {
    for (let y = 0; y < h; y++) {
      const fy = y / h;
      const foot = fy < 0.6 ? 1 : fy > 0.67 ? 0 : 1 - (fy - 0.6) / 0.07;
      for (let x = 0; x < W2; x++) {
        const i = (y * W2 + x) * 3;
        out[i] = out[i] * foot + 11 * (1 - foot); out[i + 1] = out[i + 1] * foot + 10 * (1 - foot); out[i + 2] = out[i + 2] * foot + 9 * (1 - foot);
      }
    }
  }
  if (job.grade === "faq") {
    // darker hall, fading into the footer like the mockup
    for (let y = 0; y < h; y++) {
      const fy = y / h;
      const base = 0.5 - 0.12 * fy;
      const foot = fy < 0.58 ? 1 : fy > 0.67 ? 0 : 1 - (fy - 0.58) / 0.09;
      for (let x = 0; x < W2; x++) {
        const fx = Math.abs((x - W2 / 2) / (W2 / 2));
        const v = base * (1 - 0.25 * fx * fx) * foot;
        const i = (y * W2 + x) * 3;
        out[i] = out[i] * v + 11 * (1 - foot); out[i + 1] = out[i + 1] * v + 10 * (1 - foot); out[i + 2] = out[i + 2] * v + 9 * (1 - foot);
      }
    }
  }
  const buf = Buffer.alloc(out.length);
  let seed = 1234567;
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const x = ((i / 3) | 0) % W2;
    const g = x < e || x >= e + w ? ((seed / 0x7fffffff) - 0.5) * 5 : 0; // grain on the new strips
    buf[i] = Math.max(0, Math.min(255, Math.round(out[i] + g)));
  }
  const pic = () => sharp(buf, { raw: { width: W2, height: h, channels: 3 } });
  await pic().webp({ quality: 86 }).toFile(`web/landing/img/${name}.webp`);
  await pic().resize(1400).jpeg({ quality: 82 }).toFile(`${process.env.PREVIEW_DIR ?? "web/art-src"}/${name}.clean-preview.jpg`);
  console.log(`${name}: ${W2}x${h}`);
}

const only = process.argv[2];
for (const name of Object.keys(JOBS)) if (!only || only === name) await clean(name);
