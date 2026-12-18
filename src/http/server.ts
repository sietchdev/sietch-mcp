import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { WebSocketServer, WebSocket } from "ws";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { SCOPE, type DeskOAuthProvider } from "../auth/provider.js";
import type { Mailer } from "../auth/mailer.js";
import type { AuthStore } from "../auth/store.js";
import { webAuthRouter } from "../auth/web.js";
import { GateError, type Engine, type EngineEvent } from "../engine/engine.js";
import { RuntimeError } from "../runtime/types.js";
import type { Store, User } from "../store.js";
import { buildMcpServer } from "../mcp/tools.js";
import { viewerHtml } from "./viewer.js";
import { PlanError, type Plans } from "../plans.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

const VIEW_COOKIE = "kd_view";
const VIEW_TTL_MS = 30 * 60_000;

interface ViewSession { userId: string; expiresAt: number }

export interface AppOptions {
  publicUrl: string;
  secureCookies: boolean;
  auth: { provider: DeskOAuthProvider; store: AuthStore; mailer: Mailer; allowSignup: boolean; personal?: { keyFile: string; userId: string } };
  /** Only answer requests addressed to localhost (blocks DNS rebinding when bound to 127.0.0.1). */
  localOnly?: boolean;
  /** Number of proxies in front of this server (for rate limits and client IPs). */
  trustProxy?: number;
  /** Paid plans; without it every account is on the free limits. */
  plans?: Plans;
}

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  if (!h) return undefined;
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim();
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

function httpStatus(e: unknown): number {
  if (e instanceof GateError) return { takeover: 423, quota: 429, not_found: 404, limit: 409, invalid: 400 }[e.code];
  if (e instanceof RuntimeError) return { not_running: 409, bad_path: 400, not_supported: 501, failed: 502 }[e.code];
  return 500;
}

export function createApp(engine: Engine, store: Store, opts: AppOptions) {
  const views = new Map<string, ViewSession>();
  const origin = new URL(opts.publicUrl).origin;
  const mcpUrl = new URL(`${opts.publicUrl}/mcp`);
  const web = webAuthRouter(opts.auth.store, opts.auth.provider, opts.auth.mailer, {
    publicUrl: opts.publicUrl,
    secureCookies: opts.secureCookies,
    allowSignup: opts.auth.allowSignup,
    personal: opts.auth.personal,
  });

  const userFromView = (req: IncomingMessage): User | undefined => {
    const signedIn = web.sessionUser(req);
    if (signedIn) return signedIn;
    const t = cookie(req, VIEW_COOKIE);
    if (!t) return undefined;
    const s = views.get(t);
    if (!s || s.expiresAt <= Date.now()) {
      if (s) views.delete(t);
      return undefined;
    }
    return store.getUser(s.userId);
  };

  /**
   * REST auth: an API token (Bearer kd_...), or the signed-in browser session.
   * The short-lived view cookie (from a pasted token) is accepted on the console routes only.
   * Cookie-authenticated writes must come from our own origin.
   */
  const auth = (allowViewCookie: boolean) => (req: Request, res: Response, next: NextFunction) => {
    const token = bearer(req);
    let user: User | undefined;
    if (token) user = store.userForToken(token);
    else {
      user = web.sessionUser(req) ?? (allowViewCookie ? userFromView(req) : undefined);
      if (user && req.method !== "GET" && req.headers.origin !== origin) {
        res.status(403).json({ error: "cross-site request refused" });
        return;
      }
    }
    if (!user) {
      res
        .status(401)
        .set("WWW-Authenticate", 'Bearer realm="sietch-mcp"')
        .json({ error: "unauthorized", hint: "Send Authorization: Bearer <token>. Create one with `pnpm user:create <name>`." });
      return;
    }
    req.user = user;
    next();
  };

  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response) => {
      fn(req, res).catch((e: unknown) => {
        if (!res.headersSent) res.status(httpStatus(e)).json({ error: (e as Error).message });
      });
    };

  const app = express();
  app.disable("x-powered-by");
  if (opts.trustProxy) app.set("trust proxy", opts.trustProxy);
  if (opts.localOnly) {
    // a web page can point its own domain at 127.0.0.1; refuse requests not addressed to localhost
    app.use((req, res, next) => {
      const host = (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
      if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return next();
      res.status(421).type("text/plain").send("This server only answers on localhost.");
    });
  }
  app.use((_req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "same-origin"); // no-referrer would make browsers send "Origin: null" on our own form POSTs
    next();
  });

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, runtime: engine.runtime.kind });
  });

  // ---------------- OAuth 2.1 for MCP clients ----------------
  // /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource/mcp,
  // /register (dynamic client registration), /authorize, /token, /revoke
  app.use(
    mcpAuthRouter({
      provider: opts.auth.provider,
      issuerUrl: new URL(opts.publicUrl),
      resourceServerUrl: mcpUrl,
      scopesSupported: [SCOPE],
      resourceName: "Agent desktop",
      serviceDocumentationUrl: new URL(`${opts.publicUrl}/docs`),
    }),
  );
  app.use(web.router);

  // ---------------- MCP ----------------
  // Stateless streamable HTTP: one server and transport per request, bound to the caller.
  // Accepts OAuth access tokens and API tokens (kd_...).
  const mcpAuth = requireBearerAuth({
    verifier: opts.auth.provider,
    requiredScopes: [SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
    expectedResource: mcpUrl,
  });
  const mcpUser = (req: Request, res: Response, next: NextFunction) => {
    const user = store.getUser(String(req.auth?.extra?.userId ?? ""));
    if (!user) {
      res.status(401).json({ error: "account not found" });
      return;
    }
    req.user = user;
    next();
  };
  app.post("/mcp", express.json({ limit: "30mb" }), mcpAuth, mcpUser, wrap(async (req, res) => {
    const server = buildMcpServer(engine, req.user!);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }));
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. This server is stateless: POST only." }, id: null });
  };
  app.get("/mcp", mcpAuth, methodNotAllowed);
  app.delete("/mcp", mcpAuth, methodNotAllowed);

  // ---------------- REST for the person ----------------
  const api = express.Router();
  api.use(express.json({ limit: "1mb" }));

  api.get("/desktop", auth(true), wrap(async (req, res) => {
    res.json(await engine.status(req.user!));
  }));

  api.post("/desktop/start", auth(false), wrap(async (req, res) => {
    await engine.call(req.user!, "human", "desktop.open", {}, { mutates: false, needsMachine: true, metered: false }, async () => {});
    res.json(await engine.status(req.user!));
  }));

  api.post("/desktop/pause", auth(false), wrap(async (req, res) => {
    await engine.pause(req.user!, "human");
    res.json(await engine.status(req.user!));
  }));

  api.post("/takeover", auth(true), wrap(async (req, res) => {
    const hold = (req.body as { hold?: unknown })?.hold !== false;
    if (hold) res.json({ takeover: engine.takeover(req.user!) });
    else {
      engine.release(req.user!);
      res.json({ takeover: null });
    }
  }));

  // the live frame: the person looking does not count as activity, so it must not resume a paused desktop
  api.get("/desktop/screen.png", auth(true), wrap(async (req, res) => {
    const d = engine.desktopOf(req.user!);
    if (!(await engine.runtime.isRunning(d.id))) {
      res.status(409).json({ error: "desktop is not running" });
      return;
    }
    const png = await engine.runtime.screenshot(d.id);
    res.set("Content-Type", "image/png").set("Cache-Control", "no-store").send(png);
  }));

  /** Input from the viewer. Only while the person holds control, so the agent and the person never type at once. */
  api.post("/desktop/input", auth(true), wrap(async (req, res) => {
    const user = req.user!;
    const d = engine.desktopOf(user);
    if (!engine.takeoverOf(d.id)) throw new GateError("take control first", "invalid");
    const b = req.body as { kind?: string; x?: number; y?: number; button?: "left" | "right" | "middle"; double?: boolean; text?: string; key?: string };
    const spec = { mutates: true, needsMachine: true, metered: false };
    if (b.kind === "click" && Number.isFinite(b.x) && Number.isFinite(b.y)) {
      await engine.call(user, "human", "human.click", { x: b.x, y: b.y }, spec, (dd) => engine.runtime.click(dd.id, b.x!, b.y!, b.button ?? "left", !!b.double));
    } else if (b.kind === "type" && typeof b.text === "string" && b.text.length <= 2000) {
      // a person may type a password here: log the length only
      await engine.call(user, "human", "human.type", { text: `[${b.text.length} chars]` }, spec, (dd) => engine.runtime.type(dd.id, b.text!, false));
    } else if (b.kind === "key" && typeof b.key === "string" && b.key.length <= 60) {
      await engine.call(user, "human", "human.key", { key: b.key }, spec, (dd) => engine.runtime.key(dd.id, b.key!));
    } else throw new GateError("input is {kind:'click',x,y} | {kind:'type',text} | {kind:'key',key}", "invalid");
    res.json({ ok: true });
  }));

  api.get("/audit", auth(true), wrap(async (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
    const before = req.query.before ? Number(req.query.before) : undefined;
    res.json(engine.listAudit(req.user!, limit, before));
  }));

  api.get("/help", auth(true), wrap(async (req, res) => {
    res.json(store.listHelp(engine.desktopOf(req.user!).id));
  }));

  api.post("/help/:id", auth(true), wrap(async (req, res) => {
    const b = req.body as { outcome?: string; note?: string };
    if (b.outcome !== "resolved" && b.outcome !== "declined") throw new GateError("outcome is resolved or declined", "invalid");
    res.json(engine.answerHelp(req.user!, String(req.params.id), b.outcome, typeof b.note === "string" ? b.note.slice(0, 300) : null));
  }));

  api.get("/snapshots", auth(true), wrap(async (req, res) => {
    res.json(engine.listSnapshots(req.user!));
  }));
  api.post("/snapshots", auth(false), wrap(async (req, res) => {
    const name = String((req.body as { name?: unknown })?.name ?? `snapshot ${new Date().toISOString()}`).slice(0, 80);
    res.json(await engine.createSnapshot(req.user!, "human", name));
  }));
  api.post("/snapshots/:id/restore", auth(false), wrap(async (req, res) => {
    await engine.restoreSnapshot(req.user!, "human", String(req.params.id));
    res.json({ ok: true });
  }));
  api.delete("/snapshots/:id", auth(false), wrap(async (req, res) => {
    await engine.deleteSnapshot(req.user!, "human", String(req.params.id));
    res.json({ ok: true });
  }));

  /** Exchanges the bearer token for an HttpOnly cookie so the viewer can open SSE and the VNC socket. */
  api.post("/view-session", auth(false), (req, res) => {
    const t = randomBytes(24).toString("base64url");
    const expiresAt = Date.now() + VIEW_TTL_MS;
    views.set(t, { userId: req.user!.id, expiresAt });
    res.cookie(VIEW_COOKIE, t, { httpOnly: true, sameSite: "strict", secure: opts.secureCookies, maxAge: VIEW_TTL_MS, path: "/" });
    res.json({ expiresAt: new Date(expiresAt).toISOString() });
  });

  api.get("/events", auth(true), (req, res) => {
    const desktopId = engine.desktopOf(req.user!).id;
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.flushHeaders();
    const send = (e: EngineEvent) => {
      if (e.desktopId === desktopId) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    engine.events.on("event", send);
    req.on("close", () => {
      clearInterval(ping);
      engine.events.off("event", send);
    });
  });

  // ---- paid plans: link a wallet by signature, then a payment from it sets the tier ----
  const plans = opts.plans;
  const planErr = (res: Response, e: unknown) => res.status(e instanceof PlanError ? e.status : 500).json({ error: (e as Error).message });
  api.get("/plan", auth(true), (req, res) => {
    if (!plans) return void res.json({ tier: "free", wallet: null, pay: { ready: false } });
    res.json(plans.view(req.user!.id));
  });
  api.post("/plan/wallet/challenge", auth(false), express.json({ limit: "4kb" }), (req, res) => {
    if (!plans) return void res.status(503).json({ error: "plans are off on this server" });
    try {
      res.json(plans.challenge(req.user!.id, String(req.body?.address ?? ""), new URL(opts.publicUrl).host));
    } catch (e) {
      planErr(res, e);
    }
  });
  api.post("/plan/wallet/verify", auth(false), express.json({ limit: "8kb" }), (req, res) => {
    if (!plans) return void res.status(503).json({ error: "plans are off on this server" });
    plans.verify(req.user!.id, String(req.body?.nonce ?? ""), String(req.body?.signature ?? "")).then((v) => res.json(v), (e) => planErr(res, e));
  });
  api.delete("/plan/wallet", auth(false), (req, res) => {
    if (!plans) return void res.status(503).json({ error: "plans are off on this server" });
    res.json(plans.disconnect(req.user!.id));
  });
  api.post("/plan/payment", auth(false), express.json({ limit: "2kb" }), (req, res) => {
    if (!plans) return void res.status(503).json({ error: "plans are off on this server" });
    plans.claim(req.user!.id, String(req.body?.txHash ?? "")).then((v) => res.json(v), (e) => planErr(res, e));
  });
  api.put("/plan/idle", auth(false), express.json({ limit: "1kb" }), (req, res) => {
    if (!plans) return void res.status(503).json({ error: "plans are off on this server" });
    try {
      res.json(plans.setIdle(req.user!.id, Number(req.body?.minutes)));
    } catch (e) {
      planErr(res, e);
    }
  });

  app.use("/api", api);

  api.get("/me", auth(true), (req, res) => {
    res.json({ id: req.user!.id, name: req.user!.name, email: opts.auth.store.emailOf(req.user!.id), signedIn: !!web.sessionUser(req) });
  });

  // API tokens for clients without OAuth. A token is shown once, on creation.
  api.get("/tokens", auth(false), (req, res) => {
    res.json(store.listTokens(req.user!.id));
  });
  api.post("/tokens", auth(false), (req, res) => {
    const label = String(req.body?.label ?? "").trim().slice(0, 60) || "token";
    if (store.listTokens(req.user!.id).length >= 20) return void res.status(400).json({ error: "20 tokens at most; revoke one first" });
    res.status(201).json({ token: store.issueToken(req.user!.id, label), label });
  });
  api.delete("/tokens/:id", auth(false), (req, res) => {
    const id = String(req.params.id);
    if (!store.revokeTokenById(req.user!.id, id)) return void res.status(404).json({ error: "no such token" });
    res.json({ ok: true });
  });

  // ---------------- viewer ----------------

  // ---------- landing page (web/landing) ----------
  const siteDir = fileURLToPath(new URL("../../web/landing/", import.meta.url));
  const landingCsp =
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  app.get("/docs", (_req, res) => {
    res.set("Content-Security-Policy", landingCsp).sendFile(join(siteDir, "docs.html"));
  });
  app.use("/site", express.static(siteDir, { index: false, maxAge: process.env.NODE_ENV === "production" ? "1h" : 0 }));
  if (process.env.NODE_ENV !== "production") {
    // ?ref on the landing page overlays these, to line the page up with its art
    app.use("/site-ref", express.static(fileURLToPath(new URL("../../web/art-src/", import.meta.url)), { index: false }));
  }
  app.get("/", (_req, res) => {
    res.set("Content-Security-Policy", landingCsp).sendFile(path.join(siteDir, "index.html"));
  });

  app.get("/console", (_req, res) => {
    res
      .set("Content-Type", "text/html; charset=utf-8")
      .set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; frame-src 'self'; connect-src 'self'")
      .send(viewerHtml(opts.publicUrl));
  });

  // noVNC (docker runtime): /vnc/* is proxied to the desktop's websockify, cookie-authenticated
  app.use("/vnc", (req, res) => {
    const user = userFromView(req);
    if (!user) {
      res.status(401).send("open a view session first");
      return;
    }
    void (async () => {
      const d = engine.desktopOf(user);
      const view = await engine.runtime.liveView(d.id).catch(() => null);
      if (!view || view.kind !== "vnc") {
        res.status(409).send("no VNC for this desktop");
        return;
      }
      const upstream = httpRequest(
        { host: view.host, port: view.port, path: req.url || "/", method: req.method, headers: { accept: req.headers.accept ?? "*/*" } },
        (up) => {
          res.status(up.statusCode ?? 502);
          for (const [k, v] of Object.entries(up.headers)) if (v !== undefined && k !== "set-cookie") res.setHeader(k, v);
          up.pipe(res);
        },
      );
      upstream.on("error", () => res.status(502).end());
      upstream.end();
    })();
  });

  const server: Server = createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://x");
    const user = userFromView(req);
    if (!url.pathname.startsWith("/vnc/") || !user) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    void (async () => {
      const d = engine.desktopOf(user);
      const view = await engine.runtime.liveView(d.id).catch(() => null);
      if (!view || view.kind !== "vnc") {
        socket.write("HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (client) => {
        const upstream = new WebSocket(`ws://${view.host}:${view.port}/websockify`, ["binary"]);
        const pending: (Buffer | ArrayBuffer | Buffer[])[] = [];
        client.on("message", (m: Buffer | ArrayBuffer | Buffer[]) => (upstream.readyState === WebSocket.OPEN ? upstream.send(m as Buffer) : pending.push(m)));
        upstream.on("open", () => pending.splice(0).forEach((m) => upstream.send(m as Buffer)));
        upstream.on("message", (m: Buffer) => client.readyState === WebSocket.OPEN && client.send(m));
        const end = () => {
          client.close();
          upstream.close();
        };
        client.on("close", end);
        upstream.on("close", end);
        upstream.on("error", end);
      });
    })();
  });

  return {
    app,
    server,
    close: async () => {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      const done = new Promise<void>((r) => server.close(() => r()));
      // keep-alive and event-stream sockets would hold close() open; end them now
      server.closeIdleConnections();
      server.closeAllConnections();
      await done;
    },
  };
}
