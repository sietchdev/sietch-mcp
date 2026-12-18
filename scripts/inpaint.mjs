// Content-aware fill (Wexler et al. style): multi-scale PatchMatch + patch voting.
// Fills `target` pixels of an RGB float image using patches copied from pixels that are not `invalid`.

const R = 3; // patch radius -> 7x7 patches

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Box-downsample by 2. Masks are OR-ed so a coarse pixel is a hole if any child is. */
function down(img, T, V, w, h) {
  const w2 = w >> 1, h2 = h >> 1;
  const i2 = new Float32Array(w2 * h2 * 3), t2 = new Uint8Array(w2 * h2), v2 = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const o = y * w2 + x;
    let tt = 0, vv = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = (2 * y + dy) * w + 2 * x + dx;
      tt |= T[i]; vv |= V[i];
      for (let c = 0; c < 3; c++) i2[o * 3 + c] += img[i * 3 + c] / 4;
    }
    t2[o] = tt; v2[o] = vv;
  }
  return { img: i2, T: t2, V: v2, w: w2, h: h2 };
}

/** Patch centres whose whole patch is inside the image and free of invalid pixels. */
function validCentres(V, w, h) {
  const S = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += V[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; }
  }
  const ok = new Uint8Array(w * h);
  const list = [];
  for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) {
    const x0 = x - R, y0 = y - R, x1 = x + R + 1, y1 = y + R + 1;
    const n = S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0];
    if (n === 0) { ok[y * w + x] = 1; list.push(y * w + x); }
  }
  return { ok, list };
}

/** Centres whose patch touches a target pixel (the target dilated by R), kept inside the image. */
function targetCentres(T, w, h) {
  const out = [];
  const mark = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!T[y * w + x]) continue;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const X = Math.min(w - 1 - R, Math.max(R, x + dx)), Y = Math.min(h - 1 - R, Math.max(R, y + dy));
      const i = Y * w + X;
      if (!mark[i]) { mark[i] = 1; out.push(i); }
    }
  }
  out.sort((a, b) => a - b);
  return out;
}

function dist(img, w, p, q, best) {
  let d = 0;
  const px = p % w, py = (p / w) | 0, qx = q % w, qy = (q / w) | 0;
  for (let dy = -R; dy <= R; dy++) {
    let a = ((py + dy) * w + px - R) * 3, b = ((qy + dy) * w + qx - R) * 3;
    for (let k = 0; k < (2 * R + 1) * 3; k++) {
      const e = img[a + k] - img[b + k];
      d += e * e;
    }
    if (d >= best) return d;
  }
  return d;
}

function patchMatch(L, centres, nnf, nd, valid, iters, rand) {
  const { img, w, h } = L;
  const n = centres.length;
  const pos = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < n; i++) pos[centres[i]] = i;
  const tryQ = (i, p, q) => {
    if (q < 0 || q >= w * h || !valid.ok[q]) return;
    const d = dist(img, w, p, q, nd[i]);
    if (d < nd[i]) { nd[i] = d; nnf[i] = q; }
  };
  for (let it = 0; it < iters; it++) {
    const fwd = it % 2 === 0;
    for (let k = 0; k < n; k++) {
      const i = fwd ? k : n - 1 - k;
      const p = centres[i];
      const px = p % w;
      const step = fwd ? -1 : 1;
      // propagation from the left/right and above/below neighbours
      if (px + step >= 0 && px + step < w) {
        const j = pos[p + step];
        if (j >= 0) tryQ(i, p, nnf[j] - step);
      }
      const j2 = pos[p + step * w];
      if (p + step * w >= 0 && j2 !== undefined && j2 >= 0) tryQ(i, p, nnf[j2] - step * w);
      // random search around the current best
      let rad = Math.max(w, h);
      const bx = nnf[i] % w, by = (nnf[i] / w) | 0;
      while (rad >= 1) {
        const qx = Math.round(bx + (rand() * 2 - 1) * rad), qy = Math.round(by + (rand() * 2 - 1) * rad);
        if (qx >= R && qy >= R && qx < w - R && qy < h - R) tryQ(i, p, qy * w + qx);
        rad >>= 1;
      }
    }
  }
}

function vote(L, centres, nnf, nd, sharp) {
  const { img, T, w } = L;
  const acc = new Float32Array(img.length), ws = new Float32Array(T.length);
  let mean = 0;
  for (let i = 0; i < nd.length; i++) mean += nd[i];
  mean = mean / Math.max(1, nd.length) + 1e-3;
  for (let i = 0; i < centres.length; i++) {
    const p = centres[i], q = nnf[i];
    const wt = Math.exp(-nd[i] / (mean * sharp));
    const px = p % w, py = (p / w) | 0, qx = q % w, qy = (q / w) | 0;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const x = (py + dy) * w + px + dx;
      if (!T[x]) continue;
      const s = ((qy + dy) * w + qx + dx) * 3;
      acc[x * 3] += wt * img[s]; acc[x * 3 + 1] += wt * img[s + 1]; acc[x * 3 + 2] += wt * img[s + 2];
      ws[x] += wt;
    }
  }
  for (let x = 0; x < T.length; x++) if (T[x] && ws[x] > 0) for (let c = 0; c < 3; c++) img[x * 3 + c] = acc[x * 3 + c] / ws[x];
}

function smoothInit(L) {
  // fill targets from the boundary inwards (cheap starting guess for the coarsest level)
  const { img, T, w, h } = L;
  const known = new Uint8Array(T.length);
  for (let i = 0; i < T.length; i++) known[i] = T[i] ? 0 : 1;
  let left = T.reduce((a, b) => a + b, 0);
  while (left > 0) {
    const add = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (known[i]) continue;
      let s0 = 0, s1 = 0, s2 = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = Y * w + X;
        if (!known[j]) continue;
        s0 += img[j * 3]; s1 += img[j * 3 + 1]; s2 += img[j * 3 + 2]; n++;
      }
      if (n) add.push([i, s0 / n, s1 / n, s2 / n]);
    }
    if (!add.length) break;
    for (const [i, a, b, c] of add) { img[i * 3] = a; img[i * 3 + 1] = b; img[i * 3 + 2] = c; known[i] = 1; left--; }
  }
}

/**
 * img: Float32Array RGB (w*h*3), modified in place.
 * target: Uint8Array pixels to fill. invalid: Uint8Array pixels that may not be copied from (includes target).
 */
export function inpaint(img, w, h, target, invalid, { seed = 7, minSize = 48, keepInit = false } = {}) {
  const rand = rng(seed);
  const levels = [{ img, T: target, V: invalid, w, h }];
  while (true) {
    const L = levels[levels.length - 1];
    if (Math.min(L.w, L.h) / 2 < minSize) break;
    levels.push(down(L.img, L.T, L.V, L.w, L.h));
  }
  let prev = null;
  for (let li = levels.length - 1; li >= 0; li--) {
    const L = levels[li];
    const valid = validCentres(L.V, L.w, L.h);
    if (!valid.list.length) throw new Error("no source patches available");
    const centres = targetCentres(L.T, L.w, L.h);
    const nnf = new Int32Array(centres.length), nd = new Float32Array(centres.length).fill(Infinity);
    if (!prev) {
      if (!keepInit) smoothInit(L);
      for (let i = 0; i < centres.length; i++) nnf[i] = valid.list[(rand() * valid.list.length) | 0];
    } else {
      // upscale the coarser match field
      const pos = new Map();
      for (let i = 0; i < prev.centres.length; i++) pos.set(prev.centres[i], prev.nnf[i]);
      const pw = prev.w;
      for (let i = 0; i < centres.length; i++) {
        const p = centres[i], x = p % L.w, y = (p / L.w) | 0;
        const cx = Math.min(pw - 1, x >> 1), cy = Math.min(prev.h - 1, y >> 1);
        const cq = pos.get(cy * pw + cx);
        let q = -1;
        if (cq !== undefined) {
          const qx = (cq % pw) * 2 + (x & 1), qy = ((cq / pw) | 0) * 2 + (y & 1);
          if (qx < L.w && qy < L.h && valid.ok[qy * L.w + qx]) q = qy * L.w + qx;
        }
        nnf[i] = q >= 0 ? q : valid.list[(rand() * valid.list.length) | 0];
      }
      // initial guess at this level from the upscaled field
      for (let i = 0; i < centres.length; i++) nd[i] = dist(L.img, L.w, centres[i], nnf[i], Infinity);
      vote(L, centres, nnf, nd, 1);
    }
    const em = li === 0 ? 3 : 5;
    for (let e = 0; e < em; e++) {
      for (let i = 0; i < centres.length; i++) nd[i] = dist(L.img, L.w, centres[i], nnf[i], Infinity);
      patchMatch(L, centres, nnf, nd, valid, li === 0 ? 2 : 3, rand);
      vote(L, centres, nnf, nd, li === 0 && e === em - 1 ? 0.35 : 1);
    }
    prev = { centres, nnf, w: L.w, h: L.h };
  }
}
