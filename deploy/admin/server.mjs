// sietch.works admin: set the token CA shown on the site, without a redeploy.
// Runs on the server behind nginx (127.0.0.1:8811). No dependencies; Node 22.
//   GET  /api/site            public: { token, symbol, updatedAt }
//   GET  /admin               the admin page
//   POST /api/admin/login     { password } -> session cookie
//   GET  /api/admin/me        is this browser signed in?
//   POST /api/admin/site      { token, symbol }  (signed in)
//   POST /api/admin/logout
// Env: ADMIN_HASH = "scrypt$<salt hex>$<hash hex>", STATE_DIRECTORY (systemd), PORT.
import { createServer } from "node:http";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { scryptSync, timingSafeEqual, randomBytes } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8811);
const stateDir = process.env.STATE_DIRECTORY || join(here, ".state");
const file = join(stateDir, "site.json");
const ORIGIN = process.env.SITE_ORIGIN || "https://sietch.works";
const [, saltHex, hashHex] = String(process.env.ADMIN_HASH || "").split("$");
if (!saltHex || !hashHex) { console.error("ADMIN_HASH is not set"); process.exit(1); }
const salt = Buffer.from(saltHex, "hex"), hash = Buffer.from(hashHex, "hex");

const SESSION_MS = 12 * 3600e3;
const sessions = new Map(); // id -> expires
// The password is short, so guessing is the threat: few tries per IP, and a lock for everyone after many.
const PER_IP = 5, IP_WINDOW = 15 * 60e3, GLOBAL = 25, GLOBAL_WINDOW = 60 * 60e3;
const fails = new Map(); // ip -> [times]
let globalFails = [];

await mkdir(stateDir, { recursive: true });
const load = async () => readFile(file, "utf8").then(JSON.parse).catch(() => ({ token: "", symbol: "SIETCH", updatedAt: 0 }));
const save = async (v) => { const tmp = file + ".tmp"; await writeFile(tmp, JSON.stringify(v, null, 2)); await rename(tmp, file); };

const pages = { "/admin": ["admin.html", "text/html; charset=utf-8"], "/admin/admin.js": ["admin.js", "text/javascript"] };
const sec = {
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const send = (res, code, body, extra = {}) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", ...sec, ...extra });
  res.end(JSON.stringify(body));
};
const body = (req) => new Promise((ok) => {
  let s = "";
  req.on("data", (c) => { s += c; if (s.length > 4096) req.destroy(); });
  req.on("end", () => { try { ok(JSON.parse(s || "{}")); } catch { ok({}); } });
});
const cookie = (req) => Object.fromEntries((req.headers.cookie || "").split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf("="); return [c.slice(0, i), c.slice(i + 1)]; }));
const signedIn = (req) => { const id = cookie(req).sa; const exp = id && sessions.get(id); if (!exp) return false; if (exp < Date.now()) { sessions.delete(id); return false; } return true; };
const ipOf = (req) => String(req.headers["x-real-ip"] || req.socket.remoteAddress || "?");
const sameOrigin = (req) => !req.headers.origin || req.headers.origin === ORIGIN;

const EVM = /^0x[0-9a-fA-F]{40}$/;
const SOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  try {
    if (req.method === "GET" && path === "/api/site") {
      const v = await load();
      return send(res, 200, { token: v.token, symbol: v.symbol, updatedAt: v.updatedAt }, { "cache-control": "no-cache", "access-control-allow-origin": "*" });
    }
    if (req.method === "GET" && pages[path]) {
      const [f, type] = pages[path];
      res.writeHead(200, { "content-type": type, "cache-control": "no-store", ...sec });
      return res.end(await readFile(join(here, f)));
    }
    if (!path.startsWith("/api/admin/")) return send(res, 404, { error: "not found" });
    if (req.method !== "GET" && !sameOrigin(req)) return send(res, 403, { error: "Wrong origin" });

    if (path === "/api/admin/me") return send(res, 200, { signedIn: signedIn(req), site: signedIn(req) ? await load() : null });

    if (req.method === "POST" && path === "/api/admin/login") {
      const ip = ipOf(req), now = Date.now();
      const mine = (fails.get(ip) || []).filter((t) => now - t < IP_WINDOW);
      globalFails = globalFails.filter((t) => now - t < GLOBAL_WINDOW);
      if (mine.length >= PER_IP) return send(res, 429, { error: `Too many wrong passwords. Try again in ${Math.ceil((IP_WINDOW - (now - mine[0])) / 60e3)} min.` });
      if (globalFails.length >= GLOBAL) return send(res, 429, { error: "Sign-in is locked for a while after many wrong passwords. Try again later." });
      const { password = "" } = await body(req);
      const got = scryptSync(String(password).slice(0, 200), salt, hash.length);
      await new Promise((r) => setTimeout(r, 400));
      if (!timingSafeEqual(got, hash)) {
        mine.push(now); fails.set(ip, mine); globalFails.push(now);
        console.log(`login failed from ${ip}`);
        return send(res, 401, { error: `Wrong password. ${PER_IP - mine.length} tries left.` });
      }
      fails.delete(ip);
      const id = randomBytes(32).toString("hex");
      sessions.set(id, Date.now() + SESSION_MS);
      console.log(`login from ${ip}`);
      return send(res, 200, { ok: true }, { "set-cookie": `sa=${id}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}` });
    }
    if (req.method === "POST" && path === "/api/admin/logout") {
      sessions.delete(cookie(req).sa);
      return send(res, 200, { ok: true }, { "set-cookie": "sa=; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0" });
    }
    if (req.method === "POST" && path === "/api/admin/site") {
      if (!signedIn(req)) return send(res, 401, { error: "Sign in first" });
      const b = await body(req);
      const token = String(b.token ?? "").trim();
      const symbol = String(b.symbol ?? "SIETCH").trim().replace(/^\$/, "").toUpperCase();
      if (token && !EVM.test(token) && !SOL.test(token)) return send(res, 400, { error: "That doesn't look like a contract address (0x… with 40 hex characters)." });
      if (!/^[A-Z0-9]{1,12}$/.test(symbol)) return send(res, 400, { error: "Ticker: letters and numbers, up to 12." });
      const v = { token, symbol, updatedAt: Date.now() };
      await save(v);
      console.log(`site updated from ${ipOf(req)}: token=${token || "(empty)"} symbol=${symbol}`);
      return send(res, 200, v);
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: "Server error" });
  }
}).listen(port, "127.0.0.1", () => console.log(`sietch-admin on 127.0.0.1:${port}`));
