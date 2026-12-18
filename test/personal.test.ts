import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../src/engine/engine.js";
import { createApp } from "../src/http/server.js";
import { Store } from "../src/store.js";
import { FakeRuntime } from "./fake-runtime.js";
import { AuthStore } from "../src/auth/store.js";
import { DeskOAuthProvider } from "../src/auth/provider.js";
import { MemoryMailer } from "../src/auth/mailer.js";

let base: string, port: number, close: () => Promise<void>, store: Store, dir: string, keyFile: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "sietch-personal-"));
  keyFile = join(dir, "login.key");
  store = new Store(":memory:");
  const engine = new Engine(store, new FakeRuntime(), { idlePauseMs: 60_000, dailyCallLimit: 1000, snapshotLimit: 1, auditRetentionDays: 7, takeoverMaxMs: 60_000 });
  const owner = store.createUser("me");
  const probe = (await import("node:net")).createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
  port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  base = `http://127.0.0.1:${port}`;
  const authStore = new AuthStore(store);
  const app = createApp(engine, store, {
    publicUrl: `http://localhost:${port}`,
    secureCookies: false,
    localOnly: true,
    auth: { store: authStore, provider: new DeskOAuthProvider(store, authStore, `http://localhost:${port}/mcp`), mailer: new MemoryMailer(), allowSignup: false, personal: { keyFile, userId: owner.id } },
  });
  await new Promise<void>((r) => app.server.listen(port, "127.0.0.1", () => r()));
  close = app.close;
});
afterAll(async () => {
  await close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** fetch() cannot set Host, so use http.request for the rebinding test. */
function withHost(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path: "/healthz", headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    r.on("error", reject);
    r.end();
  });
}

describe("personal mode", () => {
  it("answers only requests addressed to localhost", async () => {
    expect(await withHost(`localhost:${port}`)).toBe(200);
    expect(await withHost(`127.0.0.1:${port}`)).toBe(200);
    expect(await withHost("evil.example")).toBe(421);
    expect(await withHost(`attacker.test:${port}`)).toBe(421);
  });

  it("has no email sign-in", async () => {
    const page = await (await fetch(`${base}/auth/login`)).text();
    expect(page).toContain("sietch open");
    expect(page).not.toContain('name="email"');
    const r = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: `http://localhost:${port}` }, body: "email=a%40b.co", redirect: "manual" });
    expect(r.status).toBe(303);
  });

  it("signs in once with the key file, then the key is gone", async () => {
    const key = "k".repeat(32);
    expect((await fetch(`${base}/auth/local?key=${"x".repeat(32)}`, { redirect: "manual" })).status).toBe(403);
    writeFileSync(keyFile, key);
    expect((await fetch(`${base}/auth/local?key=${"x".repeat(32)}`, { redirect: "manual" })).status).toBe(403);
    const ok = await fetch(`${base}/auth/local?key=${key}`, { redirect: "manual" });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/console");
    const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
    expect(existsSync(keyFile)).toBe(false);
    const me = (await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()) as { name: string; signedIn: boolean };
    expect(me.signedIn).toBe(true);
    expect(me.name).toBe("me");
    // the same link does not work twice
    expect((await fetch(`${base}/auth/local?key=${key}`, { redirect: "manual" })).status).toBe(403);
  });

  it("refuses short or empty keys", async () => {
    writeFileSync(keyFile, "short");
    expect((await fetch(`${base}/auth/local?key=short`, { redirect: "manual" })).status).toBe(403);
    writeFileSync(keyFile, "");
    expect((await fetch(`${base}/auth/local?key=`, { redirect: "manual" })).status).toBe(403);
  });
});
