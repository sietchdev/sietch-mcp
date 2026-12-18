import { spawn } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { runBrowserAction } from "./browser.js";
import { browserCandidates, noBrowserHint } from "./find-browser.js";
import {
  RuntimeError,
  type BrowserAction,
  type BrowserResult,
  type DesktopRuntime,
  type ExecResult,
  type LiveView,
  type MouseButton,
} from "./types.js";

export interface LocalRuntimeOptions {
  dataDir: string;
  allowShell: boolean;
  chromePath?: string;
  headed: boolean;
  viewport?: { width: number; height: number };
}

const MAX_OUTPUT = 64 * 1024;

/**
 * Development runtime. Each desktop is a folder on this machine plus its own
 * Chrome profile. There is NO isolation: desktop_shell (off unless
 * LOCAL_ALLOW_SHELL=1) runs on this machine as this user. Use the docker
 * runtime for anything other people can reach.
 *
 * The "screen" is the browser's active tab, so screenshot, click, type and
 * the UI tree all act on that tab.
 */
/** Kill a process and its children: taskkill /T on Windows, the process group elsewhere. */
function killTree(pid: number | undefined, fallback: () => void) {
  if (!pid) return fallback();
  if (process.platform === "win32") {
    const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    k.on("error", fallback);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    fallback();
  }
}

export class LocalRuntime implements DesktopRuntime {
  readonly kind = "local";
  private readonly contexts = new Map<string, BrowserContext>();
  private readonly starting = new Map<string, Promise<BrowserContext>>();
  private readonly viewport: { width: number; height: number };

  constructor(private readonly opts: LocalRuntimeOptions) {
    this.viewport = opts.viewport ?? { width: 1280, height: 800 };
  }

  describe() {
    return { home: "(desktop folder on the server)", isolated: false, display: `${this.viewport.width}x${this.viewport.height} browser tab` };
  }

  private root(id: string) {
    return join(this.opts.dataDir, "desktops", id);
  }
  private home(id: string) {
    return join(this.root(id), "home");
  }
  private profile(id: string) {
    return join(this.root(id), "profile");
  }
  private snapDir(id: string, snapId: string) {
    return join(this.opts.dataDir, "snapshots", id, snapId);
  }

  /** Resolves a guest path inside the desktop's home, refusing anything that escapes it. */
  private guestPath(id: string, p: string): string {
    const home = resolve(this.home(id));
    const cleaned = p.replace(/^~(?=$|[\\/])/, "");
    // "/x", "~/x" and "x" all mean x inside the home; a drive path such as C:\x must already be inside it
    const target = /^[A-Za-z]:[\\/]/.test(cleaned) ? resolve(cleaned) : resolve(home, cleaned.replace(/^[\\/]+/, ""));
    const rel = relative(home, target);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new RuntimeError(`path is outside the desktop home: ${p}`, "bad_path");
    return target;
  }

  private async context(id: string): Promise<BrowserContext> {
    const open = this.contexts.get(id);
    if (open) return open;
    throw new RuntimeError("desktop is not running", "not_running");
  }

  private async activePage(id: string): Promise<Page> {
    const ctx = await this.context(id);
    const all = ctx.pages().filter((p) => !p.isClosed());
    return all[all.length - 1] ?? (await ctx.newPage());
  }

  async start(id: string): Promise<void> {
    if (this.contexts.has(id)) return;
    let pending = this.starting.get(id);
    if (!pending) {
      pending = (async () => {
        await mkdir(this.home(id), { recursive: true });
        await mkdir(this.profile(id), { recursive: true });
        const base = { headless: !this.opts.headed, viewport: this.viewport, acceptDownloads: true, downloadsPath: join(this.home(id), "Downloads") };
        // an explicit path wins; otherwise Google Chrome, then Microsoft Edge (always present on Windows)
        const tries = this.opts.chromePath ? [{ executablePath: this.opts.chromePath }] : browserCandidates();
        let ctx: BrowserContext | undefined;
        let first: Error | undefined;
        for (const t of tries) {
          try {
            ctx = await chromium.launchPersistentContext(this.profile(id), { ...base, ...t });
            break;
          } catch (e) {
            first ??= e as Error;
          }
        }
        if (!ctx) throw new Error(`no browser found: ${this.opts.chromePath ? `could not start ${this.opts.chromePath}` : noBrowserHint()}, or pass --chrome <path> (${first?.message.split("\n")[0]})`);
        ctx.on("close", () => this.contexts.delete(id));
        if (ctx.pages().length === 0) await ctx.newPage();
        this.contexts.set(id, ctx);
        return ctx;
      })().finally(() => this.starting.delete(id));
      this.starting.set(id, pending);
    }
    await pending;
  }

  async pause(id: string): Promise<void> {
    const ctx = this.contexts.get(id);
    this.contexts.delete(id);
    if (ctx) await ctx.close().catch(() => {});
  }

  async destroy(id: string): Promise<void> {
    await this.pause(id);
    await rm(this.root(id), { recursive: true, force: true });
    await rm(join(this.opts.dataDir, "snapshots", id), { recursive: true, force: true });
  }

  async isRunning(id: string): Promise<boolean> {
    return this.contexts.has(id);
  }

  async exec(id: string, command: string, opts: { timeoutMs: number; cwd?: string }): Promise<ExecResult> {
    if (!this.opts.allowShell) {
      throw new RuntimeError(
        "desktop_shell is off on the local runtime because it would run on the server itself. Set LOCAL_ALLOW_SHELL=1 for a dev box, or use RUNTIME=docker.",
        "not_supported",
      );
    }
    if (!(await this.isRunning(id))) throw new RuntimeError("desktop is not running", "not_running");
    const cwd = opts.cwd ? this.guestPath(id, opts.cwd) : this.home(id);
    return await new Promise<ExecResult>((done) => {
      const home = this.home(id);
      const win = process.platform === "win32";
      // own process group on macOS/Linux, so a timeout can kill everything the command started
      const child = spawn(command, { cwd, shell: true, detached: !win, env: { ...process.env, HOME: home, USERPROFILE: home }, windowsHide: true });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      child.stdout.on("data", (b: Buffer) => (stdout = (stdout + b.toString()).slice(-MAX_OUTPUT)));
      child.stderr.on("data", (b: Buffer) => (stderr = (stderr + b.toString()).slice(-MAX_OUTPUT)));
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child.pid, () => child.kill("SIGKILL"));
      }, opts.timeoutMs);
      child.on("close", (code) => {
        clearTimeout(timer);
        done({ exitCode: code ?? -1, stdout, stderr, timedOut });
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        done({ exitCode: -1, stdout, stderr: String(e), timedOut });
      });
    });
  }

  async readFile(id: string, path: string): Promise<Buffer> {
    const p = this.guestPath(id, path);
    const s = await stat(p).catch(() => null);
    if (!s) throw new RuntimeError(`no such file: ${path}`);
    if (s.isDirectory()) throw new RuntimeError(`${path} is a directory`);
    return await readFile(p);
  }

  async writeFile(id: string, path: string, data: Buffer): Promise<void> {
    const p = this.guestPath(id, path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }

  async screenshot(id: string): Promise<Buffer> {
    return await (await this.activePage(id)).screenshot();
  }

  async click(id: string, x: number, y: number, button: MouseButton, double: boolean): Promise<void> {
    const page = await this.activePage(id);
    await page.mouse.click(x, y, { button, clickCount: double ? 2 : 1 });
  }

  async type(id: string, text: string, pressEnter: boolean): Promise<void> {
    const page = await this.activePage(id);
    await page.keyboard.type(text);
    if (pressEnter) await page.keyboard.press("Enter");
  }

  async key(id: string, combo: string): Promise<void> {
    await (await this.activePage(id)).keyboard.press(combo);
  }

  async browser(id: string, action: BrowserAction): Promise<BrowserResult> {
    return await runBrowserAction(await this.context(id), action);
  }

  async uiTree(id: string, maxDepth: number): Promise<string> {
    const page = await this.activePage(id);
    const tree = await page.locator("body").ariaSnapshot({ timeout: 10_000 });
    // ariaSnapshot indents by two spaces per level; cut deeper lines
    return tree
      .split("\n")
      .filter((line) => (line.length - line.trimStart().length) / 2 < maxDepth)
      .join("\n");
  }

  async snapshotCreate(id: string, snapId: string): Promise<void> {
    const wasRunning = await this.isRunning(id);
    await this.pause(id); // the profile must not change while it is copied
    try {
      const dest = this.snapDir(id, snapId);
      await mkdir(dest, { recursive: true });
      if (existsSync(this.root(id))) await cp(this.root(id), dest, { recursive: true });
    } finally {
      if (wasRunning) await this.start(id);
    }
  }

  async snapshotRestore(id: string, snapId: string): Promise<void> {
    const src = this.snapDir(id, snapId);
    if (!existsSync(src)) throw new RuntimeError(`snapshot ${snapId} has no data on disk`);
    const wasRunning = await this.isRunning(id);
    await this.pause(id);
    await rm(this.root(id), { recursive: true, force: true });
    await cp(src, this.root(id), { recursive: true });
    if (wasRunning) await this.start(id);
  }

  async snapshotDelete(id: string, snapId: string): Promise<void> {
    await rm(this.snapDir(id, snapId), { recursive: true, force: true });
  }

  async liveView(): Promise<LiveView> {
    return { kind: "frames" };
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.contexts.keys()].map((id) => this.pause(id)));
  }
}

