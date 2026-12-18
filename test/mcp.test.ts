import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Engine } from "../src/engine/engine.js";
import { createApp } from "../src/http/server.js";
import { Store } from "../src/store.js";
import { FakeRuntime } from "./fake-runtime.js";
import { AuthStore } from "../src/auth/store.js";
import { DeskOAuthProvider } from "../src/auth/provider.js";
import { MemoryMailer } from "../src/auth/mailer.js";

let base: string, token: string, close: () => Promise<void>, store: Store;

beforeAll(async () => {
  store = new Store(":memory:");
  const engine = new Engine(store, new FakeRuntime(), { idlePauseMs: 60_000, dailyCallLimit: 1000, snapshotLimit: 1, auditRetentionDays: 7, takeoverMaxMs: 60_000 });
  const user = store.createUser("mcp");
  token = store.issueToken(user.id, "test");
  // the public URL must be known before listening, so pick the port first
  const probe = (await import("node:net")).createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  base = `http://127.0.0.1:${port}`;
  const authStore = new AuthStore(store);
  const app = createApp(engine, store, {
    publicUrl: base,
    secureCookies: false,
    auth: { store: authStore, provider: new DeskOAuthProvider(store, authStore, `${base}/mcp`), mailer: new MemoryMailer(), allowSignup: true },
  });
  await new Promise<void>((r) => app.server.listen(port, "127.0.0.1", () => r()));
  close = app.close;
});
afterAll(async () => {
  await close();
  store.close();
});

async function connect(tok = token) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok}` } } }));
  return client;
}
const textOf = (r: unknown) => (((r as { content?: { type: string; text?: string }[] }).content ?? [])[0]?.text ?? "");

describe("MCP endpoint", () => {
  it("refuses requests without a valid token", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain("Bearer");
    await expect(connect("kd_wrong")).rejects.toThrow();
  });

  it("lists the tools", async () => {
    const c = await connect();
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "check_human_status", "desktop_browser", "desktop_click", "desktop_file", "desktop_pause", "desktop_screenshot",
      "desktop_shell", "desktop_snapshot", "desktop_status", "desktop_type", "desktop_ui", "request_human", "submit_code",
    ]);
    await c.close();
  });

  it("runs tools against the desktop and returns images", async () => {
    const c = await connect();
    const status = JSON.parse(textOf(await c.callTool({ name: "desktop_status", arguments: {} })));
    expect(status.status).toBe("not started");
    expect(textOf(await c.callTool({ name: "desktop_shell", arguments: { command: "echo hi" } }))).toContain("ran: echo hi");
    await c.callTool({ name: "desktop_file", arguments: { op: "write", path: "memo.md", content: "# memo" } });
    expect(textOf(await c.callTool({ name: "desktop_file", arguments: { op: "read", path: "memo.md" } }))).toBe("# memo");
    const shot = await c.callTool({ name: "desktop_screenshot", arguments: {} });
    expect((shot.content as { type: string }[])[0]?.type).toBe("image");
    await c.close();
  });

  it("reports a person's takeover to the agent as a tool error, then recovers", async () => {
    const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    await fetch(`${base}/api/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ hold: true }) });
    const c = await connect();
    const blocked = await c.callTool({ name: "desktop_click", arguments: { x: 10, y: 10 } });
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toMatch(/taken control/);
    await fetch(`${base}/api/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ hold: false }) });
    const ok = await c.callTool({ name: "desktop_click", arguments: { x: 10, y: 10 } });
    expect(ok.isError).toBeFalsy();
    await c.close();
  });

  it("walks a help request from the agent to the person and back", async () => {
    const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const c = await connect();
    const req = JSON.parse(textOf(await c.callTool({ name: "request_human", arguments: { kind: "2fa", message: "approve the GitHub login" } })));
    const open = (await (await fetch(`${base}/api/help`, { headers: auth })).json()) as { id: string; status: string }[];
    expect(open.find((h) => h.id === req.id)?.status).toBe("pending");
    await fetch(`${base}/api/help/${req.id}`, { method: "POST", headers: auth, body: JSON.stringify({ outcome: "resolved" }) });
    const st = JSON.parse(textOf(await c.callTool({ name: "check_human_status", arguments: { id: req.id } })));
    expect(st.status).toBe("resolved");
    await c.close();
  });

  it("validates arguments", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "desktop_browser", arguments: { action: "goto" } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/needs url/);
    await c.close();
  });

  it("keeps an audit trail visible over REST", async () => {
    const r = await fetch(`${base}/api/audit?limit=200`, { headers: { Authorization: `Bearer ${token}` } });
    const rows = (await r.json()) as { action: string }[];
    const names = rows.map((x) => x.action);
    expect(names).toContain("desktop_shell");
    expect(names).toContain("human.takeover");
    expect(names).toContain("request_human");
  });

  it("creates, lists, uses and revokes API tokens", async () => {
    const other = store.issueToken(store.createUser("other").id, "t");
    const h = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const made = await fetch(`${base}/api/tokens`, { method: "POST", headers: h, body: JSON.stringify({ label: "cursor" }) });
    expect(made.status).toBe(201);
    const { token: fresh } = (await made.json()) as { token: string };
    expect(fresh).toMatch(/^kd_/);
    const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${fresh}` } });
    expect(me.status).toBe(200);
    const list = (await (await fetch(`${base}/api/tokens`, { headers: h })).json()) as { id: string; label: string; lastUsedAt: number | null }[];
    const row = list.find((x) => x.label === "cursor")!;
    expect(row.lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain(fresh);
    // another account cannot revoke it
    expect((await fetch(`${base}/api/tokens/${row.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${other}` } })).status).toBe(404);
    expect((await fetch(`${base}/api/tokens/${row.id}`, { method: "DELETE", headers: h })).status).toBe(200);
    expect((await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${fresh}` } })).status).toBe(401);
  });

  it("serves the console page", async () => {
    const r = await fetch(`${base}/console`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Open your desktop");
  });

  it("serves the landing page and its assets under a strict CSP", async () => {
    const r = await fetch(`${base}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toContain("script-src 'self'");
    const html = await r.text();
    expect(html).toContain("Sietch");
    for (const asset of ["/site/landing.css", "/site/landing.js", "/site/img/hero.webp"]) {
      expect((await fetch(`${base}${asset}`)).status, asset).toBe(200);
    }
  });
});
