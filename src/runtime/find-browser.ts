import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Chromium-family browsers we can drive, in order of preference, for Windows, macOS and Linux.
 * Playwright's own channels ("chrome", "msedge") come first; plain paths cover Chromium and Brave,
 * which have no channel.
 */
export function browserCandidates(platform = process.platform, env = process.env): ({ channel: string } | { executablePath: string })[] {
  const paths: string[] = [];
  if (platform === "win32") {
    const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env["PROGRAMFILES(X86)"]].filter((r): r is string => !!r);
    for (const r of roots) {
      paths.push(join(r, "Chromium", "Application", "chrome.exe"), join(r, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"));
    }
  } else if (platform === "darwin") {
    for (const root of ["/Applications", join(homedir(), "Applications")]) {
      paths.push(join(root, "Chromium.app/Contents/MacOS/Chromium"), join(root, "Brave Browser.app/Contents/MacOS/Brave Browser"));
    }
  } else {
    paths.push(
      "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/lib/chromium/chromium",
      "/usr/bin/brave-browser", "/usr/bin/brave", "/opt/brave.com/brave/brave",
      "/var/lib/flatpak/exports/bin/org.chromium.Chromium",
    );
  }
  return [{ channel: "chrome" }, { channel: "msedge" }, ...paths.filter((p) => existsSync(p)).map((p) => ({ executablePath: p }))];
}

export function noBrowserHint(platform = process.platform): string {
  if (platform === "win32") return "install Google Chrome or Microsoft Edge";
  if (platform === "darwin") return "install Google Chrome (https://www.google.com/chrome) or Microsoft Edge";
  return "install Google Chrome or Chromium (for example: sudo apt install chromium, or sudo dnf install chromium)";
}
