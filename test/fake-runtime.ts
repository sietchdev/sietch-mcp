import { RuntimeError, type BrowserAction, type BrowserResult, type DesktopRuntime, type ExecResult, type LiveView, type MouseButton } from "../src/runtime/types.js";

/** In-memory runtime that records what it was asked to do. */
export class FakeRuntime implements DesktopRuntime {
  readonly kind = "fake";
  running = new Set<string>();
  files = new Map<string, Map<string, Buffer>>();
  snaps = new Map<string, Map<string, Buffer>>();
  typed: string[] = [];
  calls: string[] = [];
  active = 0;
  maxActive = 0;
  delayMs = 0;
  startFails = false;

  describe() { return { home: "/home/agent", isolated: true }; }

  private async busy<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
    this.calls.push(name);
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      return await fn();
    } finally {
      this.active--;
    }
  }
  private need(id: string) { if (!this.running.has(id)) throw new RuntimeError("desktop is not running", "not_running"); }
  private fs(id: string) { let m = this.files.get(id); if (!m) this.files.set(id, (m = new Map())); return m; }

  async start(id: string) { await this.busy("start", () => { if (this.startFails) throw new RuntimeError("boom"); this.running.add(id); }); }
  async pause(id: string) { await this.busy("pause", () => { this.running.delete(id); }); }
  async destroy(id: string) { this.running.delete(id); this.files.delete(id); }
  async isRunning(id: string) { return this.running.has(id); }
  async exec(id: string, command: string): Promise<ExecResult> { return this.busy("exec", () => { this.need(id); return { exitCode: 0, stdout: `ran: ${command}`, stderr: "", timedOut: false }; }); }
  async readFile(id: string, path: string) { return this.busy("readFile", () => { this.need(id); const b = this.fs(id).get(path); if (!b) throw new RuntimeError(`no such file: ${path}`); return b; }); }
  async writeFile(id: string, path: string, data: Buffer) { await this.busy("writeFile", () => { this.need(id); this.fs(id).set(path, data); }); }
  async screenshot(id: string) { return this.busy("screenshot", () => { this.need(id); return Buffer.from([0x89, 0x50, 0x4e, 0x47]); }); }
  async click(id: string, _x: number, _y: number, _b: MouseButton) { await this.busy("click", () => this.need(id)); }
  async type(id: string, text: string) { await this.busy("type", () => { this.need(id); this.typed.push(text); }); }
  async key(id: string, combo: string) { await this.busy("key", () => { this.need(id); this.typed.push(`<${combo}>`); }); }
  async browser(id: string, _a: BrowserAction): Promise<BrowserResult> { return this.busy("browser", () => { this.need(id); return { op: "tabs", tabs: [] } as BrowserResult; }); }
  async uiTree(id: string) { return this.busy("uiTree", () => { this.need(id); return "window"; }); }
  async snapshotCreate(id: string, snapId: string) { this.snaps.set(snapId, new Map(this.fs(id))); }
  async snapshotRestore(id: string, snapId: string) { this.files.set(id, new Map(this.snaps.get(snapId))); }
  async snapshotDelete(_id: string, snapId: string) { this.snaps.delete(snapId); }
  async liveView(): Promise<LiveView> { return { kind: "frames" }; }
  async shutdown() {}
}
