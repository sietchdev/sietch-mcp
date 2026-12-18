/**
 * Plans by holding, not by paying: a wallet that holds enough of the Sietch token unlocks Pro or Team.
 * The wallet proves itself by signing a one-time message (no transaction, no gas); the engine then
 * reads the token balance on chain. Token, chain and thresholds live in web/landing/holder.json,
 * and each can be overridden by an environment variable.
 */
import { readFileSync } from "node:fs";
import { createPublicClient, defineChain, getAddress, http, isAddress, parseUnits, verifyMessage, type Address, type Hex } from "viem";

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
  /** Whole tokens needed, as written in holder.json. */
  pro: string;
  team: string;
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
    pro: env.SIETCH_PRO_MIN ?? file.pro ?? "100000",
    team: env.SIETCH_TEAM_MIN ?? file.team ?? "1000000",
  };
}

export const holderReady = (c: HolderConfig) => Boolean(c.token && c.chainId && c.rpcUrl);

export function tierFor(balance: bigint, c: HolderConfig): Tier {
  if (balance >= parseUnits(c.team, c.decimals)) return "team";
  if (balance >= parseUnits(c.pro, c.decimals)) return "pro";
  return "free";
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
