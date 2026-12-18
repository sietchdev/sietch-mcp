/**
 * `sietch verify`: an end-to-end check anyone can run. It starts a throwaway engine, connects a real
 * MCP client over HTTP, and has it work like an agent: sign in to a site, save a file, pause the
 * desktop, come back, and find the login and the file still there. Then a person takes control and
 * the agent is refused until control is given back. Nothing here is simulated: real Chrome, real
 * MCP, real HTTP. It leaves nothing behind.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** A site with a sign-in form that sets a cookie, and says whether the cookie is still there. */
const SITE = `<!doctype html><meta charset="utf-8"><title>Verify site</title>
<form id="f"><label>User <input id="u"></label><button type="submit">Sign in</button></form>
<p id="out"></p><p id="who"></p>
<script>
document.getElementById("f").onsubmit = (e) => { e.preventDefault(); document.cookie = "session=" + encodeURIComponent(document.getElementById("u").value) + "; max-age=86400; path=/"; document.getElementById("out").textContent = "Welcome, " + document.getElementById("u").value; };
const m = document.cookie.match(/session=([^;]+)/);
document.getElementById("who").textContent = m ? "still signed in as " + decodeURIComponent(m[1]) : "signed out";
</script>`;

export interface Check { name: string; ok: boolean; ms: number; detail: string }

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

type ToolResult = { content?: { type: string; text?: string }[]; isError?: boolean };
const textOf = (r: unknown) => ((r as ToolResult).content ?? []).map((c) => c.text ?? "").join("\n");

export async function verify(opts: { chromePath?: string; headed?: boolean; log?: (c: Check) => void } = {}) {
  const home = mkdtempSync(join(tmpdir(), "sietch-verify-"));
  const checks: Check[] = [];
  const started = Date.now();
  let site: Server | undefined;
  let stop: (() => Promise<void>) | undefined;
  let client: Client | undefined;

  const step = async (name: string, fn: () => Promise<string>) => {
    const t = Date.now();
    let c: Check;
    try {
      c = { name, ok: true, ms: Date.now() - t, detail: await fn() };
      c.ms = Date.now() - t;
    } catch (e) {
      c = { name, ok: false, ms: Date.now() - t, detail: (e as Error).message };
    }
    checks.push(c);
    opts.log?.(c);
    return c.ok;
  };
  const expectIn = (haystack: string, needle: string) => {
    if (!haystack.includes(needle)) throw new Error(`expected "${needle}", got: ${haystack.slice(0, 160)}`);
  };

  try {
    // the site the agent signs in to
    site = createServer((_q, s) => s.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(SITE));
    await new Promise<void>((r) => site!.listen(0, "127.0.0.1", () => r()));
    const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;

    // a throwaway engine, set up the way `sietch start` sets up the real one
    const port = await freePort();
    Object.assign(process.env, {
      PERSONAL: "1", RUNTIME: "local", DATA_DIR: home, PORT: String(port), HOST: "127.0.0.1",
      PUBLIC_URL: `http://localhost:${port}`, ALLOW_SIGNUP: "0", LOCAL_ALLOW_SHELL: "0",
      LOCAL_HEADED: opts.headed ? "1" : "0",
      ...(opts.chromePath ? { LOCAL_CHROME_PATH: opts.chromePath } : {}),
    });
    const { loadConfig } = await import("./config.js");
    const { serve } = await import("./serve.js");
    const srv = await serve(loadConfig(), () => {});
    stop = srv.stop;
    const token = srv.store.issueToken(srv.ownerId!, "verify");
    const base = `http://127.0.0.1:${port}`;
    const rest = async (path: string, body?: unknown) => {
      const r = await fetch(base + "/api" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`${path} answered ${r.status}`);
      return r.json() as Promise<any>;
    };

    client = new Client({ name: "sietch-verify", version: "1" });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client!.callTool({ name, arguments: args })) as ToolResult;
      if (r.isError) throw new Error(textOf(r));
      return textOf(r);
    };

    const go = await step("An MCP client connects and lists the desktop tools", async () => {
      await client!.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      const { tools } = await client!.listTools();
      for (const t of ["desktop_browser", "desktop_file", "desktop_pause", "desktop_screenshot", "request_human"]) {
        if (!tools.some((x) => x.name === t)) throw new Error(`missing tool ${t}`);
      }
      return `${tools.length} tools over HTTP`;
    });
    if (!go) return { ok: false, checks, ms: Date.now() - started };

    await step("The agent opens a real browser and signs in to a site", async () => {
      await call("desktop_browser", { action: "goto", url: siteUrl });
      await call("desktop_browser", { action: "fill", selector: "#u", value: "ana" });
      await call("desktop_browser", { action: "click", selector: "text=Sign in" });
      const page = await call("desktop_browser", { action: "read" });
      expectIn(page, "Welcome, ana");
      return "signed in as ana";
    });

    await step("The agent saves a file on the desktop", async () => {
      await call("desktop_file", { op: "write", path: "notes/verify.md", content: "- left off at step 3" });
      return "~/notes/verify.md";
    });

    await step("The desktop pauses: browser and processes stop", async () => {
      await call("desktop_pause");
      const s = JSON.parse(await call("desktop_status"));
      if (s.status === "running") throw new Error("still running after pause");
      return `status ${s.status}`;
    });

    await step("It wakes on the next call, still signed in", async () => {
      await call("desktop_browser", { action: "goto", url: siteUrl });
      const page = await call("desktop_browser", { action: "read" });
      expectIn(page, "still signed in as ana");
      return "cookie kept across the restart";
    });

    await step("The file is still there", async () => {
      const body = await call("desktop_file", { op: "read", path: "~/notes/verify.md" });
      expectIn(body, "left off at step 3");
      return "same content";
    });

    await step("A person takes control and the agent is refused", async () => {
      await rest("/takeover", { hold: true });
      try {
        await call("desktop_browser", { action: "goto", url: siteUrl });
      } catch (e) {
        expectIn((e as Error).message.toLowerCase(), "control");
        return "agent call refused while the person holds control";
      }
      throw new Error("the agent was not stopped");
    });

    await step("Control goes back and the agent continues", async () => {
      await rest("/takeover", { hold: false });
      await call("desktop_browser", { action: "goto", url: siteUrl });
      return "agent call accepted again";
    });

    await step("Every action is on the audit trail", async () => {
      const rows = (await rest("/audit?limit=200")) as { action: string; actor: string; ok: boolean }[];
      for (const a of ["desktop_browser.fill", "desktop_file.write", "desktop.pause", "desktop.resume", "human.takeover", "human.release"]) {
        if (!rows.some((r) => r.action.startsWith(a))) throw new Error(`no audit row for ${a}`);
      }
      const refused = rows.filter((r) => r.actor === "agent" && !r.ok).length;
      return `${rows.length} rows, ${refused} refused call${refused === 1 ? "" : "s"} recorded`;
    });
  } finally {
    await client?.close().catch(() => {});
    await stop?.().catch(() => {});
    site?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  return { ok: checks.every((c) => c.ok), checks, ms: Date.now() - started };
}
