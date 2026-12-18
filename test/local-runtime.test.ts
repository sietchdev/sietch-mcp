// Runs the local runtime against the real Chrome on this machine (headless).
// Skipped when Chrome is not installed; set LOCAL_CHROME_PATH to point at another build.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalRuntime } from "../src/runtime/local.js";
import { RuntimeError } from "../src/runtime/types.js";

const chrome = process.env.LOCAL_CHROME_PATH
  || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(existsSync);

const PAGE = `<!doctype html><title>Login</title>
<form onsubmit="event.preventDefault(); document.cookie='session=signed-in; max-age=86400; path=/'; document.getElementById('out').textContent='Welcome, '+document.getElementById('u').value">
<label>User <input id="u" name="u"></label><button type="submit">Sign in</button></form><p id="out"></p>
<p id="who"></p><script>document.getElementById('who').textContent = document.cookie.includes('session=signed-in') ? 'still signed in' : 'signed out'</script>`;

describe.skipIf(!chrome)("local runtime with real Chrome", () => {
  let dir: string, rt: LocalRuntime, site: Server, url: string;
  const id = "dtest";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "kd-local-"));
    rt = new LocalRuntime({ dataDir: dir, allowShell: true, chromePath: chrome, headed: false });
    site = createServer((_q, s) => s.writeHead(200, { "Content-Type": "text/html" }).end(PAGE));
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
    url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    await rt.start(id);
  }, 60_000);

  afterAll(async () => {
    await rt.shutdown();
    site.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("drives the browser: open, fill, click, read, screenshot", async () => {
    await rt.browser(id, { op: "goto", url });
    await rt.browser(id, { op: "fill", selector: "#u", value: "ana" });
    await rt.browser(id, { op: "click", selector: "text=Sign in" });
    const r = await rt.browser(id, { op: "read" });
    expect(r.op === "read" && r.text).toContain("Welcome, ana");
    expect(r.op === "read" && r.outline).toContain("button");
    const s = await rt.screenshot(id);
    expect(s.subarray(1, 4).toString()).toBe("PNG");
  }, 60_000);

  it("keeps the browser login and files across a pause", async () => {
    await rt.writeFile(id, "notes/todo.md", Buffer.from("- ship it"));
    await rt.pause(id);
    expect(await rt.isRunning(id)).toBe(false);
    await rt.start(id);
    await rt.browser(id, { op: "goto", url });
    const r = await rt.browser(id, { op: "read" });
    expect(r.op === "read" && r.text).toContain("still signed in");
    expect((await rt.readFile(id, "~/notes/todo.md")).toString()).toBe("- ship it");
  }, 60_000);

  it("refuses paths outside the desktop home", async () => {
    await expect(rt.readFile(id, "../../etc/passwd")).rejects.toMatchObject({ code: "bad_path" });
    await expect(rt.writeFile(id, "C:/Windows/evil.txt", Buffer.from("x"))).rejects.toBeInstanceOf(RuntimeError);
  });

  it("refuses non-web URLs in the browser", async () => {
    await expect(rt.browser(id, { op: "goto", url: "file:///C:/Windows/win.ini" })).rejects.toThrow(/only http/);
  });

  it("restores a snapshot over later changes", async () => {
    await rt.writeFile(id, "state.txt", Buffer.from("before"));
    await rt.snapshotCreate(id, "s1");
    expect(await rt.isRunning(id)).toBe(true);
    await rt.writeFile(id, "state.txt", Buffer.from("after"));
    await rt.snapshotRestore(id, "s1");
    expect((await rt.readFile(id, "state.txt")).toString()).toBe("before");
  }, 60_000);

  it("runs shell commands in the home directory when allowed, with a timeout", async () => {
    const r = await rt.exec(id, "echo hello", { timeoutMs: 10_000 });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe("hello");
    const slow = await rt.exec(id, process.platform === "win32" ? "ping -n 6 127.0.0.1" : "sleep 5", { timeoutMs: 500 });
    expect(slow.timedOut).toBe(true);
  }, 30_000);

  it("keeps the shell off unless allowed", async () => {
    const locked = new LocalRuntime({ dataDir: dir, allowShell: false, chromePath: chrome, headed: false });
    await expect(locked.exec(id, "echo x", { timeoutMs: 1000 })).rejects.toMatchObject({ code: "not_supported" });
  });
});
