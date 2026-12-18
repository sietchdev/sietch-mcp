/**
 * Paid plans: links a wallet to an account by signature, then turns a stablecoin payment from that
 * wallet into Pro or Team for a period. The chain is the receipt: nothing is trusted that the
 * receipt does not show.
 */
import { randomBytes } from "node:crypto";
import { formatUnits, getAddress, isAddress, type Address } from "viem";
import type { DesktopLimits } from "./engine/engine.js";
import {
  TIER_LIMITS, chainPaymentReader, isTxHash, payReady, signInMessage, tierForAmount, verifySignature,
  type PayConfig, type PaymentReader, type Tier,
} from "./pay.js";
import type { Plan, Store } from "./store.js";

const NONCE_TTL_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

export class PlanError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export class Plans {
  constructor(
    private readonly store: Store,
    readonly pay: PayConfig,
    private readonly readPayment: PaymentReader = chainPaymentReader(pay),
    private readonly now: () => number = Date.now,
  ) {}

  /** The plan in force now: a paid tier past its end date is free again. */
  current(userId: string): Plan {
    const p = this.store.getPlan(userId);
    if (p.tier !== "free" && (!p.paidUntil || p.paidUntil <= this.now())) return { ...p, tier: "free" };
    return p;
  }

  /** Engine hook: the limits for one account. */
  limitsFor = (userId: string): Partial<DesktopLimits> => {
    const plan = this.current(userId);
    const l = TIER_LIMITS[plan.tier];
    const idle = plan.idleMinutes == null ? undefined : Math.min(l.idleMaxMinutes, Math.max(l.idleMinMinutes, plan.idleMinutes));
    return {
      snapshotLimit: l.snapshots,
      auditRetentionDays: l.auditDays,
      dailyCallLimit: l.dailyCalls,
      ...(plan.tier !== "free" && idle ? { idlePauseMs: idle * 60_000 } : {}),
    };
  };

  /** What the console shows. */
  view(userId: string) {
    const plan = this.current(userId);
    const c = this.pay;
    return {
      tier: plan.tier,
      wallet: plan.wallet,
      paidUntil: plan.tier !== "free" && plan.paidUntil ? new Date(plan.paidUntil).toISOString() : null,
      idleMinutes: plan.idleMinutes,
      limits: TIER_LIMITS[plan.tier],
      tiers: TIER_LIMITS,
      payments: this.store.payments(userId).slice(0, 5).map((p) => ({ txHash: p.txHash, tier: p.tier, amount: formatUnits(BigInt(p.amount), c.payDecimals), paidAt: new Date(p.paidAt).toISOString(), until: new Date(p.until).toISOString() })),
      pay: {
        ready: payReady(c), payTo: c.payTo, chainId: c.chainId, chainName: c.chainName, rpcUrl: c.rpcUrl, explorer: c.explorer,
        token: c.payToken, symbol: c.paySymbol, decimals: c.payDecimals, proUsd: c.proUsd, teamUsd: c.teamUsd, periodDays: c.periodDays,
      },
    };
  }

  /** Step 1: a one-time message for the wallet to sign. */
  challenge(userId: string, address: string, host: string) {
    if (!isAddress(address)) throw new PlanError("That is not a wallet address.");
    const nonce = randomBytes(16).toString("hex");
    const message = signInMessage(host, address, nonce, new Date(this.now()));
    this.store.addNonce(nonce, userId, getAddress(address), message, this.now() + NONCE_TTL_MS, this.now());
    return { nonce, message };
  }

  /** Step 2: check the signature and link the wallet. Payments from it then count for this account. */
  async verify(userId: string, nonce: string, signature: string) {
    const pending = this.store.takeNonce(nonce, userId, this.now());
    if (!pending) throw new PlanError("This sign-in request expired. Connect the wallet again.");
    if (!(await verifySignature(pending.address, pending.message, signature))) throw new PlanError("The signature does not match the wallet.", 401);
    const prev = this.store.getPlan(userId);
    // a different wallet keeps what was paid: the plan belongs to the account
    this.store.setPlan({ ...prev, wallet: pending.address });
    return this.view(userId);
  }

  /** Step 3: a payment from the linked wallet, by transaction hash. */
  async claim(userId: string, txHash: string) {
    const c = this.pay;
    if (!payReady(c)) throw new PlanError("Payments are not open yet.", 503);
    const hash = txHash.trim().toLowerCase();
    if (!isTxHash(hash)) throw new PlanError("That is not a transaction hash.");
    const used = this.store.getPayment(hash);
    if (used) {
      if (used.userId === userId) return this.view(userId);
      throw new PlanError("That payment already unlocked a plan.", 409);
    }
    const plan = this.store.getPlan(userId);
    if (!plan.wallet) throw new PlanError("Connect the wallet you paid from first.", 409);
    let tx;
    try {
      tx = await this.readPayment(hash);
    } catch (e) {
      throw new PlanError(`Could not read the transaction: ${(e as Error).message}`, 502);
    }
    if (tx.status === "pending") throw new PlanError("The transaction is not confirmed yet. Try again in a moment.", 202);
    if (tx.status !== "success") throw new PlanError("That transaction failed on chain.");
    const wallet = getAddress(plan.wallet);
    const paid = tx.transfers
      .filter((t) => t.from === wallet && t.to === c.payTo)
      .reduce((sum, t) => sum + t.value, 0n);
    if (paid === 0n) throw new PlanError(`No ${c.paySymbol} transfer from ${wallet} to the Sietch wallet in that transaction.`);
    const tier = tierForAmount(paid, c);
    if (!tier) throw new PlanError(`That payment is ${formatUnits(paid, c.payDecimals)} ${c.paySymbol}; Pro is ${c.proUsd}.`);
    const period = c.periodDays * DAY_MS;
    if (tx.at + period <= this.now()) throw new PlanError("That payment is older than one plan period.");
    // paying again for the same plan extends it; an upgrade starts from the payment
    const live = this.current(userId);
    const from = live.tier === tier && live.paidUntil && live.paidUntil > tx.at ? live.paidUntil : tx.at;
    const until = from + period;
    const best = live.tier === "team" && tier === "pro" && live.paidUntil && live.paidUntil > until ? { tier: live.tier, until: live.paidUntil } : { tier, until };
    this.store.addPayment({ txHash: hash, userId, wallet, tier, amount: paid.toString(), paidAt: tx.at, until });
    this.store.setPlan({ ...plan, tier: best.tier, paidUntil: best.until });
    return this.view(userId);
  }

  /** Unlinks the wallet. What was paid stays with the account until it ends. */
  disconnect(userId: string) {
    const prev = this.store.getPlan(userId);
    this.store.setPlan({ ...prev, wallet: null });
    return this.view(userId);
  }

  setIdle(userId: string, minutes: number) {
    const plan = this.current(userId);
    const l = TIER_LIMITS[plan.tier];
    if (plan.tier === "free") throw new PlanError("A custom idle pause comes with Pro and Team.", 403);
    if (!Number.isInteger(minutes) || minutes < l.idleMinMinutes || minutes > l.idleMaxMinutes)
      throw new PlanError(`Pick between ${l.idleMinMinutes} and ${l.idleMaxMinutes} minutes.`);
    this.store.setPlan({ ...this.store.getPlan(userId), idleMinutes: minutes });
    return this.view(userId);
  }
}

export type { Address };
