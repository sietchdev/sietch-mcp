import { describe, expect, it } from "vitest";
import { browserCandidates, noBrowserHint } from "../src/runtime/find-browser.js";

describe("browser discovery", () => {
  for (const os of ["win32", "darwin", "linux"] as const) {
    it(`tries Chrome then Edge first on ${os}`, () => {
      const c = browserCandidates(os, {});
      expect(c[0]).toEqual({ channel: "chrome" });
      expect(c[1]).toEqual({ channel: "msedge" });
      for (const x of c.slice(2)) expect("executablePath" in x).toBe(true);
    });
    it(`gives an install hint for ${os}`, () => {
      expect(noBrowserHint(os)).toMatch(/install/i);
    });
  }
});
