/**
 * A runtime owns the machines. The engine never talks to Docker, a VM API or
 * a browser directly: it calls these methods with a desktop id.
 *
 * Contract every runtime keeps:
 * - `start` is idempotent and keeps whatever is on the desktop's disk.
 * - `pause` stops the machine but keeps the disk (files, browser profile).
 *   Processes, open tabs and memory are gone after a pause.
 * - `destroy` removes the disk and every snapshot.
 * - Paths given to file methods are relative to the desktop's home directory,
 *   or absolute inside the guest. A runtime must refuse paths that escape the
 *   guest (the local runtime refuses anything outside the desktop's home).
 */
export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type MouseButton = "left" | "right" | "middle";

export type LiveView =
  | { kind: "vnc"; host: string; port: number } // a websockify endpoint the server proxies
  | { kind: "frames" }; // no VNC; the viewer polls screenshots

export type BrowserAction =
  | { op: "tabs" }
  | { op: "open"; url: string }
  | { op: "goto"; url: string; tab?: number }
  | { op: "click"; selector: string; tab?: number }
  | { op: "fill"; selector: string; value: string; tab?: number }
  | { op: "press"; key: string; tab?: number }
  | { op: "read"; tab?: number; maxChars?: number }
  | { op: "screenshot"; tab?: number; fullPage?: boolean }
  | { op: "back"; tab?: number }
  | { op: "close"; tab: number };

export interface TabInfo { index: number; url: string; title: string }

export type BrowserResult =
  | { op: "tabs"; tabs: TabInfo[] }
  | { op: "read"; tab: TabInfo; text: string; outline: string; truncated: boolean }
  | { op: "screenshot"; tab: TabInfo; png: Buffer }
  | { op: "ok"; tab?: TabInfo; tabs?: TabInfo[] };

export interface DesktopRuntime {
  readonly kind: string;
  /** Short human-readable facts about the machine, shown by desktop_status. */
  describe(): { cpus?: number; memoryMiB?: number; diskGiB?: number; home: string; display?: string; isolated: boolean };

  start(id: string): Promise<void>;
  pause(id: string): Promise<void>;
  destroy(id: string): Promise<void>;
  isRunning(id: string): Promise<boolean>;

  exec(id: string, command: string, opts: { timeoutMs: number; cwd?: string }): Promise<ExecResult>;
  readFile(id: string, path: string): Promise<Buffer>;
  writeFile(id: string, path: string, data: Buffer): Promise<void>;

  screenshot(id: string): Promise<Buffer>;
  click(id: string, x: number, y: number, button: MouseButton, double: boolean): Promise<void>;
  type(id: string, text: string, pressEnter: boolean): Promise<void>;
  key(id: string, combo: string): Promise<void>;

  browser(id: string, action: BrowserAction): Promise<BrowserResult>;
  /** Accessibility tree of the windows on screen, as indented text. */
  uiTree(id: string, maxDepth: number): Promise<string>;

  snapshotCreate(id: string, snapId: string): Promise<void>;
  snapshotRestore(id: string, snapId: string): Promise<void>;
  snapshotDelete(id: string, snapId: string): Promise<void>;

  liveView(id: string): Promise<LiveView>;
  /** Release everything this process holds (browsers, connections). Machines keep running. */
  shutdown(): Promise<void>;
}

export class RuntimeError extends Error {
  constructor(message: string, readonly code: "not_running" | "bad_path" | "not_supported" | "failed" = "failed") {
    super(message);
    this.name = "RuntimeError";
  }
}
