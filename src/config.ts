import { resolve } from "node:path";

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number, got "${raw}"`);
  return Math.floor(n);
}

function flag(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

export type RuntimeKind = "local" | "docker";

export interface Config {
  port: number;
  publicUrl: string;
  dataDir: string;
  runtime: RuntimeKind;
  localAllowShell: boolean;
  localChromePath: string | undefined;
  localHeaded: boolean;
  dockerImage: string;
  idlePauseMs: number;
  dailyCallLimit: number;
  snapshotLimit: number;
  auditRetentionDays: number;
  takeoverMaxMs: number;
  allowSignup: boolean;
  mailWebhookUrl: string | undefined;
  mailWebhookSecret: string | undefined;
  trustProxy: number;
  /** Interface to listen on. */
  host: string;
  /** One person on their own machine: no email sign-in, a key file opens the console. */
  personal: boolean;
}

export function loadConfig(): Config {
  const runtime = (process.env.RUNTIME ?? "local") as RuntimeKind;
  if (runtime !== "local" && runtime !== "docker") throw new Error(`RUNTIME must be local or docker, got "${runtime}"`);
  const port = int("PORT", 8787);
  return {
    port,
    publicUrl: (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ""),
    dataDir: resolve(process.env.DATA_DIR ?? ".data"),
    runtime,
    localAllowShell: flag("LOCAL_ALLOW_SHELL", false),
    localChromePath: process.env.LOCAL_CHROME_PATH || undefined,
    localHeaded: flag("LOCAL_HEADED", false),
    dockerImage: process.env.DOCKER_IMAGE ?? "sietch-desktop:latest",
    idlePauseMs: int("IDLE_PAUSE_MINUTES", 20) * 60_000,
    dailyCallLimit: int("DAILY_CALL_LIMIT", 1000),
    snapshotLimit: int("SNAPSHOT_LIMIT", 1),
    auditRetentionDays: int("AUDIT_RETENTION_DAYS", 7),
    takeoverMaxMs: int("TAKEOVER_MAX_MINUTES", 15) * 60_000,
    allowSignup: flag("ALLOW_SIGNUP", true),
    mailWebhookUrl: process.env.MAIL_WEBHOOK_URL || undefined,
    mailWebhookSecret: process.env.MAIL_WEBHOOK_SECRET || undefined,
    trustProxy: int("TRUST_PROXY", 0),
    host: process.env.HOST || (runtime === "local" ? "127.0.0.1" : "0.0.0.0"),
    personal: flag("PERSONAL", false),
  };
}
