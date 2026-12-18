import type { BrowserContext, Page } from "playwright-core";
import { RuntimeError, type BrowserAction, type BrowserResult, type TabInfo } from "./types.js";

const NAV_TIMEOUT = 30_000;
const ACTION_TIMEOUT = 10_000;

async function tabInfo(page: Page, index: number): Promise<TabInfo> {
  let title = "";
  try {
    title = await page.title();
  } catch {
    // page mid-navigation
  }
  return { index, url: page.url(), title };
}

function pages(ctx: BrowserContext): Page[] {
  return ctx.pages().filter((p) => !p.isClosed());
}

async function pick(ctx: BrowserContext, tab: number | undefined): Promise<{ page: Page; index: number }> {
  const all = pages(ctx);
  if (all.length === 0) {
    const page = await ctx.newPage();
    return { page, index: 0 };
  }
  const index = tab ?? all.length - 1;
  const page = all[index];
  if (!page) throw new RuntimeError(`no tab ${index}; there are ${all.length} tabs (0-${all.length - 1})`, "failed");
  return { page, index };
}

function checkUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url.includes("://") ? url : `https://${url}`);
  } catch {
    throw new RuntimeError(`not a URL: ${url}`);
  }
  if (!["http:", "https:", "about:"].includes(u.protocol)) throw new RuntimeError(`only http, https and about URLs are allowed, got ${u.protocol}`);
  return u.toString();
}

/** One implementation of desktop_browser over any Playwright context (CDP or launched). */
export async function runBrowserAction(ctx: BrowserContext, action: BrowserAction): Promise<BrowserResult> {
  switch (action.op) {
    case "tabs":
      return { op: "tabs", tabs: await Promise.all(pages(ctx).map((p, i) => tabInfo(p, i))) };
    case "open": {
      // a fresh browser has one empty tab: use it instead of leaving it behind
      const open = pages(ctx);
      const blank = open.length === 1 && open[0]?.url() === "about:blank" ? open[0] : undefined;
      const page = blank ?? (await ctx.newPage());
      await page.goto(checkUrl(action.url), { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });
      const index = pages(ctx).indexOf(page);
      return { op: "ok", tab: await tabInfo(page, index) };
    }
    case "goto": {
      const { page, index } = await pick(ctx, action.tab);
      await page.goto(checkUrl(action.url), { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });
      return { op: "ok", tab: await tabInfo(page, index) };
    }
    case "click": {
      const { page, index } = await pick(ctx, action.tab);
      await page.locator(action.selector).first().click({ timeout: ACTION_TIMEOUT });
      await page.waitForLoadState("domcontentloaded", { timeout: NAV_TIMEOUT }).catch(() => {});
      return { op: "ok", tab: await tabInfo(page, index) };
    }
    case "fill": {
      const { page, index } = await pick(ctx, action.tab);
      await page.locator(action.selector).first().fill(action.value, { timeout: ACTION_TIMEOUT });
      return { op: "ok", tab: await tabInfo(page, index) };
    }
    case "press": {
      const { page, index } = await pick(ctx, action.tab);
      await page.keyboard.press(action.key);
      return { op: "ok", tab: await tabInfo(page, index) };
    }
    case "back": {
      const { page, index } = await pick(ctx, action.tab);
      await page.goBack({ timeout: NAV_TIMEOUT }).catch(() => null);
      return { op: "ok", tab: await tabInfo(page, index) };
    }
    case "close": {
      const { page } = await pick(ctx, action.tab);
      await page.close();
      return { op: "ok", tabs: await Promise.all(pages(ctx).map((p, i) => tabInfo(p, i))) };
    }
    case "read": {
      const { page, index } = await pick(ctx, action.tab);
      const max = action.maxChars ?? 8000;
      const full = await page.locator("body").innerText({ timeout: ACTION_TIMEOUT }).catch(() => "");
      const outline = await page.locator("body").ariaSnapshot({ timeout: ACTION_TIMEOUT }).catch(() => "");
      return {
        op: "read",
        tab: await tabInfo(page, index),
        text: full.slice(0, max),
        outline: outline.slice(0, max),
        truncated: full.length > max || outline.length > max,
      };
    }
    case "screenshot": {
      const { page, index } = await pick(ctx, action.tab);
      const png = await page.screenshot({ fullPage: action.fullPage ?? false, timeout: ACTION_TIMEOUT });
      return { op: "screenshot", tab: await tabInfo(page, index), png };
    }
  }
}
