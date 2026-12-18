import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { parseUnits, toHex, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Engine } from "../src/engine/engine.js";
import { createApp } from "../src/http/server.js";
import { Store } from "../src/store.js";
import { Plans } from "../src/plans.js";
import { marketPriceReader, tierFor, type HolderConfig } from "../src/holder.js";
import { FakeRuntime } from "./fake-runtime.js";
import { AuthStore } from "../src/auth/store.js";
import { DeskOAuthProvider } from "../src/auth/provider.js";
import { MemoryMailer } from "../src/auth/mailer.js";

const holder: HolderConfig = {
  symbol: "SIETCH", token: "0x1111111111111111111111111111111111111111", chainId: 1, chainName: "test",
  rpcUrl: "http://127.0.0.1:1", decimals: 18, proUsd: 60, teamUsd: 100, priceUsd: 0.001,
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
  it("maps the dollar value of a balance to tiers: $60 Pro, $100 Team", () => {
    expect(tierFor(0n, holder, 0.001)).toBe("free");
    expect(tierFor(parseUnits("59000", 18), holder, 0.001)).toBe("free"); // $59
    expect(tierFor(parseUnits("60000", 18), holder, 0.001)).toBe("pro"); // $60
    expect(tierFor(parseUnits("99000", 18), holder, 0.001)).toBe("pro"); // $99
    expect(tierFor(parseUnits("100000", 18), holder, 0.001)).toBe("team"); // $100
    // the same tokens drop a tier when the price halves
    expect(tierFor(parseUnits("100000", 18), holder, 0.0005)).toBe("free");
  });

  it("reads the price from the most liquid DexScreener pair", async () => {
    const t = holder.token!;
    const fake = (async () => new Response(JSON.stringify({ pairs: [
      { baseToken: { address: t.toLowerCase() }, priceUsd: "0.002", liquidity: { usd: 500 } },
      { baseToken: { address: t }, priceUsd: "0.0031", liquidity: { usd: 90_000 } },
      { baseToken: { address: "0x2222222222222222222222222222222222222222" }, priceUsd: "9", liquidity: { usd: 1e9 } },
    ] }))) as unknown as typeof fetch;
    expect(await marketPriceReader({ ...holder, priceUsd: null }, fake)()).toBe(0.0031);
    const none = (async () => new Response(JSON.stringify({ pairs: null }))) as unknown as typeof fetch;
    await expect(marketPriceReader({ ...holder, priceUsd: null }, none)()).rejects.toThrow(/No market price/);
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
    balances.set(account.address.toLowerCase(), parseUnits("75000", 18));
    const { verify } = await link(account);
    const r = await verify();
    expect(r.status).toBe(200);
    expect(r.body.tier).toBe("pro");
    expect(r.body.wallet).toBe(account.address);
    expect(r.body.balance).toBe("75000");
    expect(r.body.valueUsd).toBe(75);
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
    balances.set(account.address.toLowerCase(), parseUnits("60000", 18));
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
    balances.set(account.address.toLowerCase(), parseUnits("200000", 18));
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
