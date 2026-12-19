import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * R1529, from a phone sweep of every studio page on production (393 wide):
 * - Support: the "Your Pip conversations" line ("· 9 messages · updated 5 Dec 2026") was squeezed to a 51px column
 *   by the status pill and the Continue button on the same row, and its dates (printed in UTC by the server and on
 *   the phone's clock by the browser) made React throw the page's server HTML away (error 418).
 * - Content Vault: "Past posts are imported." was squeezed to 70px by Details and Sync now.
 */
const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1529 phone rows and dates", () => {
  test("LocalDate prints the UTC date for the server and hydration, the reader's date after", () => {
    const t = src("components/admin/LocalTime.tsx");
    expect(t).toContain("export function LocalDate");
    expect(t).toContain('inBrowser ? opts : { ...opts, timeZone: "UTC" }');
  });
  test("Support dates go through LocalDate, never a bare toLocaleDateString", () => {
    for (const p of ["components/support/PipConversations.tsx", "components/support/MyRequests.tsx"]) {
      const t = src(p);
      expect(t).toContain('import { LocalDate } from "@/components/admin/LocalTime"');
      expect(t).toContain("<LocalDate at={iso}");
      expect(t).not.toContain("toLocaleDateString");
    }
  });
  test("a Pip conversation's text keeps a 14rem floor, so the status and button wrap under it", () => {
    const t = src("components/support/PipConversations.tsx");
    expect(t).toContain('<div className="min-w-0 flex-[1_1_14rem]">');
    expect(t).not.toContain('<div className="min-w-0 flex-1">');
  });
  test("the Vault import summary keeps a 10rem floor", () => {
    const t = src("components/content/vault/SyncBar.tsx");
    expect(t).toContain('aria-live="polite" className="min-w-0 flex-[1_1_10rem] text-[15px] font-medium"');
  });
});
