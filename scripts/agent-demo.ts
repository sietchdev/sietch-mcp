// A small agent that drives a desktop over MCP, start to finish: open a site, read it, save notes,
// take a screenshot, then ask the person for help and wait for their answer in the console.
// Usage: SIETCH_TOKEN=kd_... pnpm tsx scripts/agent-demo.ts [url]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = process.env.SIETCH_URL ?? "http://localhost:8787";
const token = process.env.SIETCH_TOKEN;
if (!token) {
  console.error("set SIETCH_TOKEN to an API token (create one in the console)");
  process.exit(1);
}
const target = process.argv[2] ?? "https://example.com";

const client = new Client({ name: "agent-demo", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
  const out = r.content.map((c) => (c.type === "text" ? c.text : `[${c.type} ${c.data?.length ?? 0} b64 chars]`)).join("\n");
  console.log(`${r.isError ? "✗" : "✓"} ${name} ${JSON.stringify(args).slice(0, 90)}\n  ${out.slice(0, 240).replace(/\n/g, "\n  ")}`);
  if (r.isError) throw new Error(out);
  return out;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const tools = await client.listTools();
console.log(`connected: ${tools.tools.length} tools`);
await call("desktop_status");
await call("desktop_browser", { action: "open", url: target });
await sleep(1500);
const page = await call("desktop_browser", { action: "read", maxChars: 1500 });
await call("desktop_file", { op: "write", path: "notes/visit.md", content: `# Visited ${target}\n\n${new Date().toISOString()}\n\n${page.slice(0, 600)}\n` });
await call("desktop_file", { op: "read", path: "notes/visit.md", maxChars: 200 });
await call("desktop_screenshot");
await call("desktop_browser", { action: "tabs" });

if (!process.env.SKIP_HELP) {
  const help = JSON.parse(await call("request_human", { kind: "other", message: `Demo: I opened ${target} and saved notes/visit.md. Click Done in the console to let me finish.` }));
  for (let i = 0; i < 120; i++) {
    const s = JSON.parse(await call("check_human_status", { id: help.id }));
    if (s.status !== "pending") break;
    await sleep(3000);
  }
}
await call("desktop_status");
await client.close();
console.log("done");
