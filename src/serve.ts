import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import { makeAuth, makeEngine, makePlans, makeRuntime, openStore } from "./boot.js";
import { createApp } from "./http/server.js";
import type { Store } from "./store.js";

/** Personal mode has exactly one account, created on first start. Its id lives in owner.json. */
export function personalOwner(cfg: Config, store: Store): string {
  const file = join(cfg.dataDir, "owner.json");
  if (existsSync(file)) {
    const id = (JSON.parse(readFileSync(file, "utf8")) as { userId?: string }).userId;
    if (id && store.getUser(id)) return id;
  }
  const user = store.createUser("me");
  writeFileSync(file, JSON.stringify({ userId: user.id }, null, 2), { mode: 0o600 });
  return user.id;
}

export const loginKeyFile = (cfg: Config) => join(cfg.dataDir, "login.key");

/** Starts the engine and its HTTP server. Resolves once listening. */
export async function serve(cfg: Config, log: (line: string) => void = console.log) {
  const store = openStore(cfg);
  const runtime = makeRuntime(cfg);
  const plans = makePlans(store);
  const engine = makeEngine(cfg, store, runtime, plans);
  const ownerId = cfg.personal ? personalOwner(cfg, store) : undefined;
  const auth = {
    ...makeAuth(cfg, store),
    ...(ownerId ? { allowSignup: false, personal: { keyFile: loginKeyFile(cfg), userId: ownerId } } : {}),
  };
  const pruner = setInterval(() => auth.store.prune(), 10 * 60_000);
  pruner.unref();

  await engine.reconcile();
  engine.startSweeper();
  plans.start();

  const { server, close } = createApp(engine, store, {
    publicUrl: cfg.publicUrl,
    secureCookies: cfg.publicUrl.startsWith("https://"),
    auth,
    plans,
    trustProxy: cfg.trustProxy,
    localOnly: cfg.host === "127.0.0.1" || cfg.host === "localhost",
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, cfg.host, () => resolve());
  });
  if (!cfg.personal) {
    log(`desk engine · runtime=${runtime.kind} · ${cfg.publicUrl}`);
    log(`  MCP endpoint  ${cfg.publicUrl}/mcp   (Authorization: Bearer <token>)`);
    log(`  console       ${cfg.publicUrl}/console`);
    log(`  sign-in mail  ${cfg.mailWebhookUrl ? "webhook" : "printed here (set MAIL_WEBHOOK_URL for real email)"} · sign-up ${cfg.allowSignup ? "open" : "closed"}`);
    if (runtime.kind === "local") log(`  note: local runtime has no isolation; desktop_shell is ${cfg.localAllowShell ? "ON (runs on this machine)" : "off"}`);
  }

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(pruner);
    engine.stopSweeper();
    await close().catch(() => {});
    // the local runtime's desktops live in this process; pause them so their state is flushed
    if (runtime.kind === "local") {
      for (const d of store.runningDesktops()) {
        await runtime.pause(d.id).catch(() => {});
        store.setDesktopStatus(d.id, "paused");
      }
    }
    await runtime.shutdown().catch(() => {});
    store.close();
  };
  return { store, ownerId, stop };
}
