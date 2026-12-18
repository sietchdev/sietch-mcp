import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { BRAND_CSS, FONTS_LINK, MARK_SVG } from "../http/viewer.js";
import type { IncomingMessage } from "node:http";
import express, { type Request, type Response, type Router } from "express";
import type { User } from "../store.js";
import type { Mailer } from "./mailer.js";
import type { DeskOAuthProvider } from "./provider.js";
import { normaliseEmail, type AuthStore } from "./store.js";

export const SESSION_COOKIE = "kd_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;

export interface WebAuthOptions {
  publicUrl: string;
  secureCookies: boolean;
  allowSignup: boolean;
  /** Personal mode: sign in with the one-time key the CLI writes to this file. */
  personal?: { keyFile: string; userId: string };
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Only same-site relative paths are allowed as a post-sign-in destination. */
function safeNext(next: unknown): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/console";
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Sietch</title>${FONTS_LINK}<style>${BRAND_CSS}
body{min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(ellipse 60% 50% at 50% 0%,rgba(231,161,94,.10),transparent 70%),var(--bg)}
main{width:100%;max-width:420px;background:var(--panel);border:1px solid var(--line);border-radius:22px;padding:30px 28px;box-shadow:0 30px 80px rgba(0,0,0,.5)}
h1{font:400 32px/1.12 var(--serif);margin:22px 0 8px;letter-spacing:-.01em}p{color:var(--mute);margin:0 0 18px}p b{color:var(--ink);font-weight:500}
input{margin-bottom:12px}.code{letter-spacing:.45em;font:500 22px var(--mono);text-align:center;height:52px}
form button.primary{width:100%;height:42px;font-size:14px}.row{display:flex;gap:10px}.row button{flex:1;height:42px}
.card{border:1px solid var(--line2);background:var(--panel2);border-radius:14px;padding:16px;margin:0 0 18px}.card b{color:var(--gold2);font-weight:500}
.err{color:var(--bad)}.mono{font-family:var(--mono);font-size:12.5px;word-break:break-all}ul{color:var(--mute);padding-left:18px;margin:8px 0 0}
.foot{margin-top:18px;color:var(--dim);font-size:12.5px}.foot a{color:var(--mute)}
</style></head><body><main><a class="brand" href="/">${MARK_SVG}Sietch</a>${body}</main></body></html>`;
}

/** Browser sign-in (email code), sessions and the OAuth consent page. */
export function webAuthRouter(auth: AuthStore, provider: DeskOAuthProvider, mailer: Mailer, opts: WebAuthOptions) {
  const csrfKey = randomBytes(32);
  const origin = new URL(opts.publicUrl).origin;
  const router: Router = express.Router();
  router.use(express.urlencoded({ extended: false, limit: "16kb" }));

  const csrfFor = (session: string, scope: string) => createHmac("sha256", csrfKey).update(`${session}\n${scope}`).digest("base64url");
  const csrfOk = (session: string, scope: string, given: unknown) => {
    if (typeof given !== "string") return false;
    const want = Buffer.from(csrfFor(session, scope));
    const got = Buffer.from(given);
    return want.length === got.length && timingSafeEqual(want, got);
  };

  // POSTs from another site never count: the Origin header, when sent, must be ours
  router.use((req, res, next) => {
    if (req.method === "POST" && req.headers.origin && req.headers.origin !== origin) {
      res.status(403).send(page("Blocked", `<h1>Blocked</h1><p>This form was sent from another site.</p>`));
      return;
    }
    res.set("Cache-Control", "no-store").set("X-Frame-Options", "DENY").set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'");
    next();
  });

  const emailForm = (next: string, error = "", email = "") =>
    page("Sign in", `<h1>Sign in</h1><p>We email you a 6-digit code. ${opts.allowSignup ? "A new address gets a new account." : ""}</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/auth/login"><input type="hidden" name="next" value="${esc(next)}">
<input name="email" type="email" required autocomplete="email" placeholder="you@example.com" value="${esc(email)}" autofocus>
<button class="primary" type="submit">Send code</button></form>
<p class="foot">By continuing you agree to the <a href="/#faq">terms</a>.</p>`);

  const codeForm = (email: string, next: string, error = "") =>
    page("Enter code", `<h1>Check your email</h1><p>Enter the code sent to <b>${esc(email)}</b>. It expires in 10 minutes.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/auth/verify"><input type="hidden" name="email" value="${esc(email)}"><input type="hidden" name="next" value="${esc(next)}">
<input class="code" name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" required autocomplete="one-time-code" autofocus>
<div class="row"><button class="primary" type="submit">Sign in</button></div></form>`);

  router.get("/auth/login", (req, res) => {
    if (opts.personal) {
      return void res.send(page("Sign in", `<h1>Open from your terminal</h1><p>This desktop runs on your own machine. To sign in, run this in a terminal:</p>
<div class="card mono">sietch open</div><p>It opens this browser already signed in. Then reload this page.</p>`));
    }
    res.send(emailForm(safeNext(req.query.next)));
  });

  // personal mode: the CLI writes a random key to a file only this user can read, and opens /auth/local?key=…
  router.get("/auth/local", (req: Request, res: Response) => {
    const p = opts.personal;
    if (!p) return void res.status(404).end();
    const next = safeNext(req.query.next);
    let want = "";
    try { want = readFileSync(p.keyFile, "utf8").trim(); } catch {}
    const given = String(req.query.key ?? "");
    const ok = want.length >= 32 && given.length === want.length && timingSafeEqual(Buffer.from(given), Buffer.from(want));
    if (!ok) return void res.status(403).send(page("Link used", `<h1>This link was already used</h1><p>Run <span class="mono">sietch open</span> again for a fresh one.</p>`));
    try { unlinkSync(p.keyFile); } catch {}
    const session = auth.createSession(p.userId, SESSION_TTL_MS);
    res.cookie(SESSION_COOKIE, session, { httpOnly: true, sameSite: "lax", secure: opts.secureCookies, maxAge: SESSION_TTL_MS, path: "/" });
    res.redirect(303, next);
  });

  router.post("/auth/login", (req: Request, res: Response) => {
    if (opts.personal) return void res.redirect(303, "/auth/login");
    const next = safeNext(req.body.next);
    const email = normaliseEmail(String(req.body.email ?? ""));
    if (!email) return void res.status(400).send(emailForm(next, "That does not look like an email address.", String(req.body.email ?? "")));
    if (!opts.allowSignup && !auth.userByEmail(email)) {
      // same answer as success, so the form does not reveal which addresses have accounts
      return void res.send(codeForm(email, next));
    }
    const code = auth.issueLoginCode(email);
    if (!code) return void res.status(429).send(emailForm(next, "Too many codes for this address. Try again in an hour.", email));
    mailer.sendLoginCode(email, code).then(
      () => res.send(codeForm(email, next)),
      () => res.status(502).send(emailForm(next, "We could not send the email. Try again shortly.", email)),
    );
  });

  router.post("/auth/verify", (req: Request, res: Response) => {
    if (opts.personal) return void res.redirect(303, "/auth/login");
    const next = safeNext(req.body.next);
    const email = normaliseEmail(String(req.body.email ?? ""));
    if (!email) return void res.redirect(303, `/auth/login?next=${encodeURIComponent(next)}`);
    const result = auth.checkLoginCode(email, String(req.body.code ?? ""));
    if (result === "wrong") return void res.status(400).send(codeForm(email, next, "That code is not right."));
    if (result === "expired") return void res.status(400).send(emailForm(next, "That code expired. Ask for a new one.", email));
    const user = auth.userByEmail(email) ?? (opts.allowSignup ? auth.createUserWithEmail(email) : undefined);
    if (!user) return void res.status(403).send(emailForm(next, "Sign-ups are closed."));
    const session = auth.createSession(user.id, SESSION_TTL_MS);
    res.cookie(SESSION_COOKIE, session, { httpOnly: true, sameSite: "lax", secure: opts.secureCookies, maxAge: SESSION_TTL_MS, path: "/" });
    res.redirect(303, next);
  });

  router.post("/auth/logout", (req, res) => {
    const s = readCookie(req, SESSION_COOKIE);
    if (s) auth.endSession(s);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.redirect(303, "/");
  });

  router.get("/auth/authorize", (req, res) => {
    const id = String(req.query.req ?? "");
    const p = provider.pending(id);
    if (!p) return void res.status(400).send(page("Expired", `<h1>This request expired</h1><p>Go back to your app and connect again.</p>`));
    const session = readCookie(req, SESSION_COOKIE);
    const user = session ? auth.sessionUser(session) : undefined;
    if (!session || !user) return void res.redirect(303, `/auth/login?next=${encodeURIComponent(`/auth/authorize?req=${id}`)}`);
    const email = auth.emailOf(user.id) ?? user.name;
    const host = new URL(p.redirectUri).host || p.redirectUri;
    res.send(
      page("Allow access", `<h1>Allow access to your desktop?</h1>
<div class="card"><b>${esc(p.clientName)}</b> wants to use your desktop.
<ul><li>see the screen, files and browser</li><li>click, type and run commands</li><li>pause and take snapshots</li></ul>
<p class="mono" style="margin-top:10px">returns to ${esc(host)}</p></div>
<p>Signed in as ${esc(email)}. You can watch and take over at any time from the console.</p>
<form method="post" action="/auth/authorize"><input type="hidden" name="req" value="${esc(id)}"><input type="hidden" name="csrf" value="${csrfFor(session, id)}">
<div class="row"><button class="primary" name="decision" value="allow">Allow</button><button name="decision" value="deny">Deny</button></div></form>`),
    );
  });

  router.post("/auth/authorize", (req: Request, res: Response) => {
    const id = String(req.body.req ?? "");
    const session = readCookie(req, SESSION_COOKIE);
    const user = session ? auth.sessionUser(session) : undefined;
    if (!session || !user) return void res.redirect(303, `/auth/login?next=${encodeURIComponent(`/auth/authorize?req=${id}`)}`);
    if (!csrfOk(session, id, req.body.csrf)) return void res.status(403).send(page("Blocked", `<h1>Blocked</h1><p>The form is stale. Reload it.</p>`));
    try {
      const to = req.body.decision === "allow" ? provider.approve(id, user) : provider.deny(id);
      if (!to) return void res.status(400).send(page("Expired", `<h1>This request expired</h1><p>Go back to your app and connect again.</p>`));
      res.redirect(303, to);
    } catch (e) {
      res.status(400).send(page("Expired", `<h1>Could not finish</h1><p>${esc((e as Error).message)}</p>`));
    }
  });

  /** The signed-in person behind a request, if any (used by the console and REST). */
  const sessionUser = (req: IncomingMessage): User | undefined => {
    const s = readCookie(req, SESSION_COOKIE);
    return s ? auth.sessionUser(s) : undefined;
  };

  return { router, sessionUser };
}
