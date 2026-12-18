import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createServer as netServer, type AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { Engine } from "../src/engine/engine.js";
import { createApp } from "../src/http/server.js";
import { Store } from "../src/store.js";
import { AuthStore } from "../src/auth/store.js";
import { DeskOAuthProvider } from "../src/auth/provider.js";
import { MemoryMailer } from "../src/auth/mailer.js";
import { FakeRuntime } from "./fake-runtime.js";

let base: string, close: () => Promise<void>, store: Store, mailer: MemoryMailer;
const REDIRECT = "http://127.0.0.1:1/callback";

beforeAll(async () => {
  const probe = netServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  base = `http://127.0.0.1:${port}`;
  store = new Store(":memory:");
  mailer = new MemoryMailer();
  const authStore = new AuthStore(store);
  const engine = new Engine(store, new FakeRuntime(), { idlePauseMs: 60_000, dailyCallLimit: 1000, snapshotLimit: 1, auditRetentionDays: 7, takeoverMaxMs: 60_000 });
  const app = createApp(engine, store, {
    publicUrl: base,
    secureCookies: false,
    auth: { store: authStore, provider: new DeskOAuthProvider(store, authStore, `${base}/mcp`), mailer, allowSignup: true },
  });
  await new Promise<void>((r) => app.server.listen(port, "127.0.0.1", () => r()));
  close = app.close;
});
afterAll(async () => {
  await close();
  store.close();
});

// ---------- a tiny browser: follows nothing by itself, keeps cookies ----------
class Browser {
  cookies = new Map<string, string>();
  async go(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const r = await fetch(url.startsWith("http") ? url : base + url, { ...init, headers, redirect: "manual" });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(";");
      const [k, ...v] = kv!.split("=");
      this.cookies.set(k!, v.join("="));
    }
    return r;
  }
  post(url: string, form: Record<string, string>, extra: Record<string, string> = { origin: base }) {
    return this.go(url, { method: "POST", body: new URLSearchParams(form), headers: { "content-type": "application/x-www-form-urlencoded", ...extra } });
  }
}

/** Signs in through the email-code pages and approves the consent screen. Returns the final redirect. */
async function signInAndConsent(browser: Browser, authorizeUrl: string, email: string, decision = "allow"): Promise<URL> {
  let r = await browser.go(authorizeUrl);
  expect(r.status).toBe(302);
  let loc = r.headers.get("location")!;
  expect(loc).toMatch(/^\/auth\/authorize\?req=/);
  r = await browser.go(loc);
  if (r.status === 303) {
    const login = r.headers.get("location")!;
    expect(login).toMatch(/^\/auth\/login\?next=/);
    const next = new URL(login, base).searchParams.get("next")!;
    r = await browser.post("/auth/login", { email, next });
    expect(r.status).toBe(200);
    r = await browser.post("/auth/verify", { email, next, code: mailer.codes.get(email)! });
    expect(r.status).toBe(303);
    r = await browser.go(r.headers.get("location")!);
  }
  expect(r.status).toBe(200);
  const html = await r.text();
  expect(html).toContain("Allow access to your desktop?");
  const req = html.match(/name="req" value="([^"]+)"/)![1]!;
  const csrf = html.match(/name="csrf" value="([^"]+)"/)![1]!;
  r = await browser.post("/auth/authorize", { req, csrf, decision });
  expect(r.status).toBe(303);
  loc = r.headers.get("location")!;
  return new URL(loc);
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function register(name = "Test client") {
  const r = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  expect(r.status).toBe(201);
  return (await r.json()) as { client_id: string };
}

const token = (form: Record<string, string>) =>
  fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });

function authorizeUrl(clientId: string, challenge: string, state = "st4te") {
  const u = new URL(`${base}/authorize`);
  u.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state, scope: "desktop", resource: `${base}/mcp` }).toString();
  return u.href;
}

async function mcpWith(accessToken: string) {
  const c = new Client({ name: "t", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  return c;
}

describe("discovery", () => {
  it("points an unauthenticated MCP client at the authorization server", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(prm.resource).toBe(`${base}/mcp`);
    expect(prm.authorization_servers).toEqual([`${base}/`]);
    const asm = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(asm.registration_endpoint).toBe(`${base}/register`);
    expect(asm.code_challenge_methods_supported).toContain("S256");
  });

  it("keeps the Origin header on our own form posts (no-referrer would turn it into null)", async () => {
    const r = await fetch(`${base}/auth/login`);
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
  });
});

describe("authorization code flow", () => {
  it("signs in by email, asks consent, issues tokens that work at /mcp, and rotates refresh tokens", async () => {
    const { client_id } = await register("Claude");
    const { verifier, challenge } = pkce();
    const browser = new Browser();
    const back = await signInAndConsent(browser, authorizeUrl(client_id, challenge), "ana@example.com");
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st4te");
    const code = back.searchParams.get("code")!;

    // a wrong verifier fails (and the code is not burned by the PKCE check)
    const bad = await token({ grant_type: "authorization_code", code, code_verifier: "x".repeat(43), client_id, redirect_uri: REDIRECT });
    expect(bad.status).toBe(400);

    const ok = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: REDIRECT, resource: `${base}/mcp` });
    expect(ok.status).toBe(200);
    const t1 = (await ok.json()) as OAuthTokens;
    expect(t1.token_type.toLowerCase()).toBe("bearer");
    expect(t1.refresh_token).toBeTruthy();

    // codes are single use
    const again = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: REDIRECT });
    expect(again.status).toBe(400);

    const c = await mcpWith(t1.access_token);
    const status = JSON.parse(((await c.callTool({ name: "desktop_status", arguments: {} })).content as { text: string }[])[0]!.text);
    expect(status.status).toBe("not started");
    await c.close();

    // rotate
    const r2 = await token({ grant_type: "refresh_token", refresh_token: t1.refresh_token!, client_id });
    expect(r2.status).toBe(200);
    const t2 = (await r2.json()) as OAuthTokens;
    expect(t2.refresh_token).not.toBe(t1.refresh_token);

    // replaying the old refresh token ends the whole grant
    const replay = await token({ grant_type: "refresh_token", refresh_token: t1.refresh_token!, client_id });
    expect(replay.status).toBe(400);
    const dead = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${t2.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
    expect(dead.status).toBe(401);
  });

  it("returns access_denied when the person declines", async () => {
    const { client_id } = await register();
    const back = await signInAndConsent(new Browser(), authorizeUrl(client_id, pkce().challenge, "s2"), "ben@example.com", "deny");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("s2");
    expect(back.searchParams.get("code")).toBeNull();
  });

  it("refuses tokens for another resource and unknown scopes", async () => {
    const { client_id } = await register();
    const u = new URL(authorizeUrl(client_id, pkce().challenge));
    u.searchParams.set("resource", "https://evil.example/mcp");
    const r = await fetch(u, { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");
    u.searchParams.set("resource", `${base}/mcp`);
    u.searchParams.set("scope", "admin");
    const r2 = await fetch(u, { redirect: "manual" });
    expect(new URL(r2.headers.get("location")!).searchParams.get("error")).toBe("invalid_scope");
  });

  it("blocks consent forms without the CSRF token or from another origin", async () => {
    const { client_id } = await register();
    const browser = new Browser();
    let r = await browser.go(authorizeUrl(client_id, pkce().challenge));
    const reqId = new URL(r.headers.get("location")!, base).searchParams.get("req")!;
    // sign in first
    await browser.post("/auth/login", { email: "cy@example.com", next: "/" });
    await browser.post("/auth/verify", { email: "cy@example.com", next: "/", code: mailer.codes.get("cy@example.com")! });
    r = await browser.post("/auth/authorize", { req: reqId, csrf: "forged", decision: "allow" });
    expect(r.status).toBe(403);
    r = await browser.post("/auth/authorize", { req: reqId, csrf: "x", decision: "allow" }, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
  });

  it("limits wrong codes and only accepts same-site destinations after sign-in", async () => {
    const b = new Browser();
    await b.post("/auth/login", { email: "dee@example.com", next: "https://evil.example/" });
    let r: Response | undefined;
    for (let i = 0; i < 5; i++) r = await b.post("/auth/verify", { email: "dee@example.com", next: "/", code: "000000" === mailer.codes.get("dee@example.com") ? "111111" : "000000" });
    expect(r!.status).toBe(400);
    // the real code no longer works after five misses
    r = await b.post("/auth/verify", { email: "dee@example.com", next: "/", code: mailer.codes.get("dee@example.com")! });
    expect(await r.text()).toContain("expired");
    await b.post("/auth/login", { email: "dee@example.com", next: "//evil.example/" });
    r = await b.post("/auth/verify", { email: "dee@example.com", next: "//evil.example/", code: mailer.codes.get("dee@example.com")! });
    expect(r.headers.get("location")).toBe("/console");
  });

  it("lets a signed-in browser use the console API without a token", async () => {
    const b = new Browser();
    await b.post("/auth/login", { email: "eve@example.com", next: "/" });
    await b.post("/auth/verify", { email: "eve@example.com", next: "/", code: mailer.codes.get("eve@example.com")! });
    const me = await (await b.go("/api/me")).json();
    expect(me).toMatchObject({ email: "eve@example.com", signedIn: true });
    // a cookie-authenticated write from another origin is refused
    const r = await b.go("/api/takeover", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(403);
  });
});

describe("the MCP SDK's own OAuth client", () => {
  it("discovers, registers, signs in and connects", async () => {
    let saved: OAuthClientInformationMixed | undefined;
    let tokens: OAuthTokens | undefined;
    let verifier = "";
    let authUrl: URL | undefined;
    const provider: OAuthClientProvider = {
      redirectUrl: REDIRECT,
      clientMetadata: { client_name: "sdk-client", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" },
      clientInformation: () => saved,
      saveClientInformation: (c) => void (saved = c),
      tokens: () => tokens,
      saveTokens: (t) => void (tokens = t),
      redirectToAuthorization: (u) => void (authUrl = u),
      saveCodeVerifier: (v) => void (verifier = v),
      codeVerifier: () => verifier,
    };
    const mcpUrl = new URL(`${base}/mcp`);
    const client = new Client({ name: "sdk", version: "1" });
    const transport = new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider });
    await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(authUrl).toBeDefined();
    expect(saved?.client_id).toBeTruthy();

    const back = await signInAndConsent(new Browser(), authUrl!.href, "sdk@example.com");
    await transport.finishAuth(back.searchParams.get("code")!);
    expect(tokens?.access_token).toBeTruthy();

    const client2 = new Client({ name: "sdk", version: "1" });
    await client2.connect(new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider }));
    const names = (await client2.listTools()).tools.map((t) => t.name);
    expect(names).toContain("desktop_browser");
    await client2.close();
  });
});
