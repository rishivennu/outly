/**
 * R1618 (user, 12-29): "that headline is taking 3 lines, fix this to two" and "use the same only profile and logo on the
 * desktop pages, it was taking a lot of space on top"; "while selecting the platforms on Home there is no motion, they
 * just come in directly; use motion for a smooth experience for all the profile selections and for the dropdowns too".
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1618 Analytics top", () => {
  const view = src("components/analytics/AnalyticsView.tsx");
  const drill = src("components/analytics/AccountDrill.tsx");
  test("the headline has the full width and a size that keeps it to two lines on a laptop", () => {
    expect(view).toContain('<h1 id="insight" className="display text-balance text-[clamp(1.0625rem,5.3vw,1.3125rem)] leading-[1.15] max-[359px]:text-[0.9375rem] sm:text-[clamp(1.4rem,2.35vw,2.35rem)] sm:leading-[1.12] pwa:sm:text-[1.6rem] pwa:leading-tight">');
    // No eyebrow above it, no side column beside it.
    expect(view).not.toContain(">Published through Outlly</p>");
    expect(view).toContain("Covering {rangeLabel(data.window)}, published through Outlly.");
  });
  test("By account sits in the controls row, above the sections", () => {
    const row = view.indexOf('<div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-3 pwa:mt-3">');
    expect(row).toBeGreaterThan(0);
    const drillAt = view.indexOf("<AccountDrill ", row);
    expect(drillAt).toBeGreaterThan(row);
    expect(drillAt).toBeLessThan(view.indexOf("<RangePicker ", row));
    expect(drillAt).toBeLessThan(view.indexOf("<FoldGroup"));
    expect(view.split("<AccountDrill ").length).toBe(2);
  });
  test("By account is photos with platform badges, no card and no numbers on the face", () => {
    expect(drill).toContain('<ul ref={row} aria-label="Accounts" className={FIT_ROW} data-testid="account-drill">');
    expect(drill).not.toContain("AnimatedNumber");
    expect(drill).toContain('aria-label={`${name}, ${nums}`}');
    expect(drill).toContain('<PlatformOrb platform={a.platform as Platform} size={16} ring className="absolute -bottom-0.5 -right-1" />');
    // One press system: the studio's global press, not a Tailwind scale of its own.
    expect(drill.slice(drill.indexOf("export function AccountDrill"))).not.toMatch(/active:scale-/);
  });
});

describe("R1618 picks glide", () => {
  const glide = src("lib/motion/row-glide.ts");
  test("measured before the pick, played after it, nothing moves under reduced motion", () => {
    expect(glide).toContain("return !!row && typeof row.animate === \"function\" && !reduced();");
    expect(glide).toContain("if (!canAnimate(row) || !snap || Date.now() - snap.at > FRESH_MS) return;");
    expect(glide).toContain("const move = { duration: DUR.nav, easing: cssEase(\"smooth\") };");
  });
  test("Home profiles and the account bar use it", () => {
    for (const p of ["components/home/ProfileSwitcher.tsx", "components/calendar/QuickBar.tsx"]) {
      const s = src(p);
      expect(s).toContain('import { glideCapture, glidePlay, type GlideSnap } from "@/lib/motion/row-glide";');
      expect(s).toContain("glidePlay(");
      expect(s).not.toMatch(/active:scale-/);
    }
    const home = src("components/home/ProfileSwitcher.tsx");
    expect(home).not.toContain("sm:grid-cols-2 lg:grid-cols-3");
    expect(home).toContain('data-glide={`p:${p.id}`} data-glide-exit=""');
  });
});

describe("R1618 dropdowns open with motion", () => {
  const css = src("app/globals.css");
  const block = css.slice(css.indexOf("/* R1618 "), css.indexOf("/* end R1618 */"));
  test("every Radix popover opens and closes on the menu tokens; reduced motion skips it", () => {
    expect(block).toContain("@media (prefers-reduced-motion: no-preference) {");
    // Radix tooltips open as "delayed-open" or "instant-open", so those animate in too.
    expect(block).toContain('[data-radix-popper-content-wrapper] > :is([data-state="open"], [data-state="delayed-open"], [data-state="instant-open"]):not(.sp-pop, .nf-menu, .acct-menu, .rail-tip)');
    expect(block).toContain("animation: pop-menu-in var(--m-menu) var(--m-ease-out);");
    expect(block).toContain("animation: pop-menu-out var(--m-menu-exit) var(--m-ease-in) forwards;");
    expect(src("components/analytics/AccountDrill.tsx")).toContain('<div id="report-menu" className="menu-pop ');
  });
  test("the creator pages' native selects became SelectMenu", () => {
    for (const p of ["components/content/ContentToolbar.tsx", "components/inbox/InboxList.tsx"]) {
      const s = src(p);
      expect(s).not.toContain("<select");
      expect(s).toContain("<SelectMenu");
    }
    const m = src("components/shared/SelectMenu.tsx");
    expect(m).toContain('role="listbox"');
    expect(m).toContain("ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: r.length - 1");
    expect(m).toContain("h-11");
  });
});

describe("R1618 Inbox reconnect is one line", () => {
  test("several platforms share one Reconnect menu instead of a button each", () => {
    const v = src("components/inbox/InboxView.tsx");
    expect(v).toContain('<ReconnectMenu platforms={head.reconnect} returnTo="/inbox" className="hidden sm:inline-flex" />');
    expect(src("components/inbox/InboxList.tsx")).toContain("export function ReconnectMenu(");
  });
});
