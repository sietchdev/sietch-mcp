import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashToken, type Store, type User } from "../store.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_pending (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,              -- access | refresh
  grant_id TEXT NOT NULL,          -- one consent; every token rotated from it shares the id
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER                  -- refresh tokens: set when rotated
);
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id);
CREATE TABLE IF NOT EXISTS web_sessions (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_codes (
  email TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);
`;

type Row = Record<string, unknown>;

export interface Grant {
  grantId: string;
  clientId: string;
  userId: string;
  scopes: string[];
  resource: string | null;
}

export interface CodeRecord extends Omit<Grant, "grantId"> {
  challenge: string;
  redirectUri: string;
  expiresAt: number;
}

export interface TokenRecord extends Grant {
  kind: "access" | "refresh";
  expiresAt: number;
  usedAt: number | null;
}

export function normaliseEmail(email: string): string | null {
  const e = email.trim().toLowerCase();
  return /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e) ? e : null;
}

/** Tables for OAuth, browser sessions and email sign-in. Secrets are stored as SHA-256 hashes only. */
export class AuthStore {
  private readonly db: DatabaseSync;

  constructor(private readonly store: Store) {
    this.db = store.db;
    this.db.exec(SCHEMA);
    const cols = this.db.prepare("PRAGMA table_info(users)").all() as Row[];
    if (!cols.some((c) => c.name === "email")) {
      this.db.exec("ALTER TABLE users ADD COLUMN email TEXT");
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email)");
    }
  }

  // ---------- users by email ----------

  userByEmail(email: string): User | undefined {
    const r = this.db.prepare("SELECT id FROM users WHERE email = ?").get(email) as Row | undefined;
    return r ? this.store.getUser(String(r.id)) : undefined;
  }

  emailOf(userId: string): string | null {
    const r = this.db.prepare("SELECT email FROM users WHERE id = ?").get(userId) as Row | undefined;
    return r?.email == null ? null : String(r.email);
  }

  setEmail(userId: string, email: string): void {
    this.db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, userId);
  }

  createUserWithEmail(email: string): User {
    const u = this.store.createUser(email.split("@")[0] ?? email);
    this.setEmail(u.id, email);
    return u;
  }

  // ---------- login codes ----------

  /** Issues a 6-digit code. At most 5 codes per email per hour. Returns null when rate limited. */
  issueLoginCode(email: string, ttlMs = 10 * 60_000): string | null {
    const now = Date.now();
    const r = this.db.prepare("SELECT * FROM login_codes WHERE email = ?").get(email) as Row | undefined;
    let sent = 0;
    let windowStart = now;
    if (r && now - Number(r.window_start) < 3_600_000) {
      sent = Number(r.sent_count);
      windowStart = Number(r.window_start);
    }
    if (sent >= 5) return null;
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.db
      .prepare(
        `INSERT INTO login_codes (email, hash, expires_at, attempts, sent_count, window_start) VALUES (?, ?, ?, 0, ?, ?)
         ON CONFLICT(email) DO UPDATE SET hash = excluded.hash, expires_at = excluded.expires_at, attempts = 0, sent_count = excluded.sent_count, window_start = excluded.window_start`,
      )
      .run(email, hashToken(`${email}:${code}`), now + ttlMs, sent + 1, windowStart);
    return code;
  }

  /** Checks a code. Five wrong tries burn it. */
  checkLoginCode(email: string, code: string): "ok" | "wrong" | "expired" {
    const r = this.db.prepare("SELECT * FROM login_codes WHERE email = ?").get(email) as Row | undefined;
    if (!r || Number(r.expires_at) <= Date.now() || Number(r.attempts) >= 5) return "expired";
    if (hashToken(`${email}:${code.replace(/\s/g, "")}`) !== String(r.hash)) {
      this.db.prepare("UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?").run(email);
      return Number(r.attempts) + 1 >= 5 ? "expired" : "wrong";
    }
    this.db.prepare("UPDATE login_codes SET expires_at = 0 WHERE email = ?").run(email);
    return "ok";
  }

  // ---------- browser sessions ----------

  createSession(userId: string, ttlMs: number): string {
    const token = randomBytes(32).toString("base64url");
    this.db.prepare("INSERT INTO web_sessions (hash, user_id, expires_at) VALUES (?, ?, ?)").run(hashToken(token), userId, Date.now() + ttlMs);
    return token;
  }

  sessionUser(token: string): User | undefined {
    const r = this.db.prepare("SELECT user_id, expires_at FROM web_sessions WHERE hash = ?").get(hashToken(token)) as Row | undefined;
    if (!r || Number(r.expires_at) <= Date.now()) return undefined;
    return this.store.getUser(String(r.user_id));
  }

  endSession(token: string): void {
    this.db.prepare("DELETE FROM web_sessions WHERE hash = ?").run(hashToken(token));
  }

  // ---------- clients ----------

  getClient(clientId: string): unknown | undefined {
    const r = this.db.prepare("SELECT data FROM oauth_clients WHERE client_id = ?").get(clientId) as Row | undefined;
    return r ? JSON.parse(String(r.data)) : undefined;
  }

  saveClient(clientId: string, data: unknown): void {
    this.db.prepare("INSERT OR REPLACE INTO oauth_clients (client_id, data, created_at) VALUES (?, ?, ?)").run(clientId, JSON.stringify(data), Date.now());
  }

  // ---------- pending authorization requests ----------

  savePending(clientId: string, data: unknown, ttlMs = 15 * 60_000): string {
    const id = randomBytes(18).toString("base64url");
    this.db.prepare("INSERT INTO oauth_pending (id, client_id, data, expires_at) VALUES (?, ?, ?, ?)").run(id, clientId, JSON.stringify(data), Date.now() + ttlMs);
    return id;
  }

  getPending(id: string): { clientId: string; data: unknown } | undefined {
    const r = this.db.prepare("SELECT * FROM oauth_pending WHERE id = ?").get(id) as Row | undefined;
    if (!r || Number(r.expires_at) <= Date.now()) return undefined;
    return { clientId: String(r.client_id), data: JSON.parse(String(r.data)) };
  }

  deletePending(id: string): void {
    this.db.prepare("DELETE FROM oauth_pending WHERE id = ?").run(id);
  }

  // ---------- authorization codes ----------

  issueCode(rec: CodeRecord): string {
    const code = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO oauth_codes (hash, client_id, user_id, challenge, redirect_uri, scopes, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(hashToken(code), rec.clientId, rec.userId, rec.challenge, rec.redirectUri, rec.scopes.join(" "), rec.resource, rec.expiresAt);
    return code;
  }

  peekCode(code: string): CodeRecord | undefined {
    const r = this.db.prepare("SELECT * FROM oauth_codes WHERE hash = ?").get(hashToken(code)) as Row | undefined;
    if (!r || Number(r.expires_at) <= Date.now()) return undefined;
    return {
      clientId: String(r.client_id),
      userId: String(r.user_id),
      challenge: String(r.challenge),
      redirectUri: String(r.redirect_uri),
      scopes: String(r.scopes).split(" ").filter(Boolean),
      resource: r.resource == null ? null : String(r.resource),
      expiresAt: Number(r.expires_at),
    };
  }

  /** Codes are single-use: taking one deletes it. */
  takeCode(code: string): CodeRecord | undefined {
    const rec = this.peekCode(code);
    this.db.prepare("DELETE FROM oauth_codes WHERE hash = ?").run(hashToken(code));
    return rec;
  }

  // ---------- tokens ----------

  issueToken(kind: "access" | "refresh", g: Grant, ttlMs: number): { token: string; expiresAt: number } {
    const token = `${kind === "access" ? "kda" : "kdr"}_${randomBytes(32).toString("base64url")}`;
    const expiresAt = Date.now() + ttlMs;
    this.db
      .prepare("INSERT INTO oauth_tokens (hash, kind, grant_id, client_id, user_id, scopes, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(hashToken(token), kind, g.grantId, g.clientId, g.userId, g.scopes.join(" "), g.resource, expiresAt);
    return { token, expiresAt };
  }

  newGrantId(): string {
    return randomUUID();
  }

  getToken(token: string): TokenRecord | undefined {
    const r = this.db.prepare("SELECT * FROM oauth_tokens WHERE hash = ?").get(hashToken(token)) as Row | undefined;
    if (!r) return undefined;
    return {
      kind: String(r.kind) as "access" | "refresh",
      grantId: String(r.grant_id),
      clientId: String(r.client_id),
      userId: String(r.user_id),
      scopes: String(r.scopes).split(" ").filter(Boolean),
      resource: r.resource == null ? null : String(r.resource),
      expiresAt: Number(r.expires_at),
      usedAt: r.used_at == null ? null : Number(r.used_at),
    };
  }

  markRefreshUsed(token: string): void {
    this.db.prepare("UPDATE oauth_tokens SET used_at = ? WHERE hash = ?").run(Date.now(), hashToken(token));
  }

  revokeGrant(grantId: string): void {
    this.db.prepare("DELETE FROM oauth_tokens WHERE grant_id = ?").run(grantId);
  }

  revokeToken(token: string): void {
    this.db.prepare("DELETE FROM oauth_tokens WHERE hash = ?").run(hashToken(token));
  }

  prune(now = Date.now()): void {
    this.db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").run(now);
    this.db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").run(now);
    this.db.prepare("DELETE FROM oauth_pending WHERE expires_at < ?").run(now);
    this.db.prepare("DELETE FROM web_sessions WHERE expires_at < ?").run(now);
  }
}
