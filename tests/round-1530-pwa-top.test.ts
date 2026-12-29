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
  const drill = src("components/analytics/AccountDrill.tsx");
  const alerts = src("components/analytics/PlatformTabs.tsx");
  test("eyebrow, notes and the Covering line are left out; the headline is smaller", () => {
    // R1618: no eyebrow on any screen; the notes and the Covering line are one small line, still left out in the app.
    expect(view).not.toContain(">Published through Outlly</p>");
    expect(view).toContain('text-[13.5px] text-muted-foreground pwa:hidden" data-testid="analytics-meta">');
    expect(view).toContain("pwa:sm:text-[1.6rem]"); // R1618: a phone scales it to the screen instead
  });
  test("Download is an icon (named for screen readers), accounts are small chips with no card", () => {
    expect(drill).toContain('<span className="tabular-nums pwa:sr-only">');
    expect(drill).toContain("pwa:w-11 pwa:justify-center pwa:px-0");
    // R1618: chips with no card on every screen, not only in the app.
    expect(drill).toContain('<h2 id="by-account" className="sr-only">By account</h2>');
    expect(drill).not.toContain("pwa:!border-0 pwa:!bg-transparent pwa:!p-0");
  });
  test("range buttons look 40px in the app but still take a 44px tap (the rail's padding is part of the target)", () => {
    const hit = "pwa:h-10 pwa:before:absolute pwa:before:inset-x-0 pwa:before:-inset-y-0.5 pwa:before:content-['']";
    expect(view.split(hit).length).toBe(3);
    expect(view).toContain("pwa:relative " + hit);
  });
  test("the reconnect warning is one quiet line", () => {
    expect(alerts).toContain("pwa:bg-transparent pwa:px-1 pwa:py-0");
    expect(alerts).toContain("sign in again to update");
  });
  test("a view shown alone does not repeat its title under the view menu", () => {
    expect(src("components/analytics/Fold.tsx")).toContain('!collapsible && "pwa:sr-only"');
  });
});

describe("R1530 Inbox filters in the PWA", () => {
  const list = src("components/inbox/InboxList.tsx");
  test("the four views become one menu pill in the platform row", () => {
    expect(list).toContain('<div className="flex min-w-0 pwa:hidden">{segmented}</div>');
    // R1618: an animated menu (SelectMenu) instead of a native select.
    expect(list).toContain('<span className="hidden shrink-0 pwa:flex">');
    expect(list).toContain('<SelectMenu label="Which to show" value={on.id} onChange={pick}');
  });
  test("All instead of All platforms, platforms as logos only", () => {
    // R1611: the same short forms also show whenever the FitRow goes compact (a phone, or names that would not fit).
    expect(list).toContain('<span aria-hidden="true" className="hidden pwa:inline group-data-[fit=compact]/fit:inline">All</span>');
    expect(list).toContain('<span aria-hidden="true" className={cn("whitespace-nowrap pwa:hidden", FIT_LABEL)}>');
  });
  test("one count, on the Comments or Messages tab: the view pill and the chips repeat none (screen readers still hear them)", () => {
    expect(list).toContain('tabular-nums leading-[17px] pwa:hidden"');
    expect(list).toContain('className={cn(chip(platform === p), "pwa:px-0", FIT_ICON)}');
    expect(list).toContain("aria-label={count(p) ? `${PLATFORM_META[p].name}, ${count(p)} waiting`");
    const pill = list.slice(list.indexOf('<span className="sr-only">Which to show</span>'), list.indexOf("<select value={current}"));
    expect(pill).not.toContain("on.count");
  });
  test("the connection notice is a line, not a card", () => {
    expect(list).toContain("ring-warning/25 pwa:bg-transparent pwa:px-1 pwa:py-0 pwa:ring-0");
  });
});
