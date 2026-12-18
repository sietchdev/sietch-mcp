import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Actor = "agent" | "human" | "system";
export type DesktopStatus = "new" | "running" | "paused" | "error";
export type HelpKind = "2fa" | "captcha" | "sso" | "push" | "passkey" | "other";
export type HelpStatus = "pending" | "resolved" | "declined" | "expired";

export interface User { id: string; name: string; createdAt: number }
export interface Desktop {
  id: string;
  userId: string;
  status: DesktopStatus;
  createdAt: number;
  lastActiveAt: number;
  error: string | null;
}
export interface Plan {
  userId: string;
  wallet: string | null;
  tier: "free" | "pro" | "team";
  /** When the paid plan ends; null on free. */
  paidUntil: number | null;
  idleMinutes: number | null;
}
export interface Payment {
  txHash: string;
  userId: string;
  wallet: string;
  tier: "pro" | "team";
  amount: string;
  paidAt: number;
  until: number;
}
export interface AuditRow {
  id: number;
  desktopId: string;
  ts: number;
  actor: Actor;
  action: string;
  args: unknown;
  ok: boolean;
  detail: string | null;
}
export interface Snapshot { id: string; desktopId: string; name: string; createdAt: number }
export interface HelpRequest {
  id: string;
  desktopId: string;
  kind: HelpKind;
  message: string;
  status: HelpStatus;
  createdAt: number;
  expiresAt: number;
  resolvedAt: number | null;
  note: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS desktops (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  desktop_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  args TEXT NOT NULL,
  ok INTEGER NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS audit_desktop_ts ON audit(desktop_id, ts);
CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  desktop_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  wallet TEXT,
  tier TEXT NOT NULL DEFAULT 'free',
  paid_until INTEGER,
  idle_minutes INTEGER
);
CREATE TABLE IF NOT EXISTS wallet_nonces (
  nonce TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  address TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  tx_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wallet TEXT NOT NULL,
  tier TEXT NOT NULL,
  amount TEXT NOT NULL,
  paid_at INTEGER NOT NULL,
  until INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS help_requests (
  id TEXT PRIMARY KEY,
  desktop_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved_at INTEGER,
  note TEXT
);
`;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

type Row = Record<string, unknown>;

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    // 0.2.0 kept held-token plans; paid plans add an end date
    const cols = (this.db.prepare("PRAGMA table_info(plans)").all() as Row[]).map((c) => c.name);
    if (!cols.includes("paid_until")) this.db.exec("ALTER TABLE plans ADD COLUMN paid_until INTEGER; UPDATE plans SET tier = 'free';");
  }

  close(): void {
    this.db.close();
  }

  // ---- users & tokens ----

  createUser(name: string): User {
    const user: User = { id: randomUUID(), name, createdAt: Date.now() };
    this.db.prepare("INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)").run(user.id, user.name, user.createdAt);
    return user;
  }

  getUser(id: string): User | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
    return r ? { id: String(r.id), name: String(r.name), createdAt: Number(r.created_at) } : undefined;
  }

  /** Issues a new API token. Only its hash is stored; the token is returned once. */
  issueToken(userId: string, label: string): string {
    const token = `kd_${randomBytes(32).toString("base64url")}`;
    this.db
      .prepare("INSERT INTO tokens (hash, user_id, label, created_at) VALUES (?, ?, ?, ?)")
      .run(hashToken(token), userId, label, Date.now());
    return token;
  }

  userForToken(token: string): User | undefined {
    const hash = hashToken(token);
    const r = this.db.prepare("SELECT user_id FROM tokens WHERE hash = ?").get(hash) as Row | undefined;
    if (!r) return undefined;
    this.db.prepare("UPDATE tokens SET last_used_at = ? WHERE hash = ?").run(Date.now(), hash);
    return this.getUser(String(r.user_id));
  }

  /** A user's API tokens, newest first. `id` is a short prefix of the hash: enough to revoke, useless to authenticate. */
  listTokens(userId: string): { id: string; label: string; createdAt: number; lastUsedAt: number | null }[] {
    const rows = this.db
      .prepare("SELECT hash, label, created_at, last_used_at FROM tokens WHERE user_id = ? ORDER BY created_at DESC")
      .all(userId) as Row[];
    return rows.map((r) => ({
      id: String(r.hash).slice(0, 16),
      label: String(r.label),
      createdAt: Number(r.created_at),
      lastUsedAt: r.last_used_at == null ? null : Number(r.last_used_at),
    }));
  }

  revokeTokenById(userId: string, id: string): boolean {
    if (!/^[0-9a-f]{16}$/.test(id)) return false;
    return Number(this.db.prepare("DELETE FROM tokens WHERE user_id = ? AND substr(hash, 1, 16) = ?").run(userId, id).changes) > 0;
  }

  revokeToken(token: string): boolean {
    return Number(this.db.prepare("DELETE FROM tokens WHERE hash = ?").run(hashToken(token)).changes) > 0;
  }

  // ---- desktops ----

  private toDesktop(r: Row): Desktop {
    return {
      id: String(r.id),
      userId: String(r.user_id),
      status: String(r.status) as DesktopStatus,
      createdAt: Number(r.created_at),
      lastActiveAt: Number(r.last_active_at),
      error: r.error == null ? null : String(r.error),
    };
  }

  desktopForUser(userId: string): Desktop | undefined {
    const r = this.db.prepare("SELECT * FROM desktops WHERE user_id = ?").get(userId) as Row | undefined;
    return r ? this.toDesktop(r) : undefined;
  }

  getDesktop(id: string): Desktop | undefined {
    const r = this.db.prepare("SELECT * FROM desktops WHERE id = ?").get(id) as Row | undefined;
    return r ? this.toDesktop(r) : undefined;
  }

  createDesktop(userId: string): Desktop {
    const now = Date.now();
    // short, path- and container-name-safe id
    const id = `d${randomBytes(8).toString("hex")}`;
    this.db
      .prepare("INSERT INTO desktops (id, user_id, status, created_at, last_active_at) VALUES (?, ?, 'new', ?, ?)")
      .run(id, userId, now, now);
    return this.getDesktop(id)!;
  }

  setDesktopStatus(id: string, status: DesktopStatus, error: string | null = null): void {
    this.db.prepare("UPDATE desktops SET status = ?, error = ? WHERE id = ?").run(status, error, id);
  }

  touchDesktop(id: string, at = Date.now()): void {
    this.db.prepare("UPDATE desktops SET last_active_at = ? WHERE id = ?").run(at, id);
  }

  idleDesktops(before: number): Desktop[] {
    return (this.db
      .prepare("SELECT * FROM desktops WHERE status = 'running' AND last_active_at < ?")
      .all(before) as Row[]).map((r) => this.toDesktop(r));
  }

  runningDesktops(): Desktop[] {
    return (this.db.prepare("SELECT * FROM desktops WHERE status = 'running'").all() as Row[]).map((r) =>
      this.toDesktop(r),
    );
  }

  // ---- audit ----

  addAudit(e: Omit<AuditRow, "id">): AuditRow {
    const res = this.db
      .prepare("INSERT INTO audit (desktop_id, ts, actor, action, args, ok, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(e.desktopId, e.ts, e.actor, e.action, JSON.stringify(e.args ?? {}), e.ok ? 1 : 0, e.detail);
    return { ...e, id: Number(res.lastInsertRowid) };
  }

  listAudit(desktopId: string, limit = 100, beforeId?: number): AuditRow[] {
    const rows = (beforeId
      ? this.db
          .prepare("SELECT * FROM audit WHERE desktop_id = ? AND id < ? ORDER BY id DESC LIMIT ?")
          .all(desktopId, beforeId, limit)
      : this.db.prepare("SELECT * FROM audit WHERE desktop_id = ? ORDER BY id DESC LIMIT ?").all(desktopId, limit)) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      desktopId: String(r.desktop_id),
      ts: Number(r.ts),
      actor: String(r.actor) as Actor,
      action: String(r.action),
      args: JSON.parse(String(r.args)),
      ok: Number(r.ok) === 1,
      detail: r.detail == null ? null : String(r.detail),
    }));
  }

  /** Agent calls counted against the daily quota (UTC day). */
  agentCallsSince(desktopId: string, since: number): number {
    const r = this.db
      .prepare("SELECT COUNT(*) AS n FROM audit WHERE desktop_id = ? AND actor = 'agent' AND ts >= ? AND action != 'desktop_status'")
      .get(desktopId, since) as Row;
    return Number(r.n);
  }

  // ---- plans (paid tiers) ----

  getPlan(userId: string): Plan {
    const r = this.db.prepare("SELECT * FROM plans WHERE user_id = ?").get(userId) as Row | undefined;
    if (!r) return { userId, wallet: null, tier: "free", paidUntil: null, idleMinutes: null };
    return {
      userId,
      wallet: (r.wallet as string | null) ?? null,
      tier: r.tier as Plan["tier"],
      paidUntil: (r.paid_until as number | null) ?? null,
      idleMinutes: (r.idle_minutes as number | null) ?? null,
    };
  }

  setPlan(p: Plan): void {
    this.db
      .prepare(
        "INSERT INTO plans (user_id, wallet, tier, paid_until, idle_minutes) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(user_id) DO UPDATE SET wallet = excluded.wallet, tier = excluded.tier, paid_until = excluded.paid_until, idle_minutes = excluded.idle_minutes",
      )
      .run(p.userId, p.wallet, p.tier, p.paidUntil, p.idleMinutes);
  }

  getPayment(txHash: string): Payment | undefined {
    const r = this.db.prepare("SELECT * FROM payments WHERE tx_hash = ?").get(txHash.toLowerCase()) as Row | undefined;
    if (!r) return undefined;
    return { txHash: r.tx_hash as string, userId: r.user_id as string, wallet: r.wallet as string, tier: r.tier as Payment["tier"], amount: r.amount as string, paidAt: r.paid_at as number, until: r.until as number };
  }

  addPayment(p: Payment): void {
    this.db.prepare("INSERT INTO payments (tx_hash, user_id, wallet, tier, amount, paid_at, until) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(p.txHash.toLowerCase(), p.userId, p.wallet, p.tier, p.amount, p.paidAt, p.until);
  }

  payments(userId: string): Payment[] {
    return (this.db.prepare("SELECT tx_hash FROM payments WHERE user_id = ? ORDER BY paid_at DESC").all(userId) as Row[]).map((r) => this.getPayment(r.tx_hash as string)!);
  }

  addNonce(nonce: string, userId: string, address: string, message: string, expiresAt: number, now = Date.now()): void {
    this.db.prepare("DELETE FROM wallet_nonces WHERE expires_at < ?").run(now);
    this.db.prepare("INSERT INTO wallet_nonces (nonce, user_id, address, message, expires_at) VALUES (?, ?, ?, ?, ?)").run(nonce, userId, address, message, expiresAt);
  }

  /** Returns the nonce once and deletes it: a signature can be used a single time. */
  takeNonce(nonce: string, userId: string, now = Date.now()): { address: string; message: string } | undefined {
    const r = this.db.prepare("SELECT * FROM wallet_nonces WHERE nonce = ? AND user_id = ?").get(nonce, userId) as Row | undefined;
    this.db.prepare("DELETE FROM wallet_nonces WHERE nonce = ?").run(nonce);
    if (!r || (r.expires_at as number) < now) return undefined;
    return { address: r.address as string, message: r.message as string };
  }

  allDesktops(): Desktop[] {
    return (this.db.prepare("SELECT * FROM desktops").all() as Row[]).map((r) => this.toDesktop(r));
  }

  pruneAuditFor(desktopId: string, before: number): number {
    return Number(this.db.prepare("DELETE FROM audit WHERE desktop_id = ? AND ts < ?").run(desktopId, before).changes);
  }

  pruneAudit(before: number): number {
    return Number(this.db.prepare("DELETE FROM audit WHERE ts < ?").run(before).changes);
  }

  // ---- snapshots ----

  addSnapshot(desktopId: string, name: string): Snapshot {
    const s: Snapshot = { id: `s${randomBytes(6).toString("hex")}`, desktopId, name, createdAt: Date.now() };
    this.db.prepare("INSERT INTO snapshots (id, desktop_id, name, created_at) VALUES (?, ?, ?, ?)").run(s.id, desktopId, name, s.createdAt);
    return s;
  }

  listSnapshots(desktopId: string): Snapshot[] {
    return (this.db.prepare("SELECT * FROM snapshots WHERE desktop_id = ? ORDER BY created_at DESC").all(desktopId) as Row[]).map(
      (r) => ({ id: String(r.id), desktopId: String(r.desktop_id), name: String(r.name), createdAt: Number(r.created_at) }),
    );
  }

  deleteSnapshot(id: string): void {
    this.db.prepare("DELETE FROM snapshots WHERE id = ?").run(id);
  }

  // ---- help requests ----

  private toHelp(r: Row): HelpRequest {
    return {
      id: String(r.id),
      desktopId: String(r.desktop_id),
      kind: String(r.kind) as HelpKind,
      message: String(r.message),
      status: String(r.status) as HelpStatus,
      createdAt: Number(r.created_at),
      expiresAt: Number(r.expires_at),
      resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
      note: r.note == null ? null : String(r.note),
    };
  }

  addHelp(desktopId: string, kind: HelpKind, message: string, ttlMs: number): HelpRequest {
    const now = Date.now();
    const id = `h${randomBytes(6).toString("hex")}`;
    this.db
      .prepare("INSERT INTO help_requests (id, desktop_id, kind, message, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
      .run(id, desktopId, kind, message, now, now + ttlMs);
    return this.getHelp(id)!;
  }

  getHelp(id: string): HelpRequest | undefined {
    const r = this.db.prepare("SELECT * FROM help_requests WHERE id = ?").get(id) as Row | undefined;
    if (!r) return undefined;
    const h = this.toHelp(r);
    if (h.status === "pending" && h.expiresAt <= Date.now()) {
      this.setHelpStatus(h.id, "expired", null);
      return { ...h, status: "expired" };
    }
    return h;
  }

  listHelp(desktopId: string, status?: HelpStatus): HelpRequest[] {
    const rows = (status
      ? this.db.prepare("SELECT * FROM help_requests WHERE desktop_id = ? AND status = ? ORDER BY created_at DESC").all(desktopId, status)
      : this.db.prepare("SELECT * FROM help_requests WHERE desktop_id = ? ORDER BY created_at DESC LIMIT 50").all(desktopId)) as Row[];
    return rows.map((r) => this.getHelp(String(r.id))!).filter((h) => !status || h.status === status);
  }

  setHelpStatus(id: string, status: HelpStatus, note: string | null): void {
    this.db
      .prepare("UPDATE help_requests SET status = ?, note = ?, resolved_at = ? WHERE id = ?")
      .run(status, note, status === "pending" ? null : Date.now(), id);
  }
}
