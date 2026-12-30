import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { zoomLockScript } from "@/lib/zoom-lock";

/**
 * R1530: Analytics and Inbox tops in the Home Screen app (PWA) only. The head script marks <html data-pwa> when Outlly
 * runs installed (never in a browser tab, never in the Android app, which has its own chrome), and the `pwa:` Tailwind
 * variant (phones and tablets with that mark) trims the top of Analytics and Inbox there. The website is unchanged.
 */
const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const run = (o: { standalone?: boolean; app?: boolean; ios?: boolean }) => {
  const attrs: Record<string, string> = o.app ? { "data-app": "android" } : {};
  const d = { getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, v: string) => void (attrs[k] = v) };
  const sandbox = {
    document: { documentElement: d, querySelector: () => ({ setAttribute: () => {} }), addEventListener: () => {} },
    window: { matchMedia: (q: string) => ({ matches: !!o.standalone && q.includes("standalone") }) },
    navigator: { standalone: o.ios ? true : undefined },
    location: { pathname: "/analytics" },
  };
  new Function(...Object.keys(sandbox), zoomLockScript)(...Object.values(sandbox));
  return "data-pwa" in attrs;
};

describe("R1530 the PWA mark", () => {
  test("set only when installed, not in a browser tab or the Android app", () => {
    expect(run({})).toBe(false);
    expect(run({ standalone: true })).toBe(true);
    expect(run({ ios: true })).toBe(true);
    expect(run({ standalone: true, app: true })).toBe(false);
  });
  test("the pwa: variant is the mark on a phone or tablet", () => {
    expect(src("tailwind.config.ts")).toContain('addVariant("pwa", "@media (max-width: 1023.98px) { html[data-pwa] & }")');
  });
});

describe("R1530 Analytics top in the PWA", () => {
  const view = src("components/analytics/AnalyticsView.tsx");
  const report = src("components/analytics/ReportButtons.tsx");
  const health = src("components/accounts/AccountHealth.tsx");
  test("the eyebrow and the extra notes are left out, the dates stay; the headline is smaller", () => {
    expect(view).not.toContain(">Published through Outlly</p>");
    // R1624: the range is a menu, so the dates it stands for are always said under the headline, in the app too.
    expect(view).toContain('text-[13.5px] text-muted-foreground" data-testid="analytics-meta">');
    expect(view).toContain('<li key={n} className="pwa:hidden [&:nth-child(n+3)]:hidden">{n}</li>');
    expect(view).toContain("pwa:sm:text-[1.5rem]"); // R1618: a phone scales it to the screen instead
  });
  test("Download is an icon (named for screen readers)", () => {
    expect(report).toContain('<span className="tabular-nums max-sm:sr-only pwa:sr-only">');
    expect(report).toContain("pwa:w-11 pwa:justify-center pwa:px-0");
  });
  test("the range is one 44px pill (R1624: a menu, not seven buttons)", () => {
    expect(view).toContain('testId="range-picker"');
    expect(src("components/shared/PopMenu.tsx")).toContain("group/pm inline-flex h-11 shrink-0 items-center");
  });
  test("a lost sign-in is a small button beside the profiles, not a line across the page (R1624)", () => {
    expect(src("components/analytics/PlatformTabs.tsx")).not.toContain("AnalyticsAlerts");
    expect(src("app/(studio)/analytics/layout.tsx")).not.toContain("AnalyticsAlerts");
    expect(view).toContain("problems={reconnectItems(profiles,");
    expect(health).toContain("inline-flex h-11 min-w-11");
  });
  test("a view shown alone does not repeat its title under the view menu", () => {
    expect(src("components/analytics/Fold.tsx")).toContain('!collapsible && "pwa:sr-only"');
  });
});

describe("R1530 Inbox filters in the PWA", () => {
  const list = src("components/inbox/InboxList.tsx");
  test("R1624: the views and the order are one row, on every screen; the profiles have their own bar", () => {
    const bar = src("components/inbox/ViewBar.tsx");
    expect(bar).toContain('<div role="group" aria-label="Which to show"');
    expect(bar).toContain("min-h-11");
    expect(bar).toContain("label={`Sort: ${sortLabel(sort)}`}");
    expect(list).not.toContain("PlatformChips");
  });
  test("the connection notice is a line, not a card", () => {
    expect(list).toContain("ring-warning/25 pwa:bg-transparent pwa:px-1 pwa:py-0 pwa:ring-0");
  });
});
