// Builds the public website (landing + docs) as static files in site-dist/.
// The engine serves the same pages itself; on the public site the console lives on each user's own machine.
// Usage: node scripts/build-site.mjs
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const src = new URL("../web/landing/", import.meta.url);
const out = new URL("../site-dist/", import.meta.url);
rmSync(out, { recursive: true, force: true });
mkdirSync(new URL("site/img/", out), { recursive: true });

for (const f of ["landing.css", "landing.js", "docs.css", "docs.js", "favicon.svg", "mark.svg", "apple-touch-icon.png"]) cpSync(new URL(f, src), new URL(`site/${f}`, out));
cpSync(new URL("img/usecases.webp", src), new URL("site/img/usecases.webp", out));
cpSync(new URL("video/", src), new URL("site/video/", out), { recursive: true });
cpSync(new URL("../../github/social-preview.png", src), new URL("site/og.png", out));

const local = "http://localhost:8787";
// cache busting: /site/x.css?v=<content hash>, so a deploy shows up at once despite the 1h cache
const version = (name) => createHash("sha256").update(readFileSync(new URL(name, src))).digest("hex").slice(0, 10);
const bust = (html) => html.replace(/(href|src)="\/site\/((?:landing|docs)\.(?:css|js))"/g, (_m, attr, name) => `${attr}="/site/${name}?v=${version(name)}"`);
const rewrite = (html) => {
  html = html
    .replace('<div class="right"><a href="/console">Login</a><a class="cta" href="/console">Open console</a></div>',
      `<div class="right"><a href="${local}/console">My console</a><a class="cta" href="/docs#install">Get started</a></div>`)
    .replaceAll('href="/console"', `href="${local}/console"`);
  if (html.includes('href="/auth/')) throw new Error("a sign-in link would break on the public site");
  return bust(html);
};
writeFileSync(new URL("index.html", out), rewrite(readFileSync(new URL("index.html", src), "utf8")));
writeFileSync(new URL("docs.html", out), rewrite(readFileSync(new URL("docs.html", src), "utf8")));
writeFileSync(new URL("robots.txt", out), "User-agent: *\nAllow: /\n");
console.log("site-dist ready");
