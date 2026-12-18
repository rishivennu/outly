/**
 * R1524: the studio rail in dark wears the admin sidebar's glass, so it blends with the page the way the admin one
 * does: a see-through tint over a blur, a hairline rim and a faint top highlight, instead of an opaque grey slab.
 * The logo is the bare rocket (it follows the theme), not a rocket on a black disc.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");
const rail = read("components/shell/PulseRail.tsx");
const admin = read("components/admin/AdminShell.tsx");
const railCss = css.slice(css.indexOf(".rail {"), css.indexOf("/* Rail tooltips"));

describe("R1524 dark rail is the admin glass", () => {
  test("the admin sidebar is .glass, and the rail uses the same tokens", () => {
    expect(admin).toMatch(/<aside data-route-order="" className=\{cn\("glass flex h-full/);
    expect(railCss).toContain("background: hsl(var(--glass-bg)); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(1.5); backdrop-filter: blur(var(--glass-blur)) saturate(1.5);");
    expect(railCss).toContain("inset 0 0 0 1px hsl(var(--glass-border)), inset 0 1px 0 hsl(var(--glass-highlight)), var(--glass-shadow)");
  });
  test("the old opaque ink is gone and the rim does not change the rail's size", () => {
    expect(railCss).not.toContain("240 5% 10.5%");
    const dark = railCss.match(/\nhtml\.dark \.rail \{[^}]*\}/)?.[0] ?? "";
    expect(dark).not.toMatch(/\bborder:/);
  });
  test("the blur is behind @supports, with a solid fallback, reduced transparency and high contrast", () => {
    expect(railCss).toMatch(/@supports \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{\n  html\.dark \.rail \{ background: hsl\(var\(--glass-bg\)\);/);
    expect(railCss).toMatch(/@media \(prefers-reduced-transparency: reduce\) \{\n  html\.dark \.rail, html\.dark\[data-lg\] \.rail\.lg-glass\[data-lg-ready\] \{ background: hsl\(var\(--glass-solid\)\); -webkit-backdrop-filter: none; backdrop-filter: none; \}/);
    expect(railCss).toContain('html.dark[data-contrast="more"] .rail, html.dark[data-contrast="more"][data-lg] .rail.lg-glass[data-lg-ready] { --rail-bg: hsl(var(--card)); background: hsl(var(--card));');
  });
  test("no sheen, no refraction lens on the dark rail", () => {
    expect(railCss).toContain("html.dark .rail::before, html.dark .rail::after { display: none; }");
    expect(railCss).not.toMatch(/html\.dark\[data-lg\] \.rail\.lg-glass\[data-lg-ready\] \{[^}]*--lg-url/);
  });
});

describe("R1524 rail logo", () => {
  test("the bare rocket in a 44px slot, following the theme", () => {
    expect(rail).toContain('<span className="rail-disc">\n                  <OutllyLogoIcon size={26} />');
    expect(rail).not.toContain('tone="dark"');
    const disc = css.match(/\n\.rail-disc \{[^}]*\}/)?.[0] ?? "";
    expect(disc).toContain("background: transparent;");
    expect(disc).not.toContain("#000");
    expect(css).toContain(".rail-logo:hover .rail-disc { background: hsl(var(--foreground) / .06); }");
  });
});
