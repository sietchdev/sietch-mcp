import { join } from "node:path";
import type { Config } from "./config.js";
import { Engine } from "./engine/engine.js";
import { DockerRuntime } from "./runtime/docker.js";
import { LocalRuntime } from "./runtime/local.js";
import type { DesktopRuntime } from "./runtime/types.js";
import { Store } from "./store.js";
import { ConsoleMailer, WebhookMailer, type Mailer } from "./auth/mailer.js";
import { DeskOAuthProvider } from "./auth/provider.js";
import { AuthStore } from "./auth/store.js";
import { loadHolderConfig } from "./holder.js";
import { Plans } from "./plans.js";

export function makeAuth(cfg: Config, store: Store, mailer?: Mailer) {
  const authStore = new AuthStore(store);
  return {
    store: authStore,
    provider: new DeskOAuthProvider(store, authStore, `${cfg.publicUrl}/mcp`),
    mailer: mailer ?? (cfg.mailWebhookUrl ? new WebhookMailer(cfg.mailWebhookUrl, cfg.mailWebhookSecret) : new ConsoleMailer()),
    allowSignup: cfg.allowSignup,
  };
}

export function openStore(cfg: Config): Store {
  return new Store(join(cfg.dataDir, "desk.db"));
}

export function makeRuntime(cfg: Config): DesktopRuntime {
  if (cfg.runtime === "docker") return new DockerRuntime({ image: cfg.dockerImage, cpus: 2, memoryMiB: 1536 });
  return new LocalRuntime({ dataDir: cfg.dataDir, allowShell: cfg.localAllowShell, chromePath: cfg.localChromePath, headed: cfg.localHeaded });
}

export function makePlans(store: Store): Plans {
  return new Plans(store, loadHolderConfig());
}

export function makeEngine(cfg: Config, store: Store, runtime: DesktopRuntime, plans?: Plans): Engine {
  return new Engine(store, runtime, {
    limitsFor: plans?.limitsFor,
    idlePauseMs: cfg.idlePauseMs,
    dailyCallLimit: cfg.dailyCallLimit,
    snapshotLimit: cfg.snapshotLimit,
    auditRetentionDays: cfg.auditRetentionDays,
    takeoverMaxMs: cfg.takeoverMaxMs,
  });
}
