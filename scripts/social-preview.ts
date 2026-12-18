// Renders github/social-preview.png (1280x640) from the site art and the mark. Usage: pnpm tsx scripts/social-preview.ts
import sharp from "sharp";
import { markInner } from "../src/http/mark.js";

const bg = await sharp("web/landing/img/usecases.webp").resize(1280, 640, { fit: "cover", position: "centre" }).modulate({ brightness: 0.55 }).blur(1.2).toBuffer();
const fg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640">
<defs><linearGradient id="v" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#0b0a09" stop-opacity=".2"/><stop offset=".55" stop-color="#0b0a09" stop-opacity=".55"/><stop offset="1" stop-color="#0b0a09" stop-opacity=".95"/></linearGradient></defs>
<rect width="1280" height="640" fill="url(#v)"/>
<g transform="translate(92 88) scale(2.3)">${markInner("s")}</g>
<text x="196" y="150" font-family="Georgia, 'Times New Roman', serif" font-size="56" fill="#f4eee6">Sietch</text>
<text x="96" y="380" font-family="Georgia, 'Times New Roman', serif" font-size="76" fill="#f4eee6">A computer that stays</text>
<text x="96" y="466" font-family="Georgia, 'Times New Roman', serif" font-size="76" fill="#f4eee6">on for every agent</text>
<rect x="96" y="518" width="372" height="58" rx="29" fill="#120f0c" fill-opacity=".85" stroke="#f05a40" stroke-opacity=".6"/>
<text x="124" y="556" font-family="Consolas, 'Courier New', monospace" font-size="27" fill="#f6b58a">npx sietch-mcp</text>
<text x="1184" y="556" text-anchor="end" font-family="Segoe UI, Arial, sans-serif" font-size="24" fill="#cfc6bb">MCP · Windows · macOS · Linux</text>
</svg>`;
await sharp(bg).composite([{ input: Buffer.from(fg) }]).png().toFile("github/social-preview.png");
console.log("social preview written");
