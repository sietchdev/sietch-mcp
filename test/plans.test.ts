import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { getAddress, parseUnits, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Engine } from "../src/engine/engine.js";
import { createApp } from "../src/http/server.js";
import { Store } from "../src/store.js";
import { Plans } from "../src/plans.js";
import { tierForAmount, type PayConfig, type PaymentTx } from "../src/pay.js";
import { FakeRuntime } from "./fake-runtime.js";
import { AuthStore } from "../src/auth/store.js";
import { DeskOAuthProvider } from "../src/auth/provider.js";
import { MemoryMailer } from "../src/auth/mailer.js";

const PAY_TO = getAddress("0x7980d6ecc9886d862b11ec59995a47667c41c0d1");
const pay: PayConfig = {
  symbol: "SIETCH", token: null, payTo: PAY_TO, chainId: 1, chainName: "test", rpcUrl: "http://127.0.0.1:1", explorer: "",
  payToken: getAddress("0x1111111111111111111111111111111111111111"), paySymbol: "USDC", payDecimals: 6, proUsd: 50, teamUsd: 100, periodDays: 30,
};
const DAY = 86_400_000;
const usdc = (n: string) => parseUnits(n, 6);

// transactions by hash, instead of a chain
const txs = new Map<string, PaymentTx>();
let n = 0;
let clock = Date.UTC(2026, 11, 18);
const txHash = () => ("0x" + (++n).toString(16).padStart(64, "0")) as Hex;
const addTx = (from: Address, value: bigint, at = clock, to: Address = PAY_TO) => {
  const h = txHash();
  txs.set(h, { status: "success", at, transfers: [{ from, to, value }] });
  return h;
};

let base: string, token: string, close: () => Promise<void>, store: Store, engine: Engine, plans: Plans, userId: string;

beforeAll(async () => {
  store = new Store(":memory:");
  plans = new Plans(store, pay, async (h) => txs.get(h) ?? { status: "pending", at: 0, transfers: [] }, () => clock);
  engine = new Engine(store, new FakeRuntime(), { idlePauseMs: 20 * 60_000, dailyCallLimit: 1000, snapshotLimit: 1, auditRetentionDays: 7, takeoverMaxMs: 60_000, limitsFor: plans.limitsFor });
  const user = store.createUser("payer");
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
const claim = (txHash: string) => api("/plan/payment", { method: "POST", body: JSON.stringify({ txHash }) });

async function link(account = privateKeyToAccount(generatePrivateKey())) {
  const c = await api("/plan/wallet/challenge", { method: "POST", body: JSON.stringify({ address: account.address }) });
  expect(c.status).toBe(200);
  const signature = await account.signMessage({ message: c.body.message });
  return api("/plan/wallet/verify", { method: "POST", body: JSON.stringify({ nonce: c.body.nonce, signature }) });
}

describe("paid plans", () => {
  const me = privateKeyToAccount(generatePrivateKey());

  it("prices: $50 buys Pro, $100 buys Team, less buys nothing", () => {
    expect(tierForAmount(usdc("49.99"), pay)).toBe(null);
    expect(tierForAmount(usdc("50"), pay)).toBe("pro");
    expect(tierForAmount(usdc("99.99"), pay)).toBe("pro");
    expect(tierForAmount(usdc("100"), pay)).toBe("team");
  });

  it("starts free, and a payment needs a linked wallet", async () => {
    const r = await api("/plan");
    expect(r.body.tier).toBe("free");
    expect(r.body.pay).toMatchObject({ ready: true, payTo: PAY_TO, proUsd: 50, teamUsd: 100, periodDays: 30 });
    expect((await claim(addTx(me.address, usdc("50")))).status).toBe(409);
  });

  it("refuses a signature from another wallet, and a nonce used twice", async () => {
    const thief = privateKeyToAccount(generatePrivateKey());
    const c = await api("/plan/wallet/challenge", { method: "POST", body: JSON.stringify({ address: me.address }) });
    const forged = await thief.signMessage({ message: c.body.message });
    const send = () => api("/plan/wallet/verify", { method: "POST", body: JSON.stringify({ nonce: c.body.nonce, signature: forged }) });
    expect((await send()).status).toBe(401);
    expect((await send()).status).toBe(400);
    expect((await link(me)).body.wallet).toBe(me.address);
  });

  it("refuses payments that are not the linked wallet paying the Sietch wallet enough", async () => {
    const other = privateKeyToAccount(generatePrivateKey());
    expect((await claim(addTx(other.address, usdc("50")))).body.error).toMatch(/No USDC transfer/);
    expect((await claim(addTx(me.address, usdc("50"), clock, getAddress("0x2222222222222222222222222222222222222222")))).status).toBe(400);
    expect((await claim(addTx(me.address, usdc("20")))).body.error).toMatch(/Pro is 50/);
    expect((await claim("not-a-hash")).status).toBe(400);
    const reverted = txHash();
    txs.set(reverted, { status: "reverted", at: clock, transfers: [{ from: me.address, to: PAY_TO, value: usdc("50") }] });
    expect((await claim(reverted)).body.error).toMatch(/failed/);
    expect((await claim(txHash())).status).toBe(202); // not on chain yet
    expect((await api("/plan")).body.tier).toBe("free");
  });

  it("$50 from the linked wallet unlocks Pro for 30 days and lifts the limits", async () => {
    const h = addTx(me.address, usdc("50"));
    const r = await claim(h);
    expect(r.status).toBe(200);
    expect(r.body.tier).toBe("pro");
    expect(r.body.paidUntil).toBe(new Date(clock + 30 * DAY).toISOString());
    const d = engine.desktopOf(store.getUser(userId)!);
    expect(engine.limits(d)).toMatchObject({ snapshotLimit: 10, auditRetentionDays: 30, dailyCallLimit: 10_000 });
    // the same payment again changes nothing; on another account it is refused
    expect((await claim(h)).body.paidUntil).toBe(new Date(clock + 30 * DAY).toISOString());
    const other = store.createUser("other");
    await expect(plans.claim(other.id, h)).rejects.toThrow(/already unlocked/);
  });

  it("paying again extends, Pro picks its idle pause, and the plan ends on time", async () => {
    const start = clock;
    clock += 10 * DAY;
    const r = await claim(addTx(me.address, usdc("50")));
    expect(r.body.paidUntil).toBe(new Date(start + 60 * DAY).toISOString());
    expect((await api("/plan/idle", { method: "PUT", body: JSON.stringify({ minutes: 2 }) })).status).toBe(400);
    expect((await api("/plan/idle", { method: "PUT", body: JSON.stringify({ minutes: 90 }) })).status).toBe(200);
    expect((await engine.status(store.getUser(userId)!)).idlePauseAfterMinutes).toBe(90);
    clock = start + 61 * DAY; // past the end
    expect((await api("/plan")).body.tier).toBe("free");
    expect((await engine.status(store.getUser(userId)!)).idlePauseAfterMinutes).toBe(20);
    expect((await api("/plan/idle", { method: "PUT", body: JSON.stringify({ minutes: 90 }) })).status).toBe(403);
    // an old payment cannot restart a plan
    expect((await claim(addTx(me.address, usdc("50"), clock - 31 * DAY))).body.error).toMatch(/older than one plan period/);
  });

  it("$100 buys Team, and what was paid stays with the account when the wallet is unlinked", async () => {
    const r = await claim(addTx(me.address, usdc("100")));
    expect(r.body.tier).toBe("team");
    expect(engine.limits(engine.desktopOf(store.getUser(userId)!))).toMatchObject({ snapshotLimit: 50, dailyCallLimit: 100_000 });
    const off = await api("/plan/wallet", { method: "DELETE" });
    expect(off.body).toMatchObject({ tier: "team", wallet: null });
  });

  it("does not take payments before they are set up", async () => {
    const closed = new Plans(store, { ...pay, payToken: null }, async () => ({ status: "pending", at: 0, transfers: [] }));
    await expect(closed.claim(userId, txHash())).rejects.toThrow(/not open/);
  });
});
