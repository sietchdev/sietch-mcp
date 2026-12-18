import { execFile, spawn } from "node:child_process";
import { posix } from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { runBrowserAction } from "./browser.js";
import {
  RuntimeError,
  type BrowserAction,
  type BrowserResult,
  type DesktopRuntime,
  type ExecResult,
  type LiveView,
  type MouseButton,
} from "./types.js";

export interface DockerRuntimeOptions {
  image: string;
  cpus: number;
  memoryMiB: number;
  /** Optional: a docker network the desktops join (e.g. one with egress rules). */
  network?: string;
  dockerBin?: string;
}

const HOME = "/home/agent";
const USER = "agent";
const SNAP_VOLUME = "kd-snapshots";
const MAX_OUTPUT = 64 * 1024;
const MAX_FILE = 25 * 1024 * 1024;

interface RunOut { code: number; stdout: Buffer; stderr: string }

/**
 * Production runtime: one container per desktop, built from desktop/Dockerfile.
 * The home directory is a named volume, so it outlives `docker stop`.
 * Ports (noVNC 6080, Chrome DevTools 9223) are published on 127.0.0.1 only;
 * the HTTP server proxies the viewer and connects Playwright itself.
 */
export class DockerRuntime implements DesktopRuntime {
  readonly kind = "docker";
  private readonly docker: string;
  private readonly browsers = new Map<string, Browser>();

  constructor(private readonly opts: DockerRuntimeOptions) {
    this.docker = opts.dockerBin ?? "docker";
  }

  describe() {
    return { cpus: this.opts.cpus, memoryMiB: this.opts.memoryMiB, home: HOME, display: ":99", isolated: true };
  }

  private name(id: string) {
    return `kd-${id}`;
  }
  private volume(id: string) {
    return `kd-${id}-home`;
  }

  private run(args: string[], opts: { input?: Buffer; timeoutMs?: number; maxBuffer?: number } = {}): Promise<RunOut> {
    return new Promise((done) => {
      const child = execFile(
        this.docker,
        args,
        { encoding: "buffer", maxBuffer: opts.maxBuffer ?? MAX_FILE + 1024, timeout: opts.timeoutMs ?? 120_000, windowsHide: true },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === "number" ? Number((err as { code: number }).code) : 1) : 0;
          done({ code, stdout: stdout as Buffer, stderr: (stderr as Buffer).toString() });
        },
      );
      if (opts.input) {
        child.stdin?.end(opts.input);
      }
    });
  }

  private async must(args: string[], what: string, opts?: { input?: Buffer; timeoutMs?: number }): Promise<Buffer> {
    const r = await this.run(args, opts);
    if (r.code !== 0) throw new RuntimeError(`${what} failed: ${r.stderr.trim() || `exit ${r.code}`}`);
    return r.stdout;
  }

  private async state(id: string): Promise<"missing" | "running" | "stopped"> {
    const r = await this.run(["inspect", "-f", "{{.State.Running}}", this.name(id)]);
    if (r.code !== 0) return "missing";
    return r.stdout.toString().trim() === "true" ? "running" : "stopped";
  }

  private async hostPort(id: string, containerPort: number): Promise<number> {
    const out = (await this.must(["port", this.name(id), `${containerPort}/tcp`], "docker port")).toString().trim();
    const m = out.split("\n")[0]?.match(/:(\d+)$/);
    if (!m) throw new RuntimeError(`no published port for ${containerPort}`);
    return Number(m[1]);
  }

  private guestPath(p: string): string {
    if (p.includes("\0")) throw new RuntimeError("path contains a NUL byte", "bad_path");
    const expanded = p.replace(/^~(?=$|\/)/, HOME);
    return posix.isAbsolute(expanded) ? posix.normalize(expanded) : posix.join(HOME, expanded);
  }

  private async requireRunning(id: string) {
    if ((await this.state(id)) !== "running") throw new RuntimeError("desktop is not running", "not_running");
  }

  async start(id: string): Promise<void> {
    const s = await this.state(id);
    if (s === "running") return;
    if (s === "stopped") {
      await this.must(["start", this.name(id)], "docker start");
    } else {
      const args = [
        "run", "-d",
        "--name", this.name(id),
        "--hostname", "desktop",
        "--label", "sietch.desktop=1",
        "--cpus", String(this.opts.cpus),
        "--memory", `${this.opts.memoryMiB}m`,
        "--pids-limit", "1024",
        "--shm-size", "512m",
        "--security-opt", "no-new-privileges",
        "--cap-drop", "ALL",
        "-v", `${this.volume(id)}:${HOME}`,
        "-p", "127.0.0.1::6080",
        "-p", "127.0.0.1::9223",
      ];
      if (this.opts.network) args.push("--network", this.opts.network);
      args.push(this.opts.image);
      await this.must(args, "docker run");
    }
    await this.waitReady(id);
  }

  /** Waits until X, the VNC bridge and Chrome DevTools answer inside the guest. */
  private async waitReady(id: string): Promise<void> {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const r = await this.run(["exec", this.name(id), "/opt/kd/ready.sh"], { timeoutMs: 5_000 });
      if (r.code === 0) return;
      await new Promise((res) => setTimeout(res, 500));
    }
    throw new RuntimeError("desktop did not become ready within 45s");
  }

  async pause(id: string): Promise<void> {
    await this.dropBrowser(id);
    if ((await this.state(id)) === "running") await this.must(["stop", "-t", "10", this.name(id)], "docker stop");
  }

  async destroy(id: string): Promise<void> {
    await this.dropBrowser(id);
    await this.run(["rm", "-f", this.name(id)]);
    await this.run(["volume", "rm", "-f", this.volume(id)]);
    await this.run(["run", "--rm", "-v", `${SNAP_VOLUME}:/snaps`, "--entrypoint", "rm", this.opts.image, "-rf", `/snaps/${id}`]);
  }

  async isRunning(id: string): Promise<boolean> {
    return (await this.state(id)) === "running";
  }

  async exec(id: string, command: string, opts: { timeoutMs: number; cwd?: string }): Promise<ExecResult> {
    await this.requireRunning(id);
    const cwd = opts.cwd ? this.guestPath(opts.cwd) : HOME;
    const secs = Math.max(1, Math.ceil(opts.timeoutMs / 1000));
    return await new Promise<ExecResult>((done) => {
      const child = spawn(
        this.docker,
        ["exec", "-u", USER, "-w", cwd, "-e", `HOME=${HOME}`, "-e", "DISPLAY=:99", this.name(id), "timeout", "-k", "2", String(secs), "bash", "-lc", command],
        { windowsHide: true },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (b: Buffer) => (stdout = (stdout + b.toString()).slice(-MAX_OUTPUT)));
      child.stderr.on("data", (b: Buffer) => (stderr = (stderr + b.toString()).slice(-MAX_OUTPUT)));
      const guard = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs + 5_000);
      child.on("close", (code) => {
        clearTimeout(guard);
        // coreutils timeout exits 124 when it had to stop the command
        done({ exitCode: code ?? -1, stdout, stderr, timedOut: code === 124 || code === 137 });
      });
    });
  }

  async readFile(id: string, path: string): Promise<Buffer> {
    await this.requireRunning(id);
    const p = this.guestPath(path);
    const r = await this.run(["exec", "-u", USER, this.name(id), "head", "-c", String(MAX_FILE + 1), "--", p]);
    if (r.code !== 0) throw new RuntimeError(r.stderr.trim() || `cannot read ${path}`);
    if (r.stdout.length > MAX_FILE) throw new RuntimeError(`${path} is larger than ${MAX_FILE / 1024 / 1024} MiB`);
    return r.stdout;
  }

  async writeFile(id: string, path: string, data: Buffer): Promise<void> {
    await this.requireRunning(id);
    const p = this.guestPath(path);
    await this.must(
      ["exec", "-i", "-u", USER, this.name(id), "sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", p],
      `write ${path}`,
      { input: data },
    );
  }

  private async x(id: string, args: string[], what: string): Promise<Buffer> {
    await this.requireRunning(id);
    return await this.must(["exec", "-u", USER, "-e", "DISPLAY=:99", this.name(id), ...args], what);
  }

  async screenshot(id: string): Promise<Buffer> {
    return await this.x(id, ["import", "-window", "root", "png:-"], "screenshot");
  }

  async click(id: string, x: number, y: number, button: MouseButton, double: boolean): Promise<void> {
    const b = { left: "1", middle: "2", right: "3" }[button];
    await this.x(id, ["xdotool", "mousemove", "--sync", String(Math.round(x)), String(Math.round(y)), "click", "--repeat", double ? "2" : "1", b], "click");
  }

  async type(id: string, text: string, pressEnter: boolean): Promise<void> {
    if (text) await this.x(id, ["xdotool", "type", "--delay", "12", "--", text], "type");
    if (pressEnter) await this.x(id, ["xdotool", "key", "Return"], "type");
  }

  async key(id: string, combo: string): Promise<void> {
    // accept Playwright-style "Control+Shift+t" as well as xdotool "ctrl+shift+t"
    const xd = combo
      .split("+")
      .map((k) => ({ control: "ctrl", meta: "super", enter: "Return", escape: "Escape", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right" })[k.toLowerCase()] ?? k)
      .join("+");
    await this.x(id, ["xdotool", "key", "--", xd], "key");
  }

  private async context(id: string): Promise<BrowserContext> {
    await this.requireRunning(id);
    let browser = this.browsers.get(id);
    if (!browser || !browser.isConnected()) {
      const port = await this.hostPort(id, 9223);
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 15_000 });
      browser.on("disconnected", () => this.browsers.delete(id));
      this.browsers.set(id, browser);
    }
    const ctx = browser.contexts()[0];
    if (!ctx) throw new RuntimeError("Chrome has no default context");
    return ctx;
  }

  private async dropBrowser(id: string) {
    const b = this.browsers.get(id);
    this.browsers.delete(id);
    // close() on a CDP connection only disconnects; Chrome keeps running
    if (b) await b.close().catch(() => {});
  }

  async browser(id: string, action: BrowserAction): Promise<BrowserResult> {
    return await runBrowserAction(await this.context(id), action);
  }

  async uiTree(id: string, maxDepth: number): Promise<string> {
    return (await this.x(id, ["python3", "/opt/kd/ui-tree.py", String(maxDepth)], "ui tree")).toString();
  }

  async snapshotCreate(id: string, snapId: string): Promise<void> {
    const wasRunning = await this.isRunning(id);
    await this.pause(id);
    try {
      await this.must(
        ["run", "--rm", "-v", `${this.volume(id)}:/src:ro`, "-v", `${SNAP_VOLUME}:/snaps`, "--entrypoint", "sh", this.opts.image,
          "-c", 'mkdir -p "/snaps/$1" && tar -C /src -czf "/snaps/$1/$2.tgz" .', "sh", id, snapId],
        "snapshot",
        { timeoutMs: 600_000 },
      );
    } finally {
      if (wasRunning) await this.start(id);
    }
  }

  async snapshotRestore(id: string, snapId: string): Promise<void> {
    const wasRunning = await this.isRunning(id);
    await this.pause(id);
    await this.must(
      ["run", "--rm", "-v", `${this.volume(id)}:/dst`, "-v", `${SNAP_VOLUME}:/snaps:ro`, "--entrypoint", "sh", this.opts.image,
        "-c", 'test -f "/snaps/$1/$2.tgz" && find /dst -mindepth 1 -delete && tar -C /dst -xzf "/snaps/$1/$2.tgz"', "sh", id, snapId],
      "restore",
      { timeoutMs: 600_000 },
    );
    if (wasRunning) await this.start(id);
  }

  async snapshotDelete(id: string, snapId: string): Promise<void> {
    await this.run(["run", "--rm", "-v", `${SNAP_VOLUME}:/snaps`, "--entrypoint", "rm", this.opts.image, "-f", `/snaps/${id}/${snapId}.tgz`]);
  }

  async liveView(id: string): Promise<LiveView> {
    await this.requireRunning(id);
    return { kind: "vnc", host: "127.0.0.1", port: await this.hostPort(id, 6080) };
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.browsers.keys()].map((id) => this.dropBrowser(id)));
  }
}
