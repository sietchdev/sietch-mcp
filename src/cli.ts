#!/usr/bin/env node
/**
 * sietch: run a persistent desktop for your AI agents on your own machine.
 *   sietch [start]      start the engine and open the console
 *   sietch open         open the console, signed in
 *   sietch token [name] make an API token for an agent
 *   sietch connect      show how to add it to Claude Code, Cursor, Claude Desktop
 *   sietch verify       run a real agent session end to end and report what works
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

// node:sqlite needs Node 22.13+; say so plainly instead of a stack trace
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`sietch needs Node.js 22.13 or newer (you have ${process.versions.node}). Get it at https://nodejs.org`);
  process.exit(1);
}
// node:sqlite still prints an "experimental" warning on some versions: it is noise for users
const emit = process.emitWarning.bind(process);
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  const text = typeof w === "string" ? w : w.message;
  if (/SQLite/i.test(text)) return;
  (emit as (...a: unknown[]) => void)(w, ...rest);
}) as typeof process.emitWarning;
const home = resolve(process.env.SIETCH_HOME ?? join(homedir(), ".sietch"));
const stateFile = join(home, "server.json");
const args = process.argv.slice(2);
const flagCmd = args.find((a) => ["--help", "-h", "--version", "-v"].includes(a));
const cmd = args[0] && !args[0].startsWith("-") ? args.shift()! : flagCmd === "--help" || flagCmd === "-h" ? "help" : flagCmd ? "version" : "start";
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? "") : undefined;
};
const has = (name: string) => args.includes(`--${name}`);

const c = process.stdout.isTTY && !process.env.NO_COLOR
  ? { gold: (s: string) => `\x1b[38;5;179m${s}\x1b[0m`, dim: (s: string) => `\x1b[2m${s}\x1b[0m`, bold: (s: string) => `\x1b[1m${s}\x1b[0m`, red: (s: string) => `\x1b[31m${s}\x1b[0m` }
  : { gold: (s: string) => s, dim: (s: string) => s, bold: (s: string) => s, red: (s: string) => s };

function savedPort(): number {
  try {
    return (JSON.parse(readFileSync(stateFile, "utf8")) as { port: number }).port;
  } catch {
    return 8787;
  }
}

async function running(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Opens the default browser. Returns false when there is none (for example a Linux server). */
function openBrowser(url: string): Promise<boolean> {
  const [bin, argv] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]];
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, argv, { stdio: "ignore", detached: true });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

/** A one-time sign-in link: the key goes to a file only this user can read. */
function loginLink(port: number): string {
  mkdirSync(home, { recursive: true });
  const key = randomBytes(24).toString("base64url");
  writeFileSync(join(home, "login.key"), key, { mode: 0o600 });
  return `http://localhost:${port}/auth/local?key=${key}`;
}

function setEnv(port: number) {
  process.env.PERSONAL = "1";
  process.env.RUNTIME = "local";
  process.env.DATA_DIR = home;
  process.env.PORT = String(port);
  process.env.HOST = "127.0.0.1";
  process.env.PUBLIC_URL = `http://localhost:${port}`;
  process.env.ALLOW_SIGNUP = "0";
  if (has("headed")) process.env.LOCAL_HEADED = "1";
  if (has("allow-shell")) process.env.LOCAL_ALLOW_SHELL = "1";
  if (opt("chrome")) process.env.LOCAL_CHROME_PATH = opt("chrome");
}

async function ownerToken(label: string): Promise<string> {
  setEnv(savedPort());
  const { loadConfig } = await import("./config.js");
  const { openStore } = await import("./boot.js");
  const { personalOwner } = await import("./serve.js");
  const cfg = loadConfig();
  mkdirSync(home, { recursive: true });
  const store = openStore(cfg);
  try {
    return store.issueToken(personalOwner(cfg, store), label);
  } finally {
    store.close();
  }
}

function connectText(port: number, token: string) {
  const url = `http://localhost:${port}/mcp`;
  return [
    c.bold("Claude Code"),
    `  claude mcp add --transport http sietch ${url} --header "Authorization: Bearer ${token}"`,
    "",
    c.bold("Cursor") + c.dim("  (~/.cursor/mcp.json)"),
    `  { "mcpServers": { "sietch": { "url": "${url}", "headers": { "Authorization": "Bearer ${token}" } } } }`,
    "",
    c.bold("Claude Desktop") + c.dim("  (Settings → Developer → Edit config)"),
    `  { "mcpServers": { "sietch": { "command": "npx", "args": ["-y", "mcp-remote", "${url}", "--header", "Authorization: Bearer ${token}"] } } }`,
    "",
    c.dim("Keep the token private: it controls your desktop. Revoke it in the console any time."),
  ].join("\n");
}

async function start() {
  const port = Number(opt("port") ?? process.env.SIETCH_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`bad --port`);
  if (await running(port)) {
    const link = loginLink(port);
    if (await openBrowser(link)) console.log(`${c.gold("●")} Sietch is already running on port ${port}. Opened the console.`);
    else console.log(`${c.gold("●")} Sietch is already running on port ${port}. Open this link once to sign in:\n  ${link}`);
    return;
  }
  setEnv(port);
  mkdirSync(home, { recursive: true });
  const { loadConfig } = await import("./config.js");
  const { serve } = await import("./serve.js");
  let srv: Awaited<ReturnType<typeof serve>>;
  try {
    srv = await serve(loadConfig(), () => {});
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "EADDRINUSE") throw new Error(`port ${port} is taken by another program. Try: sietch --port ${port + 1}`);
    throw e;
  }
  writeFileSync(stateFile, JSON.stringify({ port, pid: process.pid }, null, 2));
  const link = loginLink(port);
  console.log("");
  console.log(`  ${c.gold("◆")} ${c.bold("Sietch")} ${c.dim(VERSION)}  ·  a desktop for your agents, on this machine`);
  console.log("");
  console.log(`  Console   ${c.gold(`http://localhost:${port}/console`)}`);
  console.log(`  MCP       ${c.gold(`http://localhost:${port}/mcp`)}`);
  console.log(`  Data      ${c.dim(home)}`);
  console.log("");
  console.log(`  ${c.dim("Connect an agent:")} sietch connect     ${c.dim("Sign in again:")} sietch open`);
  console.log(`  ${c.dim("Stop with Ctrl+C. Only this computer can reach it.")}`);
  console.log("");
  if (has("no-open") || !(await openBrowser(link))) console.log(`  Sign-in link (one use): ${link}\n`);

  const onSignal = () => {
    console.log(c.dim("\n  stopping…"));
    void srv.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
}

async function main() {
  if (cmd === "start") return start();
  if (cmd === "open") {
    const port = savedPort();
    if (!(await running(port))) {
      console.log(`Sietch is not running. Start it with: ${c.gold("sietch")}`);
      process.exitCode = 1;
      return;
    }
    const link = loginLink(port);
    const opened = await openBrowser(link);
    console.log(`${opened ? "Opened the console. If no browser appeared, open" : "Open"} this link once to sign in:\n  ${link}`);
    return;
  }
  if (cmd === "token") {
    const token = await ownerToken((args[0] ?? "cli").slice(0, 60));
    console.log(token);
    return;
  }
  if (cmd === "connect") {
    const token = await ownerToken(opt("name") ?? "agent");
    console.log(`\nA new token was made for this. Paste one of these into your agent:\n`);
    console.log(connectText(savedPort(), token));
    console.log("");
    return;
  }
  if (cmd === "verify") {
    const { verify } = await import("./verify.js");
    console.log("");
    console.log(`  ${c.gold("◆")} ${c.bold("Sietch verify")} ${c.dim(VERSION)}  ·  a real agent session, end to end`);
    console.log(`  ${c.dim("Throwaway engine, real Chrome, a real MCP client over HTTP. Nothing is kept.")}`);
    console.log("");
    const r = await verify({
      chromePath: opt("chrome"),
      headed: has("headed"),
      log: (k) => console.log(`  ${k.ok ? c.gold("✓") : c.red("✗")} ${k.name}  ${c.dim(`${k.detail} · ${k.ms} ms`)}`),
    });
    const passed = r.checks.filter((k) => k.ok).length;
    console.log("");
    console.log(`  ${r.ok ? c.gold("PASS") : c.red("FAIL")}  ${passed}/${r.checks.length} checks in ${(r.ms / 1000).toFixed(1)} s on ${process.platform}, Node ${process.versions.node}`);
    console.log("");
    if (has("json")) console.log(JSON.stringify({ version: VERSION, platform: process.platform, node: process.versions.node, ...r }, null, 2));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd === "version") return void console.log(VERSION);
  console.log(`sietch ${VERSION}

  sietch [start] [--port 8787] [--no-open] [--headed] [--allow-shell] [--chrome <path>]
      Start the engine and open the console. --headed shows the agent's browser window;
      --allow-shell lets agents run commands on this computer (off by default).
  sietch open              Open the console, signed in
  sietch token [name]      Make an API token for an agent
  sietch connect [--name]  Show how to add Sietch to Claude Code, Cursor, Claude Desktop
  sietch verify [--headed] Run a real agent session end to end: sign in, pause, resume,
                           takeover, audit. Throwaway data; prints PASS or FAIL.

  Data lives in ${home} (set SIETCH_HOME to move it).`);
}

main().catch((e: Error) => {
  console.error(c.red(`sietch: ${e.message}`));
  process.exit(1);
});
