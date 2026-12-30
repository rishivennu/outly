/**
 * R1551: one account context for Analytics and Auto-replies (all accounts, one platform, one profile), as pure data in
 * lib/scope-core.ts and one picker (components/shared/ScopePicker.tsx). R1624: Analytics picks its profiles in the
 * Connected Profiles Bar instead, so its header has one picker, the range beside the headline and a refresh.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as sc from "../lib/scope-core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const names = { instagram: "Instagram", youtube: "YouTube" };
const accts = [
  { id: "a1", platform: "instagram", label: "@one" },
  { id: "a2", platform: "instagram", label: "@two", sub: "Brand" },
  { id: "y1", platform: "youtube", label: "Chan" },
];

describe("R1551 scope core", () => {
  test("kinds and platform ids", () => {
    expect(sc.scopeKind(null)).toBe("all");
    expect(sc.scopeKind("all")).toBe("all");
    expect(sc.scopeKind("p:instagram")).toBe("platform");
    expect(sc.scopeKind("a1")).toBe("profile");
    expect(sc.platformScope("youtube")).toBe("p:youtube");
    expect(sc.scopePlatform("p:youtube")).toBe("youtube");
    expect(sc.scopePlatform("p:")).toBeNull();
    expect(sc.scopePlatform("a1")).toBeNull();
  });

  test("groups: all first, a platform choice only when it holds several accounts and there are several platforms", () => {
    const g = sc.scopeGroups(accts, names);
    expect(g[0].options).toEqual([{ id: "all", kind: "all", label: "All accounts", sub: "3 accounts" }]);
    expect(g.map((x) => x.label)).toEqual(["", "Instagram", "YouTube"]);
    expect(g[1].options.map((o) => o.id)).toEqual(["p:instagram", "a1", "a2"]);
    expect(g[1].options[2].sub).toBe("Brand");
    expect(g[2].options.map((o) => o.id)).toEqual(["y1"]);
    expect(sc.scopeGroups(accts.slice(0, 2), names)[1].options.map((o) => o.id)).toEqual(["a1", "a2"]);
    expect(sc.scopeGroups(accts, names, { platforms: false })[1].options.map((o) => o.id)).toEqual(["a1", "a2"]);
    expect(sc.scopeGroups([], names)[0].options[0].sub).toBeNull();
  });

  test("a removed account falls back to every account, never a blank page", () => {
    const g = sc.scopeGroups(accts, names);
    expect(sc.validScope(g, "a2")).toBe("a2");
    expect(sc.validScope(g, "gone")).toBe("all");
    expect(sc.validScope(g, null)).toBe("all");
  });

  test("ids a scope stands for stay inside the person's own accounts", () => {
    expect(sc.scopeAccountIds(accts, "all")).toBeNull();
    expect(sc.scopeAccountIds(accts, "p:instagram")).toEqual(["a1", "a2"]);
    expect(sc.scopeAccountIds(accts, "y1")).toEqual(["y1"]);
    expect(sc.scopeAccountIds(accts, "someone-else")).toEqual([]);
  });

  test("search ignores case, accents and a leading @", () => {
    expect(sc.scopeMatches({ label: "@Café", sub: null }, "cafe")).toBe(true);
    expect(sc.scopeMatches({ label: "x", sub: "Brand" }, "@bra")).toBe(true);
    expect(sc.scopeMatches({ label: "x", sub: null }, "zz")).toBe(false);
    expect(sc.scopeMatches({ label: "x" }, "  ")).toBe(true);
  });
});

describe("R1551 picker and Analytics wiring", () => {
  test("the picker is a searchable listbox with keyboard moves and real targets", () => {
    const p = src("components/shared/ScopePicker.tsx");
    expect(p).toContain("scopeMatches(o, q)");
    expect(p).toContain("ArrowDown");
    expect(p).toContain('role="option"');
    expect(p).not.toMatch(/[\u2013\u2014]/);
  });

  test("Analytics: one profile picker, the range beside the headline, and a refresh; a platform opens its dashboard from its tab", () => {
    const v = src("components/analytics/AnalyticsView.tsx");
    expect(v).toContain('<ProfilesBar wide accounts={bar} pick={pick} onPick={setPick} label="Profiles in Analytics"');
    expect(v).not.toContain("ScopePicker");
    expect(src("components/analytics/PlatformTabs.tsx")).toContain("platformTabs(live, links, current)");
    expect(v).toContain('aria-label="Refresh numbers"');
    expect(v).toContain('aria-live="polite">{refreshing ? "Refreshing numbers"');
    expect(v).not.toContain('className="min-w-0 max-w-4xl"');
    expect(v.indexOf('id="insight"')).toBeLessThan(v.indexOf("<RangePicker value="));
    expect(v.indexOf("<RangePicker value=")).toBeLessThan(v.indexOf("<ProfilesBar wide accounts="));
  });
});
