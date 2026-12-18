import { beforeEach, describe, expect, it } from "vitest";
import { Engine, GateError, redact } from "../src/engine/engine.js";
import { Store, type User } from "../src/store.js";
import { FakeRuntime } from "./fake-runtime.js";

const WRITE = { mutates: true, needsMachine: true, metered: true };
const READ = { mutates: false, needsMachine: true, metered: true };

let store: Store, rt: FakeRuntime, engine: Engine, user: User;
const opts = { idlePauseMs: 20 * 60_000, dailyCallLimit: 1000, snapshotLimit: 1, auditRetentionDays: 7, takeoverMaxMs: 15 * 60_000 };

beforeEach(() => {
  store = new Store(":memory:");
  rt = new FakeRuntime();
  engine = new Engine(store, rt, opts);
  user = store.createUser("tester");
});

const actions = () => engine.listAudit(user, 100).reverse().map((r) => `${r.actor}:${r.action}:${r.ok ? "ok" : "fail"}`);

describe("lifecycle", () => {
  it("creates and starts the desktop on first use, and writes one audit row per action", async () => {
    const r = await engine.call(user, "agent", "desktop_shell", { command: "ls" }, WRITE, (d) => rt.exec(d.id, "ls"));
    expect(r.stdout).toBe("ran: ls");
    expect(actions()).toEqual(["system:desktop.start:ok", "agent:desktop_shell:ok"]);
    expect(store.desktopForUser(user.id)?.status).toBe("running");
  });

  it("marks the desktop as error when the runtime cannot start it", async () => {
    rt.startFails = true;
    await expect(engine.call(user, "agent", "x", {}, WRITE, async () => 1)).rejects.toThrow("boom");
    expect(store.desktopForUser(user.id)?.status).toBe("error");
  });

  it("pauses idle desktops, keeps files, and resumes on the next call", async () => {
    await engine.call(user, "agent", "write", {}, WRITE, (d) => rt.writeFile(d.id, "notes.md", Buffer.from("hi")));
    const d = store.desktopForUser(user.id)!;
    const { paused } = await engine.sweep(Date.now() + opts.idlePauseMs + 1000);
    expect(paused).toEqual([d.id]);
    expect(await rt.isRunning(d.id)).toBe(false);
    const content = await engine.call(user, "agent", "read", {}, READ, (dd) => rt.readFile(dd.id, "notes.md"));
    expect(content.toString()).toBe("hi");
    expect(actions()).toContain("system:desktop.idle_pause:ok");
    expect(actions()).toContain("system:desktop.resume:ok");
  });

  it("never idle-pauses a desktop a person is controlling", async () => {
    await engine.call(user, "agent", "x", {}, WRITE, async () => {});
    engine.takeover(user);
    const { paused } = await engine.sweep(Date.now() + opts.idlePauseMs + 1000);
    expect(paused).toEqual([]);
  });

  it("runs actions on one desktop one at a time", async () => {
    rt.delayMs = 20;
    await Promise.all(Array.from({ length: 5 }, (_, i) => engine.call(user, "agent", `c${i}`, {}, WRITE, (d) => rt.exec(d.id, "x"))));
    expect(rt.maxActive).toBe(1);
  });

  it("reconcile marks desktops paused when the runtime lost them", async () => {
    await engine.call(user, "agent", "x", {}, WRITE, async () => {});
    rt.running.clear();
    await engine.reconcile();
    expect(store.desktopForUser(user.id)?.status).toBe("paused");
  });
});

describe("human takeover", () => {
  it("blocks agent changes but not reads, and logs the refusal", async () => {
    await engine.call(user, "agent", "x", {}, WRITE, async () => {});
    engine.takeover(user);
    await expect(engine.call(user, "agent", "desktop_click", {}, WRITE, async () => {})).rejects.toMatchObject({ code: "takeover" });
    await expect(engine.call(user, "agent", "desktop_screenshot", {}, READ, (d) => rt.screenshot(d.id))).resolves.toBeInstanceOf(Buffer);
    // the person can still act
    await engine.call(user, "human", "human.click", {}, WRITE, async () => {});
    engine.release(user);
    await engine.call(user, "agent", "desktop_click", {}, WRITE, async () => {});
    expect(actions()).toEqual([
      "system:desktop.start:ok",
      "agent:x:ok",
      "human:human.takeover:ok",
      "agent:desktop_click:fail",
      "agent:desktop_screenshot:ok",
      "human:human.click:ok",
      "human:human.release:ok",
      "agent:desktop_click:ok",
    ]);
  });

  it("expires a takeover by itself", async () => {
    const e = new Engine(store, rt, { ...opts, takeoverMaxMs: 1 });
    e.takeover(user);
    await new Promise((r) => setTimeout(r, 5));
    await expect(e.call(user, "agent", "desktop_click", {}, WRITE, async () => {})).resolves.toBeUndefined();
  });
});

describe("quota", () => {
  it("stops agent calls at the daily limit; human calls are not metered", async () => {
    const e = new Engine(store, rt, { ...opts, dailyCallLimit: 2 });
    await e.call(user, "agent", "a", {}, WRITE, async () => {});
    await e.call(user, "agent", "b", {}, WRITE, async () => {});
    await expect(e.call(user, "agent", "c", {}, WRITE, async () => {})).rejects.toMatchObject({ code: "quota" });
    await expect(e.call(user, "human", "d", {}, { ...WRITE, metered: false }, async () => {})).resolves.toBeUndefined();
    expect(e.quota(store.desktopForUser(user.id)!.id).used).toBe(2);
  });
});

describe("help requests and codes", () => {
  it("types a code for a pending request and never logs it", async () => {
    await engine.call(user, "agent", "x", {}, WRITE, async () => {});
    const h = engine.requestHelp(user, "2fa", "enter the code on github.com");
    expect(engine.helpStatus(user, h.id).status).toBe("pending");
    const done = await engine.submitCode(user, h.id, "123456", true);
    expect(done.status).toBe("resolved");
    expect(rt.typed).toEqual(["123456"]);
    const log = JSON.stringify(engine.listAudit(user, 100));
    expect(log).not.toContain("123456");
    expect(log).toContain("[redacted]");
    await expect(engine.submitCode(user, h.id, "654321", true)).rejects.toBeInstanceOf(GateError);
  });

  it("lets the person resolve or decline, and expires stale requests", async () => {
    const h = engine.requestHelp(user, "captcha", "solve it");
    engine.answerHelp(user, h.id, "declined", "not now");
    expect(engine.helpStatus(user, h.id)).toMatchObject({ status: "declined", note: "not now" });
    const e = new Engine(store, rt, { ...opts, helpTtlMs: 1 });
    const h2 = e.requestHelp(user, "sso", "sign in");
    await new Promise((r) => setTimeout(r, 5));
    expect(e.helpStatus(user, h2.id).status).toBe("expired");
  });

  it("does not show one user's request to another", () => {
    const h = engine.requestHelp(user, "2fa", "x");
    const other = store.createUser("other");
    expect(() => engine.helpStatus(other, h.id)).toThrow(GateError);
  });
});

describe("snapshots", () => {
  it("enforces the plan limit and restores files", async () => {
    await engine.call(user, "agent", "w", {}, WRITE, (d) => rt.writeFile(d.id, "a.txt", Buffer.from("v1")));
    const s = await engine.createSnapshot(user, "agent", "before");
    await expect(engine.createSnapshot(user, "agent", "again")).rejects.toMatchObject({ code: "limit" });
    await engine.call(user, "agent", "w", {}, WRITE, (d) => rt.writeFile(d.id, "a.txt", Buffer.from("v2")));
    await engine.restoreSnapshot(user, "agent", s.id);
    const got = await engine.call(user, "agent", "r", {}, READ, (d) => rt.readFile(d.id, "a.txt"));
    expect(got.toString()).toBe("v1");
    await engine.deleteSnapshot(user, "agent", s.id);
    expect(engine.listSnapshots(user)).toEqual([]);
  });

  it("restore is blocked while a person has control", async () => {
    await engine.call(user, "agent", "w", {}, WRITE, async () => {});
    const s = await engine.createSnapshot(user, "agent", "x");
    engine.takeover(user);
    await expect(engine.restoreSnapshot(user, "agent", s.id)).rejects.toMatchObject({ code: "takeover" });
  });
});

describe("redact", () => {
  it("hides secret keys and shortens long strings", () => {
    const r = redact({ password: "hunter2", otp: "1", url: "x".repeat(600), ok: 1 });
    expect(r.password).toBe("[redacted]");
    expect(r.otp).toBe("[redacted]");
    expect(String(r.url)).toMatch(/600 chars/);
    expect(r.ok).toBe(1);
  });
});

describe("tokens", () => {
  it("stores only a hash and resolves the user", () => {
    const t = store.issueToken(user.id, "cli");
    expect(store.userForToken(t)?.id).toBe(user.id);
    expect(JSON.stringify(store.db.prepare("SELECT * FROM tokens").all())).not.toContain(t);
    expect(store.revokeToken(t)).toBe(true);
    expect(store.userForToken(t)).toBeUndefined();
  });
});
