// Writes the Sietch mark into the static pages and image assets. Usage: pnpm tsx scripts/apply-mark.ts
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { markInner, markSvg } from "../src/http/mark.js";

const swap = (file: string, re: RegExp, to: string) => {
  const s = readFileSync(file, "utf8");
  if (!re.test(s)) throw new Error(`${file}: no logo found`);
  writeFileSync(file, s.replace(re, to));
};

// landing: the sprite's symbol
swap("web/landing/index.html", /<symbol id="i-mark"[\s\S]*?<\/symbol>/, `<symbol id="i-mark" viewBox="0 0 40 40">${markInner("sm")}</symbol>`);
// docs: inline copy in the header
swap("web/landing/docs.html", /<a class="brand" href="\/"><svg viewBox="0 0 40 40"[\s\S]*?<\/svg>Sietch<\/a>/, `<a class="brand" href="/">${markSvg("dm")}Sietch</a>`);

const file = (inner: string, size: number, bg?: string, pad = 0) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-pad} ${-pad} ${40 + 2 * pad} ${40 + 2 * pad}">${bg ?? ""}${inner}</svg>`;
writeFileSync("web/landing/favicon.svg", file(markInner("f"), 64));
writeFileSync("web/landing/mark.svg", file(markInner("m"), 512));

const avatarBg = `<defs><radialGradient id="bg" cx="50%" cy="42%" r="75%"><stop offset="0" stop-color="#2a1a14"/><stop offset=".6" stop-color="#121011"/><stop offset="1" stop-color="#0b0a0a"/></radialGradient></defs><rect x="-9" y="-9" width="58" height="58" fill="url(#bg)"/>`;
await sharp(Buffer.from(file(markInner("a"), 460, avatarBg, 9)), { density: 600 }).resize(460, 460).png().toFile("github/avatar.png");
await sharp(Buffer.from(file(markInner("p"), 180)), { density: 600 }).resize(180, 180).png().toFile("web/landing/apple-touch-icon.png");
console.log("mark applied");
