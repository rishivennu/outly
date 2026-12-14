/**
 * R1484: the Launch forecast is a background read. On a plan without forecasts (402 PLAN_LIMIT) it must not open the
 * upgrade popup and must hide itself; every other api() caller keeps the popup.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const api = readFileSync("lib/client/api.ts", "utf8");
const fc = readFileSync("components/create/DraftForecast.tsx", "utf8");

describe("R1484 quiet forecast", () => {
  test("api() takes upsell, defaults it on, and only then offers the upgrade", () => {
    expect(api).toContain("json?: unknown; upsell?: boolean");
    expect(api).toContain("const { json, upsell = true, ...rest } = init ?? {};");
    expect(api).toContain("if (upsell) planLimit(res.status, data);");
  });
  test("the forecast asks quietly and hides on a 402", () => {
    expect(fc).toContain("upsell: false,");
    expect(fc).toMatch(/e instanceof ApiError && e\.status === 402\) setLocked\(true\)/);
    expect(fc).toContain("if (locked || !p.platforms.length || !rows.length) return null;");
    expect(fc).toContain("if (locked || !p.online || !p.platforms.length) return;");
  });
});
