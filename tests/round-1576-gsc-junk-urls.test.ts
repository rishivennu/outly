/**
 * R1576 (12-24, user: "fix google indexing"): Search Console listed junk URLs that came from our own inline scripts.
 * Google reads a quoted string that starts with "/" inside an inline script as a link and crawls it:
 * - the CSP nonce (base64, 1 in 64 starts with "/") sits quoted in the RSC payload: /0AY0uaVrzxVjg9aOfU+YQ==, /1O1DHYs6LSj99IkXIWsqA==
 * - the theme script's own-page check indexOf('/@') gave the 404 /@.
 * The agent page's meta description was 171 characters (Google cuts at ~160).
 */
import { describe, expect, test } from "bun:test";
import { newNonce } from "../lib/csp";
import { themeScript } from "../lib/theme/script";
import { AGENT_PAGE } from "../lib/marketing/agent-page";

describe("R1576 junk URLs and snippet length", () => {
  test("a nonce never holds '/', '+' or '=' (500 draws), and stays 128-bit hex", () => {
    for (let i = 0; i < 500; i++) {
      const n = newNonce();
      expect(n).toMatch(/^[0-9a-f]{32}$/);
    }
  });
  test("the inline theme script has no quoted string that starts with '/'", () => {
    expect(themeScript.match(/['"]\/[^'"]*['"]/g) ?? []).toEqual([]);
    expect(themeScript).not.toContain("'/@'");
  });
  test("the theme script still spots a link-in-bio page", () => {
    const own = (pathname: string) => pathname.charAt(1) === "@";
    expect(own("/@rishi")).toBe(true);
    expect(own("/")).toBe(false);
    expect(own("/blog")).toBe(false);
    expect(themeScript).toContain("location.pathname.charAt(1)==='@'");
  });
  test("the agent page description fits Google's snippet (50-160 characters)", () => {
    expect(AGENT_PAGE.description.length).toBeGreaterThanOrEqual(50);
    expect(AGENT_PAGE.description.length).toBeLessThanOrEqual(160);
  });
});
