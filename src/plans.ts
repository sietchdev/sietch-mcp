/**
 * Plans by holding: links a wallet to an account, checks its token balance on chain and turns it
 * into limits. Balances are re-read every few hours, so selling the tokens ends the plan.
 */
import { randomBytes } from "node:crypto";
import { getAddress, isAddress, formatUnits, type Address } from "viem";
import type { DesktopLimits } from "./engine/engine.js";
import {
  TIER_LIMITS, chainBalanceReader, holderReady, marketPriceReader, signInMessage, tierFor, usdValue, verifySignature,
  type BalanceReader, type HolderConfig, type PriceReader, type Tier,
} from "./holder.js";
import type { Plan, Store } from "./store.js";

const NONCE_TTL_MS = 10 * 60_000;
export const RECHECK_MS = 6 * 60 * 60_000;

export class PlanError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export class Plans {
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly store: Store,
    readonly holder: HolderConfig,
    private readonly readBalance: BalanceReader = chainBalanceReader(holder),
    private readonly readPrice: PriceReader = marketPriceReader(holder),
  ) {}

  /** The last price seen, for showing dollar values without a network call. */
  private lastPrice: number | null = null;

  /** Engine hook: the limits for one account. */
  limitsFor = (userId: string): Partial<DesktopLimits> => {
    const plan = this.store.getPlan(userId);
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
    const plan = this.store.getPlan(userId);
    const h = this.holder;
    return {
      tier: plan.tier,
      wallet: plan.wallet,
      balance: plan.balance == null ? null : formatUnits(BigInt(plan.balance), h.decimals),
      valueUsd: plan.balance == null || this.lastPrice == null ? null : Math.round(usdValue(BigInt(plan.balance), h, this.lastPrice) * 100) / 100,
      priceUsd: this.lastPrice,
      checkedAt: plan.checkedAt ? new Date(plan.checkedAt).toISOString() : null,
      idleMinutes: plan.idleMinutes,
      limits: TIER_LIMITS[plan.tier],
      tiers: TIER_LIMITS,
      token: { ready: holderReady(h), symbol: h.symbol, address: h.token, chainId: h.chainId, chainName: h.chainName, proUsd: h.proUsd, teamUsd: h.teamUsd },
    };
  }

  /** Step 1: a one-time message for the wallet to sign. */
  challenge(userId: string, address: string, host: string) {
    if (!holderReady(this.holder)) throw new PlanError("The Sietch token is not configured yet. Set it in holder.json.", 503);
    if (!isAddress(address)) throw new PlanError("That is not a wallet address.");
    const nonce = randomBytes(16).toString("hex");
    const message = signInMessage(host, address, nonce, new Date());
    this.store.addNonce(nonce, userId, getAddress(address), message, Date.now() + NONCE_TTL_MS);
    return { nonce, message };
  }

  /** Step 2: check the signature, read the balance, set the plan. */
  async verify(userId: string, nonce: string, signature: string) {
    const pending = this.store.takeNonce(nonce, userId);
    if (!pending) throw new PlanError("This sign-in request expired. Connect the wallet again.");
    if (!(await verifySignature(pending.address, pending.message, signature))) throw new PlanError("The signature does not match the wallet.", 401);
    await this.check(userId, pending.address as Address);
    return this.view(userId);
  }

  private async check(userId: string, wallet: Address) {
    let balance: bigint, price: number;
    try {
      balance = await this.readBalance(wallet);
    } catch (e) {
      throw new PlanError(`Could not read the token balance: ${(e as Error).message}`, 502);
    }
    try {
      price = await this.readPrice();
    } catch (e) {
      throw new PlanError(`Could not read the token price: ${(e as Error).message}`, 502);
    }
    this.lastPrice = price;
    const prev = this.store.getPlan(userId);
    const tier: Tier = tierFor(balance, this.holder, price);
    const next: Plan = { ...prev, wallet, tier, balance: balance.toString(), checkedAt: Date.now() };
    this.store.setPlan(next);
    return next;
  }

  disconnect(userId: string) {
    const prev = this.store.getPlan(userId);
    this.store.setPlan({ ...prev, wallet: null, tier: "free", balance: null, checkedAt: null });
    return this.view(userId);
  }

  setIdle(userId: string, minutes: number) {
    const plan = this.store.getPlan(userId);
    const l = TIER_LIMITS[plan.tier];
    if (plan.tier === "free") throw new PlanError("A custom idle pause comes with Pro and Team.", 403);
    if (!Number.isInteger(minutes) || minutes < l.idleMinMinutes || minutes > l.idleMaxMinutes)
      throw new PlanError(`Pick between ${l.idleMinMinutes} and ${l.idleMaxMinutes} minutes.`);
    this.store.setPlan({ ...plan, idleMinutes: minutes });
    return this.view(userId);
  }

  /** Re-reads every linked wallet whose last check is older than RECHECK_MS. */
  async recheck(now = Date.now()) {
    for (const p of this.store.walletPlans()) {
      if (p.checkedAt && now - p.checkedAt < RECHECK_MS) continue;
      try {
        await this.check(p.userId, p.wallet as Address);
      } catch {
        /* keep the last known plan; try again next round */
      }
    }
  }

  start(everyMs = 15 * 60_000) {
    this.stop();
    this.timer = setInterval(() => void this.recheck(), everyMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
