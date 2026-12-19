/**
 * R1527: dark, the Android app's bars match the website's (R1524 rail, R1525 top bar). The navigation bar wears the
 * rail's glass once the page scrolls under it, the status strip steps aside under it so two panes never stack, and the
 * solid fade behind the tab bar goes. Light, less transparency and more contrast keep their looks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync("app/mobile-app.css", "utf8").replace(/\r\n/g, "\n");
const block = css.slice(css.indexOf("/* R1527: dark, the app's bars"), css.indexOf("/* Solid surfaces for people who asked"));

describe("R1527 app bar glass", () => {
  test("the block sits before the solid fallbacks, inside phone widths", () => {
    expect(block.length).toBeGreaterThan(200);
    expect(block).toContain("@media (max-width: 1023.98px) {");
  });
  test("scrolled, the bar is the rail's glass with a hairline under it; solid glass where blur is missing", () => {
    expect(block).toContain('html[data-app].dark .app-bar[data-scrolled="true"] { background: hsl(var(--glass-solid)); box-shadow: inset 0 -1px 0 hsl(var(--glass-border)); }');
    expect(block).toContain('html[data-app].dark .app-bar[data-scrolled="true"] { background: hsl(var(--glass-bg)); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(1.5); backdrop-filter: blur(var(--glass-blur)) saturate(1.5); }');
  });
  test("the status strip hides under the glass bar, and the tab bar's solid fade is gone", () => {
    expect(block).toContain('html[data-app].dark:has(.app-bar[data-scrolled="true"]) .sa-band { visibility: hidden; }');
    expect(block).toContain("html[data-app].dark .app-tabbar-wrap::before { display: none; }");
  });
  test("dark only: every rule is scoped to html[data-app].dark", () => {
    const rules = block.split("\n").filter((l) => l.includes("{") && !l.startsWith("@") && !l.trim().startsWith("@"));
    for (const r of rules) expect(r.trim().startsWith("html[data-app].dark")).toBe(true);
  });
  test("less transparency and more contrast still make the bar solid", () => {
    expect(css).toContain('@media (prefers-reduced-transparency: reduce) {\n  html[data-app] :is(.liquid, .app-bar[data-scrolled="true"], .app-sheet-head, .app-sheet) { background: hsl(var(--card)) !important;');
    expect(css).toContain('html[data-app][data-contrast="more"] :is(.liquid, .app-bar[data-scrolled="true"], .app-sheet-head, .app-sheet) { background: hsl(var(--card)) !important;');
    expect(block).toContain('html[data-app].dark[data-contrast="more"] .app-bar[data-scrolled="true"] { box-shadow: 0 1px 0 hsl(var(--border)); }');
  });
  test("no motion in the block", () => {
    expect(block).not.toMatch(/transition|transform|animation/);
  });
});
