/**
 * Plans by holding, not by paying: a wallet that holds enough of the Sietch token unlocks Pro or Team.
 * The wallet proves itself by signing a one-time message (no transaction, no gas); the engine then
 * reads the token balance on chain. Token, chain and thresholds live in web/landing/holder.json,
 * and each can be overridden by an environment variable.
 */
import { readFileSync } from "node:fs";
import { createPublicClient, defineChain, getAddress, http, isAddress, formatUnits, verifyMessage, type Address, type Hex } from "viem";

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

export interface HolderConfig {
  symbol: string;
  token: Address | null;
  chainId: number;
  chainName: string;
  rpcUrl: string;
  decimals: number;
  /** Dollar value of the tokens a wallet must hold for each plan. */
  proUsd: number;
  teamUsd: number;
  /** A fixed token price in USD. Empty: the live price from DexScreener. */
  priceUsd: number | null;
}

const HOLDER_FILE = new URL("../web/landing/holder.json", import.meta.url);

export function loadHolderConfig(env = process.env): HolderConfig {
  let file: Partial<HolderConfig> & { token?: string } = {};
  try {
    file = JSON.parse(readFileSync(HOLDER_FILE, "utf8"));
  } catch {
    /* no file: env only */
  }
  const token = env.SIETCH_TOKEN_ADDRESS ?? file.token ?? "";
  return {
    symbol: env.SIETCH_TOKEN_SYMBOL ?? file.symbol ?? "SIETCH",
    token: token && isAddress(token) ? getAddress(token) : null,
    chainId: Number(env.SIETCH_TOKEN_CHAIN_ID ?? file.chainId ?? 0),
    chainName: env.SIETCH_TOKEN_CHAIN_NAME ?? file.chainName ?? "",
    rpcUrl: env.SIETCH_TOKEN_RPC ?? file.rpcUrl ?? "",
    decimals: Number(env.SIETCH_TOKEN_DECIMALS ?? file.decimals ?? 18),
    proUsd: Number(env.SIETCH_PRO_USD ?? file.proUsd ?? 60),
    teamUsd: Number(env.SIETCH_TEAM_USD ?? file.teamUsd ?? 100),
    priceUsd: (() => { const p = Number(env.SIETCH_TOKEN_PRICE_USD ?? file.priceUsd ?? 0); return p > 0 ? p : null; })(),
  };
}

export const holderReady = (c: HolderConfig) => Boolean(c.token && c.chainId && c.rpcUrl);

/** What the balance is worth in dollars at this price. */
export const usdValue = (balance: bigint, c: HolderConfig, priceUsd: number) => Number(formatUnits(balance, c.decimals)) * priceUsd;

export function tierFor(balance: bigint, c: HolderConfig, priceUsd: number): Tier {
  const usd = usdValue(balance, c, priceUsd);
  // a cent of slack so "$60.00" worth of tokens is not refused over float rounding
  if (usd + 0.005 >= c.teamUsd) return "team";
  if (usd + 0.005 >= c.proUsd) return "pro";
  return "free";
}

export type PriceReader = () => Promise<number>;

/** The token's USD price: fixed in holder.json, or the most liquid DexScreener pair, cached for 5 minutes. */
export function marketPriceReader(c: HolderConfig, fetchImpl: typeof fetch = fetch): PriceReader {
  if (c.priceUsd) return async () => c.priceUsd!;
  let cached: { at: number; price: number } | undefined;
  return async () => {
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.price;
    if (!c.token) throw new Error("The Sietch token is not configured yet (holder.json).");
    const r = await fetchImpl(`https://api.dexscreener.com/latest/dex/tokens/${c.token}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`DexScreener answered ${r.status}`);
    const body = (await r.json()) as { pairs?: { baseToken?: { address?: string }; priceUsd?: string; liquidity?: { usd?: number } }[] | null };
    const pairs = (body.pairs ?? []).filter((p) => p.baseToken?.address?.toLowerCase() === c.token!.toLowerCase() && Number(p.priceUsd) > 0);
    if (!pairs.length) throw new Error("No market price for the token yet.");
    pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const price = Number(pairs[0]!.priceUsd);
    cached = { at: Date.now(), price };
    return price;
  };
}

/** What the person signs. Binds the wallet to this engine and this moment; the nonce is single use. */
export function signInMessage(host: string, address: string, nonce: string, issuedAt: Date): string {
  return [
    `${host} wants you to sign in to Sietch with your wallet:`,
    getAddress(address),
    "",
    "Unlock your Sietch plan by proving you hold the token. This is a signature, not a transaction: it costs nothing and moves nothing.",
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

const ERC20_BALANCE = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
] as const;

export type BalanceReader = (wallet: Address) => Promise<bigint>;

export function chainBalanceReader(c: HolderConfig): BalanceReader {
  if (!holderReady(c)) return async () => { throw new Error("The Sietch token is not configured yet (holder.json)."); };
  const chain = defineChain({
    id: c.chainId,
    name: c.chainName || `chain ${c.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
  });
  const client = createPublicClient({ chain, transport: http(c.rpcUrl, { timeout: 15_000 }) });
  return (wallet) => client.readContract({ address: c.token!, abi: ERC20_BALANCE, functionName: "balanceOf", args: [wallet] });
}
