import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { GateError, redact, type CallSpec, type Engine } from "../engine/engine.js";
import { RuntimeError, type BrowserAction } from "../runtime/types.js";
import type { User } from "../store.js";

const READ: CallSpec = { mutates: false, needsMachine: true, metered: true };
const WRITE: CallSpec = { mutates: true, needsMachine: true, metered: true };

function text(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

function image(png: Buffer, caption?: string): CallToolResult {
  const content: CallToolResult["content"] = [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }];
  if (caption) content.push({ type: "text", text: caption });
  return { content };
}

function failure(e: unknown): CallToolResult {
  const known = e instanceof GateError || e instanceof RuntimeError;
  const message = known ? (e as Error).message : `Unexpected error: ${(e as Error)?.message ?? String(e)}`;
  return { isError: true, content: [{ type: "text", text: message }] };
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    return failure(e);
  }
}

const INSTRUCTIONS = `This server gives you one persistent Linux desktop with a signed-in browser.
Files under the home directory and the browser profile survive pauses; running processes and open tabs do not.
The desktop pauses itself when idle and resumes on the next tool that needs it.
A person can watch the screen and take control at any time. While they hold control, tools that change the desktop fail with a message saying so: wait, then retry.
When you hit 2FA, a captcha, SSO, a push approval or a passkey, call request_human and poll check_human_status. Do not guess codes.
Prefer desktop_browser for web pages; use desktop_screenshot plus desktop_click/desktop_type for anything else.`;

/** Builds an MCP server bound to one authenticated user. */
export function buildMcpServer(engine: Engine, user: User): McpServer {
  const server = new McpServer({ name: "sietch-mcp", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "desktop_status",
    {
      description: "Status of your desktop: running or paused, quota left today, whether a person holds control, open help requests. Does not start the desktop and does not count against the quota.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => guard(async () => text(await engine.status(user))),
  );

  server.registerTool(
    "desktop_screenshot",
    {
      description: "PNG of the whole screen.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      guard(async () => {
        const png = await engine.call(user, "agent", "desktop_screenshot", {}, READ, (d) => engine.runtime.screenshot(d.id));
        return image(png);
      }),
  );

  server.registerTool(
    "desktop_click",
    {
      description: "Move the pointer to screen coordinates (pixels, from a screenshot) and click.",
      inputSchema: {
        x: z.number().int().min(0).max(10000),
        y: z.number().int().min(0).max(10000),
        button: z.enum(["left", "right", "middle"]).default("left"),
        double: z.boolean().default(false),
      },
    },
    async ({ x, y, button, double }) =>
      guard(async () => {
        await engine.call(user, "agent", "desktop_click", { x, y, button, double }, WRITE, (d) => engine.runtime.click(d.id, x, y, button, double));
        return text(`clicked ${button}${double ? " twice" : ""} at ${x},${y}`);
      }),
  );

  server.registerTool(
    "desktop_type",
    {
      description: "Type text into the focused window, or press a key combination such as Control+L. Typed text is not written to the audit log in full.",
      inputSchema: {
        text: z.string().max(5000).optional().describe("Text to type."),
        key: z.string().max(60).optional().describe("A key or combination instead of text, e.g. Enter, Escape, Control+L."),
        pressEnter: z.boolean().default(false),
        secret: z.boolean().default(false).describe("Set for passwords: the audit log keeps only the length."),
      },
    },
    async ({ text: t, key, pressEnter, secret }) =>
      guard(async () => {
        if (!t && !key) throw new GateError("give text or key", "invalid");
        const args = redact({ text: t === undefined ? undefined : secret ? `[${t.length} chars]` : t, key, pressEnter });
        await engine.call(user, "agent", "desktop_type", args, WRITE, async (d) => {
          if (t) await engine.runtime.type(d.id, t, false);
          if (key) await engine.runtime.key(d.id, key);
          if (pressEnter) await engine.runtime.key(d.id, "Enter");
        });
        return text("done");
      }),
  );

  server.registerTool(
    "desktop_shell",
    {
      description: "Run a shell command on the desktop (bash, in the home directory unless cwd is given). Output is cut to the last 64 KiB of each stream.",
      inputSchema: {
        command: z.string().min(1).max(10000),
        cwd: z.string().max(1000).optional(),
        timeoutSeconds: z.number().int().min(1).max(600).default(60),
      },
    },
    async ({ command, cwd, timeoutSeconds }) =>
      guard(async () => {
        const r = await engine.call(
          user, "agent", "desktop_shell", redact({ command, cwd, timeoutSeconds }), WRITE,
          (d) => engine.runtime.exec(d.id, command, { timeoutMs: timeoutSeconds * 1000, cwd }),
          (r) => `exit ${r.exitCode}${r.timedOut ? " (timed out)" : ""}`,
        );
        return { ...text(r), isError: r.exitCode !== 0 };
      }),
  );

  server.registerTool(
    "desktop_file",
    {
      description: "Read or write a file. Relative paths and ~ are in the home directory. Text is UTF-8; set base64 for binary content.",
      inputSchema: {
        op: z.enum(["read", "write"]),
        path: z.string().min(1).max(1000),
        content: z.string().max(20_000_000).optional().describe("For write."),
        base64: z.boolean().default(false),
        maxChars: z.number().int().min(1).max(500_000).default(50_000).describe("For read: cut text after this many characters."),
      },
    },
    async ({ op, path, content, base64, maxChars }) =>
      guard(async () => {
        if (op === "read") {
          const buf = await engine.call(user, "agent", "desktop_file.read", { path }, READ, (d) => engine.runtime.readFile(d.id, path), (b) => `${b.length} bytes`);
          if (base64) return text({ path, bytes: buf.length, base64: buf.toString("base64") });
          const s = buf.toString("utf8");
          return text(s.length > maxChars ? `${s.slice(0, maxChars)}\n… (${s.length - maxChars} more characters)` : s);
        }
        if (content === undefined) throw new GateError("write needs content", "invalid");
        const data = base64 ? Buffer.from(content, "base64") : Buffer.from(content, "utf8");
        await engine.call(user, "agent", "desktop_file.write", { path, bytes: data.length }, WRITE, (d) => engine.runtime.writeFile(d.id, path, data));
        return text(`wrote ${data.length} bytes to ${path}`);
      }),
  );

  server.registerTool(
    "desktop_browser",
    {
      description:
        "Drive the desktop's persistent browser (cookies and logins survive pauses). Actions: tabs, open {url}, goto {url, tab?}, click {selector}, fill {selector, value}, press {key}, read {tab?} (text plus an accessibility outline), screenshot {tab?, fullPage?}, back, close {tab}. Selectors are Playwright selectors, e.g. text=Sign in, role=button[name=\"Save\"], #email. tab is the index from tabs; default is the last tab.",
      inputSchema: {
        action: z.enum(["tabs", "open", "goto", "click", "fill", "press", "read", "screenshot", "back", "close"]),
        url: z.string().max(4000).optional(),
        selector: z.string().max(1000).optional(),
        value: z.string().max(10000).optional(),
        key: z.string().max(60).optional(),
        tab: z.number().int().min(0).optional(),
        fullPage: z.boolean().optional(),
        maxChars: z.number().int().min(100).max(100_000).optional(),
      },
    },
    async (a) =>
      guard(async () => {
        const need = (v: string | undefined, name: string) => {
          if (v === undefined || v === "") throw new GateError(`${a.action} needs ${name}`, "invalid");
          return v;
        };
        let action: BrowserAction;
        switch (a.action) {
          case "tabs": action = { op: "tabs" }; break;
          case "open": action = { op: "open", url: need(a.url, "url") }; break;
          case "goto": action = { op: "goto", url: need(a.url, "url"), tab: a.tab }; break;
          case "click": action = { op: "click", selector: need(a.selector, "selector"), tab: a.tab }; break;
          case "fill": action = { op: "fill", selector: need(a.selector, "selector"), value: a.value ?? "", tab: a.tab }; break;
          case "press": action = { op: "press", key: need(a.key, "key"), tab: a.tab }; break;
          case "read": action = { op: "read", tab: a.tab, maxChars: a.maxChars }; break;
          case "screenshot": action = { op: "screenshot", tab: a.tab, fullPage: a.fullPage }; break;
          case "back": action = { op: "back", tab: a.tab }; break;
          case "close": action = { op: "close", tab: a.tab ?? 0 }; break;
        }
        const readOnly = a.action === "tabs" || a.action === "read" || a.action === "screenshot";
        // fill values may be passwords: the audit log keeps only their length
        const logged = redact({ url: a.url, selector: a.selector, value: a.value === undefined ? undefined : `[${a.value.length} chars]`, key: a.key, tab: a.tab });
        const r = await engine.call(user, "agent", `desktop_browser.${a.action}`, logged, readOnly ? READ : WRITE, (d) => engine.runtime.browser(d.id, action));
        if (r.op === "screenshot") return image(r.png, `${r.tab.title} — ${r.tab.url}`);
        return text(r);
      }),
  );

  server.registerTool(
    "desktop_ui",
    {
      description: "Accessibility tree of what is on screen (roles, names, states), for finding things to click without guessing coordinates.",
      inputSchema: { maxDepth: z.number().int().min(1).max(40).default(12) },
      annotations: { readOnlyHint: true },
    },
    async ({ maxDepth }) =>
      guard(async () => text(await engine.call(user, "agent", "desktop_ui", { maxDepth }, READ, (d) => engine.runtime.uiTree(d.id, maxDepth)))),
  );

  server.registerTool(
    "desktop_snapshot",
    {
      description: "Checkpoints of the whole desktop disk. list, create {name}, restore {id} (replaces the current disk), delete {id}. Take one before risky changes.",
      inputSchema: {
        op: z.enum(["list", "create", "restore", "delete"]),
        name: z.string().min(1).max(80).optional(),
        id: z.string().max(40).optional(),
      },
    },
    async ({ op, name, id }) =>
      guard(async () => {
        switch (op) {
          case "list":
            return text(engine.listSnapshots(user));
          case "create":
            return text(await engine.createSnapshot(user, "agent", name ?? `snapshot ${new Date().toISOString()}`));
          case "restore":
            if (!id) throw new GateError("restore needs id", "invalid");
            await engine.restoreSnapshot(user, "agent", id);
            return text(`restored ${id}`);
          case "delete":
            if (!id) throw new GateError("delete needs id", "invalid");
            await engine.deleteSnapshot(user, "agent", id);
            return text(`deleted ${id}`);
        }
      }),
  );

  server.registerTool(
    "desktop_pause",
    {
      description: "Pause the desktop now. Files and the browser profile are kept; processes and tabs end. The next tool that needs the machine resumes it.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        await engine.pause(user, "agent");
        return text("paused");
      }),
  );

  server.registerTool(
    "request_human",
    {
      description: "Ask the person to finish something you must not do yourself: 2FA, a captcha, SSO, a push approval, a passkey. They see your message in the viewer. Then poll check_human_status.",
      inputSchema: {
        kind: z.enum(["2fa", "captcha", "sso", "push", "passkey", "other"]),
        message: z.string().min(1).max(500).describe("What the person should do, and on which page."),
      },
    },
    async ({ kind, message }) =>
      guard(async () => {
        const h = engine.requestHelp(user, kind, message);
        return text({ id: h.id, status: h.status, expiresAt: new Date(h.expiresAt).toISOString() });
      }),
  );

  server.registerTool(
    "check_human_status",
    {
      description: "Status of one help request: pending, resolved, declined or expired. Poll every few seconds while pending.",
      inputSchema: { id: z.string().max(40) },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) =>
      guard(async () => {
        const h = engine.helpStatus(user, id);
        return text({ id: h.id, status: h.status, note: h.note });
      }),
  );

  server.registerTool(
    "submit_code",
    {
      description: "Type a one-time code the person gave you into the focused field, for one pending help request. The code is not written to the audit log.",
      inputSchema: {
        id: z.string().max(40),
        code: z.string().min(4).max(12),
        pressEnter: z.boolean().default(true),
      },
    },
    async ({ id, code, pressEnter }) =>
      guard(async () => {
        const h = await engine.submitCode(user, id, code, pressEnter);
        return text({ id: h.id, status: h.status });
      }),
  );

  return server;
}
