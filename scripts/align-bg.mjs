// Usage: node scripts/align-bg.mjs <name>  -> scale/offset that lines web/art-src/<name>.bg.jpg up with <name>.jpg
// find scale/offset that maps the clean background onto the mockup (robust error, coarse-to-fine)
import sharp from "sharp";
const [,, name] = process.argv;
const D = 4;
const gray = async (src, w, h) => (await sharp(src).resize(w, h, { fit: "fill" }).greyscale().raw().toBuffer());
const mw = 2688 / D, mh = 1512 / D;
const mock = await gray(`web/art-src/${name}.jpg`, mw, mh);
let best = { e: Infinity };
for (let s = 1.13; s <= 1.21; s += 0.005) {
  const cw = Math.round(2304 * s / D), ch = Math.round(1728 * s / D);
  const cl = await gray(`web/art-src/${name}.bg.jpg`, cw, ch);
  for (let oy = Math.min(0, mh - ch); oy <= Math.max(0, mh - ch); oy++) for (let ox = Math.min(0, mw - cw); ox <= Math.max(0, mw - cw); ox++) {
    let e = 0, n = 0;
    for (let y = 0; y < mh; y += 2) for (let x = 0; x < mw; x += 2) {
      const X = x - ox, Y = y - oy;
      if (X < 0 || Y < 0 || X >= cw || Y >= ch) { e += 40; n++; continue; }
      e += Math.min(40, Math.abs(mock[y * mw + x] - cl[Y * cw + X])); n++;
    }
    e /= n;
    if (e < best.e) best = { e, s, ox: ox * D, oy: oy * D };
  }
}
console.log(name, JSON.stringify(best));
