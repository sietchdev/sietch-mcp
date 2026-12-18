/**
 * Paid plans: Pro and Team are bought with a stablecoin transfer to the Sietch wallet, on chain.
 * The wallet first proves itself by signing a one-time message (no gas); the engine then reads the
 * transfer's receipt from the chain and checks who paid, who was paid, and how much. Each transaction
 * unlocks one period, once. Chain, token, prices and wallet live in web/landing/plans.json, and each
 * can be overridden by an environment variable.
 */
import { readFileSync } from "node:fs";
import {
  createPublicClient, decodeEventLog, defineChain, getAddress, http, isAddress, isHash, parseUnits, verifyMessage,
  type Address, type Hex,
} from "viem";

export type Tier = "free" | "pro" | "team";

export interface Limits {
  snapshots: number;
  auditDays: number;
  dailyCalls: number;
  /** Idle pause the person may choose, in minutes; free plans get the default only. */
  idleMinMinutes: number;
  idleMaxMinutes: number;
}

export const TIER_LIMITS: Record<Tier, Limits> = {
  free: { snapshots: 1, auditDays: 7, dailyCalls: 1_000, idleMinMinutes: 20, idleMaxMinutes: 20 },
  pro: { snapshots: 10, auditDays: 30, dailyCalls: 10_000, idleMinMinutes: 5, idleMaxMinutes: 240 },
  team: { snapshots: 50, auditDays: 90, dailyCalls: 100_000, idleMinMinutes: 5, idleMaxMinutes: 1_440 },
};

export interface PayConfig {
  /** The Sietch token, shown on the site. Not used for payment. */
  symbol: string;
  token: Address | null;
  /** Where payments go. */
  payTo: Address | null;
  chainId: number;
  chainName: string;
  rpcUrl: string;
  explorer: string;
  /** The stablecoin people pay in (an ERC-20 such as USDC). */
  payToken: Address | null;
  paySymbol: string;
  payDecimals: number;
  proUsd: number;
  teamUsd: number;
  periodDays: number;
}

const PLANS_FILE = new URL("../web/landing/plans.json", import.meta.url);

const addr = (v: unknown) => (typeof v === "string" && isAddress(v) ? getAddress(v) : null);

export function loadPayConfig(env = process.env): PayConfig {
  let f: Record<string, unknown> = {};
  try {
    f = JSON.parse(readFileSync(PLANS_FILE, "utf8"));
  } catch {
    /* no file: env only */
  }
  const pick = (k: string, e: string | undefined) => e ?? f[k];
  return {
    symbol: String(pick("symbol", env.SIETCH_TOKEN_SYMBOL) ?? "SIETCH"),
    token: addr(pick("token", env.SIETCH_TOKEN_ADDRESS)),
    payTo: addr(pick("payTo", env.SIETCH_PAY_TO)),
    chainId: Number(pick("chainId", env.SIETCH_PAY_CHAIN_ID) ?? 0),
    chainName: String(pick("chainName", env.SIETCH_PAY_CHAIN_NAME) ?? ""),
    rpcUrl: String(pick("rpcUrl", env.SIETCH_PAY_RPC) ?? ""),
    explorer: String(pick("explorer", env.SIETCH_PAY_EXPLORER) ?? ""),
    payToken: addr(pick("payToken", env.SIETCH_PAY_TOKEN)),
    paySymbol: String(pick("paySymbol", env.SIETCH_PAY_SYMBOL) ?? "USDC"),
    payDecimals: Number(pick("payDecimals", env.SIETCH_PAY_DECIMALS) ?? 6),
    proUsd: Number(pick("proUsd", env.SIETCH_PRO_USD) ?? 50),
    teamUsd: Number(pick("teamUsd", env.SIETCH_TEAM_USD) ?? 100),
    periodDays: Number(pick("periodDays", env.SIETCH_PLAN_DAYS) ?? 30),
  };
}

export const payReady = (c: PayConfig) => Boolean(c.payTo && c.payToken && c.chainId && c.rpcUrl);

/** The plan a payment of this many base units buys, or null when it is less than Pro. */
export function tierForAmount(value: bigint, c: PayConfig): Exclude<Tier, "free"> | null {
  if (value >= parseUnits(String(c.teamUsd), c.payDecimals)) return "team";
  if (value >= parseUnits(String(c.proUsd), c.payDecimals)) return "pro";
  return null;
}

/** What the person signs. Binds the wallet to this engine and this moment; the nonce is single use. */
export function signInMessage(host: string, address: string, nonce: string, issuedAt: Date): string {
  return [
    `${host} wants you to sign in to Sietch with your wallet:`,
    getAddress(address),
    "",
    "Link this wallet to your Sietch console, so payments from it unlock your plan. This is a signature, not a transaction: it costs nothing and moves nothing.",
    "",
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt.toISOString()}`,
  ].join("\n");
}

export async function verifySignature(address: string, message: string, signature: string): Promise<boolean> {
  if (!isAddress(address) || !/^0x[0-9a-fA-F]+$/.test(signature)) return false;
  try {
    return await verifyMessage({ address: getAddress(address), message, signature: signature as Hex });
  } catch {
    return false;
  }
}

/** A payment transaction as the chain reports it: the pay-token transfers inside it, and when it landed. */
export interface PaymentTx {
  /** "pending" when the chain does not know the receipt yet. */
  status: "success" | "reverted" | "pending";
  at: number;
  transfers: { from: Address; to: Address; value: bigint }[];
}
export type PaymentReader = (hash: Hex) => Promise<PaymentTx>;

const TRANSFER_EVENT = [
  {
    type: "event", name: "Transfer",
    inputs: [{ name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "value", type: "uint256", indexed: false }],
  },
] as const;

export function chainPaymentReader(c: PayConfig): PaymentReader {
  if (!payReady(c)) return async () => { throw new Error("Payments are not set up yet (plans.json)."); };
  const chain = defineChain({
    id: c.chainId,
    name: c.chainName || `chain ${c.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
  });
  const client = createPublicClient({ chain, transport: http(c.rpcUrl, { timeout: 15_000 }) });
  return async (hash) => {
    let receipt;
    try {
      receipt = await client.getTransactionReceipt({ hash });
    } catch {
      // no receipt: either still in the mempool, or not a transaction on this chain at all
      const sent = await client.getTransaction({ hash }).catch(() => null);
      if (sent) return { status: "pending", at: 0, transfers: [] };
      throw new Error(`no such transaction on ${c.chainName || "chain " + c.chainId}`);
    }
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    const transfers: PaymentTx["transfers"] = [];
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== c.payToken!.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: TRANSFER_EVENT, data: log.data, topics: log.topics });
        transfers.push({ from: getAddress(ev.args.from), to: getAddress(ev.args.to), value: ev.args.value });
      } catch {
        /* not a Transfer */
      }
    }
    return { status: receipt.status, at: Number(block.timestamp) * 1000, transfers };
  };
}

export const isTxHash = (v: string): v is Hex => isHash(v);
