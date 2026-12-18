import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { parseUnits, toHex, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Engine } from "../src/engine/engine.js";
import { createApp } from "../src/http/server.js";
import { Store } from "../src/store.js";
import { Plans } from "../src/plans.js";
import { tierFor, type HolderConfig } from "../src/holder.js";
import { FakeRuntime } from "./fake-runtime.js";
import { AuthStore } from "../src/auth/store.js";
import { DeskOAuthProvider } from "../src/auth/provider.js";
import { MemoryMailer } from "../src/auth/mailer.js";

const holder: HolderConfig = {
  symbol: "SIETCH", token: "0x1111111111111111111111111111111111111111", chainId: 1, chainName: "test",
  rpcUrl: "http://127.0.0.1:1", decimals: 18, pro: "100000", team: "1000000",
};
// balances by wallet, instead of a chain
const balances = new Map<string, bigint>();
const reader = async (w: Address) => balances.get(w.toLowerCase()) ?? 0n;

let base: string, token: string, close: () => Promise<void>, store: Store, engine: Engine, plans: Plans, userId: string;

beforeAll(async () => {
  store = new Store(":memory:");
  plans = new Plans(store, holder, reader);
  engine = new Engine(store, new FakeRuntime(), { idlePauseMs: 20 * 60_000, dailyCallLimit: 1000, snapshotLimit: 1, auditRetentionDays: 7, takeoverMaxMs: 60_000, limitsFor: plans.limitsFor });
  const user = store.createUser("holder");
  userId = user.id;
  token = store.issueToken(user.id, "test");
  const probe = (await import("node:net")).createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  base = `http://127.0.0.1:${port}`;
  const authStore = new AuthStore(store);
  const app = createApp(engine, store, {
    publicUrl: base, secureCookies: false, plans,
    auth: { store: authStore, provider: new DeskOAuthProvider(store, authStore, `${base}/mcp`), mailer: new MemoryMailer(), allowSignup: true },
  });
  await new Promise<void>((r) => app.server.listen(port, "127.0.0.1", () => r()));
  close = app.close;
});
afterAll(async () => {
  await close();
  store.close();
});

const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${base}/api${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};

async function link(account = privateKeyToAccount(generatePrivateKey()), signer = account) {
  const c = await api("/plan/wallet/challenge", { method: "POST", body: JSON.stringify({ address: account.address }) });
  expect(c.status).toBe(200);
  const signature = await signer.signMessage({ message: c.body.message });
  return { nonce: c.body.nonce as string, signature, verify: () => api("/plan/wallet/verify", { method: "POST", body: JSON.stringify({ nonce: c.body.nonce, signature }) }) };
}

describe("plans by holding the token", () => {
  it("maps balances to tiers at the thresholds", () => {
    expect(tierFor(0n, holder)).toBe("free");
    expect(tierFor(parseUnits("99999.99", 18), holder)).toBe("free");
    expect(tierFor(parseUnits("100000", 18), holder)).toBe("pro");
    expect(tierFor(parseUnits("1000000", 18), holder)).toBe("team");
  });

  it("starts free, with the free limits", async () => {
    const r = await api("/plan");
    expect(r.body.tier).toBe("free");
    expect(r.body.token.ready).toBe(true);
    const d = engine.desktopOf(store.getUser(userId)!);
    expect(engine.limits(d)).toMatchObject({ snapshotLimit: 1, auditRetentionDays: 7, dailyCallLimit: 1000 });
  });

  it("a signed wallet that holds enough becomes Pro and lifts the limits", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    balances.set(account.address.toLowerCase(), parseUnits("250000", 18));
    const { verify } = await link(account);
    const r = await verify();
    expect(r.status).toBe(200);
    expect(r.body.tier).toBe("pro");
    expect(r.body.wallet).toBe(account.address);
    expect(r.body.balance).toBe("250000");
    const d = engine.desktopOf(store.getUser(userId)!);
    expect(engine.limits(d)).toMatchObject({ snapshotLimit: 10, auditRetentionDays: 30, dailyCallLimit: 10_000 });
    expect((await engine.status(store.getUser(userId)!)).quota.limit).toBe(10_000);
  });

  it("refuses a signature from another wallet, and a nonce used twice", async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    const thief = privateKeyToAccount(generatePrivateKey());
    const forged = await link(owner, thief);
    expect((await forged.verify()).status).toBe(401);
    expect((await forged.verify()).status).toBe(400); // the nonce is gone after one try
    const good = await link(owner);
    expect((await good.verify()).status).toBe(200);
    expect((await good.verify()).status).toBe(400);
  });

  it("lets Pro pick an idle pause within its range, and free not at all", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    balances.set(account.address.toLowerCase(), parseUnits("100000", 18));
    expect((await (await link(account)).verify()).body.tier).toBe("pro");
    expect((await api("/plan/idle", { method: "PUT", body: JSON.stringify({ minutes: 2 }) })).status).toBe(400);
    const ok = await api("/plan/idle", { method: "PUT", body: JSON.stringify({ minutes: 90 }) });
    expect(ok.status).toBe(200);
    expect((await engine.status(store.getUser(userId)!)).idlePauseAfterMinutes).toBe(90);
    // disconnecting drops back to free and the default idle pause
    expect((await api("/plan/wallet", { method: "DELETE" })).body.tier).toBe("free");
    expect((await engine.status(store.getUser(userId)!)).idlePauseAfterMinutes).toBe(20);
    expect((await api("/plan/idle", { method: "PUT", body: JSON.stringify({ minutes: 90 }) })).status).toBe(403);
  });

  it("a recheck drops the plan when the tokens are sold", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    balances.set(account.address.toLowerCase(), parseUnits("2000000", 18));
    expect((await (await link(account)).verify()).body.tier).toBe("team");
    balances.set(account.address.toLowerCase(), 0n);
    await plans.recheck(Date.now() + 7 * 60 * 60_000);
    expect((await api("/plan")).body.tier).toBe("free");
  });

  it("does not sign in when the token is not configured", async () => {
    const off = new Plans(store, { ...holder, token: null }, reader);
    expect(() => off.challenge(userId, privateKeyToAccount(generatePrivateKey()).address, "x")).toThrow(/not configured/);
    expect(toHex("ok")).toBe("0x6f6b");
  });
});
