import { EventEmitter } from "node:events";
import { RuntimeError, type DesktopRuntime } from "../runtime/types.js";
import type { Actor, AuditRow, Desktop, HelpKind, HelpRequest, Snapshot, Store, User } from "../store.js";

export interface EngineOptions {
  idlePauseMs: number;
  dailyCallLimit: number;
  snapshotLimit: number;
  auditRetentionDays: number;
  takeoverMaxMs: number;
  helpTtlMs?: number;
  /** Per-account limits (held-token plans). Falls back to the numbers above. */
  limitsFor?: (userId: string) => Partial<DesktopLimits>;
}

export interface DesktopLimits {
  idlePauseMs: number;
  dailyCallLimit: number;
  snapshotLimit: number;
  auditRetentionDays: number;
}

/** What a tool call needs from the gate. */
export interface CallSpec {
  /** Changes the machine (click, type, shell, write, restore...). Blocked while a human holds control. */
  mutates: boolean;
  /** Needs the machine to be running; the gate starts or resumes it. */
  needsMachine: boolean;
  /** Counts against the daily agent quota. */
  metered: boolean;
}

export interface Takeover {
  by: string; // user id of the human holding control
  since: number;
  expiresAt: number;
}

export type EngineEvent =
  | { type: "audit"; desktopId: string; row: AuditRow }
  | { type: "status"; desktopId: string; status: Desktop["status"] }
  | { type: "takeover"; desktopId: string; takeover: Takeover | null }
  | { type: "help"; desktopId: string; request: HelpRequest };

/** Error a tool reports back to the agent as-is. */
export class GateError extends Error {
  constructor(message: string, readonly code: "takeover" | "quota" | "not_found" | "limit" | "invalid") {
    super(message);
    this.name = "GateError";
  }
}

const SECRET_KEYS = /^(password|passcode|code|otp|secret|token|apikey|api_key)$/i;

/** Removes values that must never reach the audit log and shortens long strings. */
export function redact(args: Record<string, unknown>, extraSecret: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (extraSecret.includes(k) || SECRET_KEYS.test(k)) out[k] = "[redacted]";
    else if (typeof v === "string" && v.length > 500) out[k] = `${v.slice(0, 500)}… (${v.length} chars)`;
    else out[k] = v;
  }
  return out;
}

function startOfUtcDay(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * The engine sits between callers (MCP tools, REST, the viewer) and a runtime.
 * Every action goes through `call`, which is the only place that:
 *  - creates the desktop on first use and resumes it after a pause,
 *  - refuses agent changes while a human holds control,
 *  - enforces the daily quota,
 *  - writes exactly one audit row per action,
 *  - records activity for the idle pause.
 * Actions on one desktop run one at a time, so a pause, a snapshot or a
 * restore never races a click.
 */
export class Engine {
  readonly events = new EventEmitter();
  private readonly takeovers = new Map<string, Takeover>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private reaper: NodeJS.Timeout | undefined;

  constructor(
    readonly store: Store,
    readonly runtime: DesktopRuntime,
    readonly opts: EngineOptions,
  ) {
    this.events.setMaxListeners(0);
  }

  private emit(e: EngineEvent) {
    this.events.emit("event", e);
  }

  // ---------- desktops ----------

  /** The limits that apply to one desktop: its owner's plan over the engine defaults. */
  limits(d: Desktop): DesktopLimits {
    const base: DesktopLimits = {
      idlePauseMs: this.opts.idlePauseMs,
      dailyCallLimit: this.opts.dailyCallLimit,
      snapshotLimit: this.opts.snapshotLimit,
      auditRetentionDays: this.opts.auditRetentionDays,
    };
    return { ...base, ...(this.opts.limitsFor?.(d.userId) ?? {}) };
  }

  desktopOf(user: User): Desktop {
    return this.store.desktopForUser(user.id) ?? this.store.createDesktop(user.id);
  }

  /** Serialises work per desktop. */
  private serial<T>(desktopId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(desktopId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    this.queues.set(desktopId, tail);
    tail.then(() => {
      if (this.queues.get(desktopId) === tail) this.queues.delete(desktopId);
    });
    return next;
  }

  private async ensureRunning(d: Desktop): Promise<void> {
    if (d.status === "running" && (await this.runtime.isRunning(d.id))) return;
    try {
      await this.runtime.start(d.id);
    } catch (e) {
      this.store.setDesktopStatus(d.id, "error", String((e as Error).message));
      this.emit({ type: "status", desktopId: d.id, status: "error" });
      throw e;
    }
    const resumed = d.status === "paused";
    this.store.setDesktopStatus(d.id, "running");
    this.emit({ type: "status", desktopId: d.id, status: "running" });
    this.audit(d.id, "system", resumed ? "desktop.resume" : "desktop.start", {}, true, null);
  }

  private audit(desktopId: string, actor: Actor, action: string, args: Record<string, unknown>, ok: boolean, detail: string | null) {
    const row = this.store.addAudit({ desktopId, ts: Date.now(), actor, action, args, ok, detail });
    this.emit({ type: "audit", desktopId, row });
    return row;
  }

  // ---------- takeover ----------

  takeoverOf(desktopId: string): Takeover | null {
    const t = this.takeovers.get(desktopId);
    if (!t) return null;
    if (t.expiresAt <= Date.now()) {
      this.takeovers.delete(desktopId);
      this.audit(desktopId, "system", "human.release", { reason: "expired" }, true, null);
      this.emit({ type: "takeover", desktopId, takeover: null });
      return null;
    }
    return t;
  }

  takeover(user: User): Takeover {
    const d = this.desktopOf(user);
    const now = Date.now();
    const t: Takeover = { by: user.id, since: this.takeoverOf(d.id)?.since ?? now, expiresAt: now + this.opts.takeoverMaxMs };
    this.takeovers.set(d.id, t);
    this.audit(d.id, "human", "human.takeover", {}, true, "agent changes blocked");
    this.emit({ type: "takeover", desktopId: d.id, takeover: t });
    return t;
  }

  release(user: User): void {
    const d = this.desktopOf(user);
    if (!this.takeovers.delete(d.id)) return;
    this.audit(d.id, "human", "human.release", {}, true, null);
    this.emit({ type: "takeover", desktopId: d.id, takeover: null });
  }

  // ---------- the gate ----------

  quota(desktopId: string) {
    const used = this.store.agentCallsSince(desktopId, startOfUtcDay());
    const d = this.store.getDesktop(desktopId);
    const limit = d ? this.limits(d).dailyCallLimit : this.opts.dailyCallLimit;
    return { used, limit, resetsAt: startOfUtcDay() + 86_400_000 };
  }

  /**
   * Runs one action for `user` as `actor`. `args` are what the audit log shows
   * (already redacted by the caller where needed).
   */
  async call<T>(
    user: User,
    actor: Actor,
    action: string,
    args: Record<string, unknown>,
    spec: CallSpec,
    fn: (desktop: Desktop) => Promise<T>,
    describe?: (result: T) => string | null,
  ): Promise<T> {
    const d = this.desktopOf(user);
    if (actor === "agent") {
      if (spec.mutates && this.takeoverOf(d.id)) {
        this.audit(d.id, actor, action, args, false, "blocked: a person has control");
        throw new GateError(
          "A person has taken control of this desktop. Changes are blocked until they release it. Read-only tools still work; try again later.",
          "takeover",
        );
      }
      if (spec.metered) {
        const q = this.quota(d.id);
        if (q.used >= q.limit) {
          throw new GateError(`Daily limit of ${q.limit} tool calls reached. It resets at ${new Date(q.resetsAt).toISOString()}.`, "quota");
        }
      }
    }
    return await this.serial(d.id, async () => {
      const current = this.store.getDesktop(d.id)!;
      try {
        if (spec.needsMachine) await this.ensureRunning(current);
        const result = await fn(this.store.getDesktop(d.id)!);
        this.store.touchDesktop(d.id);
        this.audit(d.id, actor, action, args, true, describe ? describe(result) : null);
        return result;
      } catch (e) {
        if (spec.needsMachine && e instanceof RuntimeError && e.code === "not_running") {
          this.store.setDesktopStatus(d.id, "paused");
        }
        this.audit(d.id, actor, action, args, false, (e as Error).message.slice(0, 500));
        throw e;
      }
    });
  }

  // ---------- lifecycle ----------

  async pause(user: User, actor: Actor, reason = "manual"): Promise<void> {
    const d = this.desktopOf(user);
    await this.pauseDesktop(d.id, actor, reason);
  }

  private async pauseDesktop(desktopId: string, actor: Actor, reason: string): Promise<void> {
    await this.serial(desktopId, async () => {
      const d = this.store.getDesktop(desktopId);
      if (!d || d.status !== "running") return;
      await this.runtime.pause(desktopId);
      this.store.setDesktopStatus(desktopId, "paused");
      this.emit({ type: "status", desktopId, status: "paused" });
      this.audit(desktopId, actor, reason === "idle" ? "desktop.idle_pause" : "desktop.pause", { reason }, true, null);
    });
  }

  /** Pauses idle desktops, expires takeovers and prunes the audit log. Called on a timer. */
  async sweep(now = Date.now()): Promise<{ paused: string[] }> {
    const paused: string[] = [];
    for (const d of this.store.runningDesktops()) {
      if (d.lastActiveAt >= now - this.limits(d).idlePauseMs) continue;
      // never pause under a person's hands
      if (this.takeoverOf(d.id)) continue;
      try {
        await this.pauseDesktop(d.id, "system", "idle");
        paused.push(d.id);
      } catch (e) {
        this.store.setDesktopStatus(d.id, "error", (e as Error).message);
      }
    }
    for (const d of this.store.allDesktops()) this.store.pruneAuditFor(d.id, now - this.limits(d).auditRetentionDays * 86_400_000);
    return { paused };
  }

  startSweeper(everyMs = 60_000) {
    this.stopSweeper();
    this.reaper = setInterval(() => void this.sweep().catch(() => {}), everyMs);
    this.reaper.unref();
  }

  stopSweeper() {
    if (this.reaper) clearInterval(this.reaper);
    this.reaper = undefined;
  }

  /** On boot: the runtime is the truth about what is running. */
  async reconcile(): Promise<void> {
    for (const d of this.store.runningDesktops()) {
      if (!(await this.runtime.isRunning(d.id))) this.store.setDesktopStatus(d.id, "paused");
    }
  }

  // ---------- status ----------

  async status(user: User) {
    const d = this.desktopOf(user);
    const running = await this.runtime.isRunning(d.id);
    if (d.status === "running" && !running) this.store.setDesktopStatus(d.id, "paused");
    const fresh = this.store.getDesktop(d.id)!;
    return {
      desktopId: fresh.id,
      status: fresh.status === "new" ? "not started" : fresh.status,
      error: fresh.error,
      lastActiveAt: new Date(fresh.lastActiveAt).toISOString(),
      idlePauseAfterMinutes: Math.round(this.limits(fresh).idlePauseMs / 60_000),
      snapshotLimit: this.limits(fresh).snapshotLimit,
      auditRetentionDays: this.limits(fresh).auditRetentionDays,
      quota: this.quota(fresh.id),
      takeover: this.takeoverOf(fresh.id),
      pendingHelp: this.store.listHelp(fresh.id, "pending").map((h) => ({ id: h.id, kind: h.kind, message: h.message })),
      machine: { runtime: this.runtime.kind, ...this.runtime.describe() },
      snapshots: this.store.listSnapshots(fresh.id).length,
    };
  }

  // ---------- snapshots ----------

  listSnapshots(user: User): Snapshot[] {
    return this.store.listSnapshots(this.desktopOf(user).id);
  }

  /** Creates a snapshot. Fails when the plan limit is reached; the caller deletes one first. */
  async createSnapshot(user: User, actor: Actor, name: string): Promise<Snapshot> {
    return await this.call(user, actor, "snapshot.create", { name }, { mutates: true, needsMachine: false, metered: true }, async (d) => {
      const existing = this.store.listSnapshots(d.id);
      const snapshotLimit = this.limits(d).snapshotLimit;
      if (existing.length >= snapshotLimit) {
        throw new GateError(
          `Snapshot limit is ${snapshotLimit}. Delete one first (${existing.map((s) => `${s.id} "${s.name}"`).join(", ")}).`,
          "limit",
        );
      }
      const snap = this.store.addSnapshot(d.id, name);
      try {
        await this.runtime.snapshotCreate(d.id, snap.id);
      } catch (e) {
        this.store.deleteSnapshot(snap.id);
        throw e;
      }
      return snap;
    }, (s) => s.id);
  }

  async restoreSnapshot(user: User, actor: Actor, snapId: string): Promise<void> {
    await this.call(user, actor, "snapshot.restore", { id: snapId }, { mutates: true, needsMachine: false, metered: true }, async (d) => {
      if (!this.store.listSnapshots(d.id).some((s) => s.id === snapId)) throw new GateError(`no snapshot ${snapId}`, "not_found");
      await this.runtime.snapshotRestore(d.id, snapId);
      // a restore over a paused desktop leaves it paused; over a running one, running
    });
  }

  async deleteSnapshot(user: User, actor: Actor, snapId: string): Promise<void> {
    await this.call(user, actor, "snapshot.delete", { id: snapId }, { mutates: true, needsMachine: false, metered: true }, async (d) => {
      if (!this.store.listSnapshots(d.id).some((s) => s.id === snapId)) throw new GateError(`no snapshot ${snapId}`, "not_found");
      await this.runtime.snapshotDelete(d.id, snapId);
      this.store.deleteSnapshot(snapId);
    });
  }

  // ---------- asking a person for help ----------

  requestHelp(user: User, kind: HelpKind, message: string): HelpRequest {
    const d = this.desktopOf(user);
    const pending = this.store.listHelp(d.id, "pending");
    if (pending.length >= 3) throw new GateError(`There are already ${pending.length} open help requests; wait for them.`, "limit");
    const h = this.store.addHelp(d.id, kind, message, this.opts.helpTtlMs ?? 15 * 60_000);
    this.audit(d.id, "agent", "request_human", { kind, message }, true, h.id);
    this.emit({ type: "help", desktopId: d.id, request: h });
    return h;
  }

  helpStatus(user: User, id: string): HelpRequest {
    const d = this.desktopOf(user);
    const h = this.store.getHelp(id);
    if (!h || h.desktopId !== d.id) throw new GateError(`no help request ${id}`, "not_found");
    return h;
  }

  /** A person answers a help request from the viewer. */
  answerHelp(user: User, id: string, outcome: "resolved" | "declined", note: string | null): HelpRequest {
    const h = this.helpStatus(user, id);
    if (h.status !== "pending") throw new GateError(`help request ${id} is already ${h.status}`, "invalid");
    this.store.setHelpStatus(id, outcome, note);
    const updated = this.store.getHelp(id)!;
    this.audit(h.desktopId, "human", `help.${outcome}`, { id }, true, null);
    this.emit({ type: "help", desktopId: h.desktopId, request: updated });
    return updated;
  }

  /** The agent types a one-time code for a pending request. The code never reaches the audit log. */
  async submitCode(user: User, id: string, code: string, pressEnter: boolean): Promise<HelpRequest> {
    const h = this.helpStatus(user, id);
    if (h.status !== "pending") throw new GateError(`help request ${id} is ${h.status}; codes are only typed for a pending request`, "invalid");
    if (!/^[A-Za-z0-9 -]{4,12}$/.test(code)) throw new GateError("a one-time code is 4-12 letters, digits, spaces or dashes", "invalid");
    await this.call(user, "agent", "submit_code", { id, code: "[redacted]", pressEnter }, { mutates: true, needsMachine: true, metered: true }, async (d) => {
      await this.runtime.type(d.id, code, pressEnter);
    });
    this.store.setHelpStatus(id, "resolved", "code submitted by agent");
    const updated = this.store.getHelp(id)!;
    this.emit({ type: "help", desktopId: h.desktopId, request: updated });
    return updated;
  }

  listAudit(user: User, limit: number, beforeId?: number) {
    return this.store.listAudit(this.desktopOf(user).id, limit, beforeId);
  }

  async destroy(user: User): Promise<void> {
    const d = this.desktopOf(user);
    await this.serial(d.id, async () => {
      await this.runtime.destroy(d.id);
      for (const s of this.store.listSnapshots(d.id)) this.store.deleteSnapshot(s.id);
      this.store.setDesktopStatus(d.id, "new");
      this.takeovers.delete(d.id);
      this.audit(d.id, "human", "desktop.destroy", {}, true, null);
    });
  }
}
