/** R1613: the phone menu is full-screen frosted glass (no panel edge), and a picked profile uses the softer --pick lime. */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");
const drawer = read("components/shell/MobileDrawer.tsx");

describe("R1613 frosted menu", () => {
  test("the overlay is the glass: blurred, tinted per theme, no plain dim", () => {
    expect(drawer).toContain('<Dialog.Overlay className="mdrawer-scrim fixed inset-0 z-[65] lg:hidden" />');
    expect(drawer).not.toContain("bg-foreground/35");
    expect(css).toContain("backdrop-filter: blur(28px) saturate(1.6); }");
    expect(css).toContain("html.dark .mdrawer-scrim { background: hsl(240 6% 6% / .68); }");
  });
  test("solid where glass is missing or unwanted", () => {
    expect(css).toContain(".mdrawer-scrim { -webkit-tap-highlight-color: transparent; background: hsl(0 0% 99% / .96); }");
    expect(css).toMatch(/prefers-reduced-transparency: reduce\) \{ \.mdrawer-scrim, html\.dark \.mdrawer-scrim \{ background: hsl\(var\(--background\)\); [^}]*backdrop-filter: none; \}/);
    expect(css).toContain('html[data-contrast="more"] .mdrawer-scrim { background: hsl(var(--background));');
  });
  test("no panel: full screen, no radius, no shadow, no opaque fill; all four safe areas", () => {
    expect(drawer).toContain('className="mdrawer fixed inset-0 z-[66] flex flex-col outline-none');
    expect(drawer).not.toContain("bg-background outline-none");
    const i = css.indexOf("\n.mdrawer {");
    const rule = css.slice(i, css.indexOf("}", i));
    expect(rule).not.toContain("border-radius");
    expect(rule).not.toContain("box-shadow");
    for (const s of ["top: var(--sa-t)", "right: var(--sa-r)", "bottom: var(--sa-b)", "left: var(--sa-l)"]) expect(rule).toContain(`padding-${s};`);
    expect(css).not.toContain("html.dark .mdrawer { background");
  });
  test("big rows that read on glass, and the empty glass closes it", () => {
    expect(drawer).toContain("text-[17px] font-medium");
    expect(drawer).toContain('const IDLE = "text-foreground/85 ');
    expect(drawer).toContain('onClick={(e) => (e.target as HTMLElement).hasAttribute("data-glass") && close()}');
    expect(drawer.match(/data-glass=""/g)?.length).toBe(3);
  });
  test("rows slide a short way and fade; closing is half the open; reduced motion only fades", () => {
    expect(css).toContain("@keyframes mdrawer-in { from { opacity: 0; transform: translateX(24%); } }");
    expect(css).toContain("@keyframes mdrawer-out { to { opacity: 0; transform: translateX(16%); } }");
    expect(css).toContain('.mdrawer[data-state="closed"] { animation: mdrawer-out calc(var(--m-nav) / 2) var(--m-ease-in) forwards; }');
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.mdrawer\[data-state="open"\], \.mdrawer-scrim\[data-state="open"\] \{ animation: page-fade/);
  });
});

describe("R1613 softer picked lime", () => {
  const lum = (hex: string) => {
    const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const hsl = (h: number, s: number, l: number) => {
    s /= 100; l /= 100;
    const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  };
  test("--pick is set for light and dark, both under full lime and readable with the dark ink", () => {
    const picks = [...css.matchAll(/--pick: (\d+) (\d+)% (\d+)%;/g)].map((m) => hsl(+m[1], +m[2], +m[3]));
    expect(picks.length).toBe(2);
    for (const p of picks) {
      expect(lum(p)).toBeLessThan(lum("B5FF00"));
      expect((lum(p) + 0.05) / (lum("173A24") + 0.05)).toBeGreaterThan(4.5);
    }
  });
  test("every profile picker uses it; brand lime buttons stay as they were", () => {
    // The batch AccountPicker ships with R1608; it takes the same fill once it is there.
    for (const f of ["components/calendar/QuickBar.tsx", "components/schedule/AccountPicker.tsx"].filter((f) => existsSync(f))) expect(read(f)).toContain('const ON = "bg-[hsl(var(--pick))] font-semibold text-[#173A24]";');
    // R1624: photos in the shared bar get the soft tint and the ring, never a solid fill.
    expect(read("components/accounts/ProfilesBar.tsx")).toContain('const ON = "bg-[hsl(var(--pick)/0.18)] ring-2 ring-inset ring-[hsl(var(--pick))]";');
    expect(read("components/calendar/QuickBar.tsx")).toContain('const ON_INITIAL = "[&_.lime-bg]:bg-none [&_.lime-bg]:bg-[#173A24]/[0.16] group-data-[fit=compact]/fit:[&_.lime-bg]:bg-[hsl(var(--lime))]";');
    expect(read("components/calendar/QuickBar.tsx")).toContain("on ? cn(ON, ON_INITIAL, ON_ICON) : IN");
    // R1614: a picked logo or photo on its own is ringed, not filled.
    expect(read("components/calendar/QuickBar.tsx")).toContain("whole ? cn(ON, ON_ICON)");
    expect(read("components/calendar/QuickBar.tsx")).toContain("group-data-[fit=compact]/fit:ring-[hsl(var(--pick))]");
    for (const f of ["components/analytics/Compare.tsx", "components/home/ProfileSwitcher.tsx"]) {
      expect(read(f)).toContain("ring-2 ring-[hsl(var(--pick))]");
      expect(read(f)).not.toContain("ring-2 ring-[hsl(var(--lime))]");
    }
    expect(read("components/calendar/QuickActions.tsx")).toContain("bg-[#B5FF00] font-semibold text-[#173A24] pwa:hidden");
  });
});
