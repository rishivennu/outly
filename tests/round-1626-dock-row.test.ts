/**
 * R1626 (user, 12-30): the desktop dock stuttered under the pointer, on the studio and the admin alike, and a
 * platform's own Analytics page on a phone only had that platform's profiles where Home has a row of every platform.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PlatformRow } from "../components/accounts/PlatformRow";
import { ProfilesBar } from "../components/accounts/ProfilesBar";
import { Provider } from "@radix-ui/react-tooltip";
import type { BarProfile } from "../lib/accounts-bar-core";
import { DOCK_FX, dockFollow, dockPose } from "../lib/motion/dock";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** The code without its comments, so a rule about the code is not met (or broken) by a sentence about it. */
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** A dock of n icons, 44px each with 4px between them: their middles. */
const places = (n: number) => Array.from({ length: n }, (_, i) => 30 + i * 48);
const at = (cs: number[], x: number) => cs.map((c) => dockPose(c, x, cs[0]!, cs.at(-1)!));

describe("the dock's magnification", () => {
  const cs = places(12);
  test("the icon under the pointer is the largest, its neighbours less, the far ones not at all", () => {
    const p = at(cs, cs[5]!);
    expect(p[5]).toEqual({ near: 1, shift: 0 });
    expect(p[4]!.near).toBeCloseTo(p[6]!.near, 6);
    expect(p[6]!.near).toBeGreaterThan(p[7]!.near);
    expect(p[6]!.near).toBeLessThan(1);
    expect(p[9]!.near).toBe(0);
  });
  test("icons step away from the pointer, never past each other, wherever it is", () => {
    for (let x = cs[0]! - 22; x <= cs.at(-1)! + 22; x += 3) {
      const p = at(cs, x);
      p.forEach((q, i) => expect(Math.sign(q.shift) * Math.sign(cs[i]! - x)).toBeGreaterThanOrEqual(0));
      for (let i = 1; i < cs.length; i++) {
        const half = (k: number) => (44 * (1 + (DOCK_FX.tile - 1) * p[k]!.near)) / 2;
        const gap = cs[i]! + p[i]!.shift - half(i) - (cs[i - 1]! + p[i - 1]!.shift + half(i - 1));
        expect(gap).toBeGreaterThan(-0.5);
      }
    }
  });
  test("both ends stay inside the glass: 8px of padding, and at most half a tile's growth", () => {
    for (const n of [2, 5, 8, 12, 16]) {
      const c = places(n);
      for (let x = c[0]! - 22; x <= c.at(-1)! + 22; x += 2) {
        const p = at(c, x);
        const edge = (q: { near: number; shift: number }) => Math.abs(q.shift) + (44 * (DOCK_FX.tile - 1) * q.near) / 2;
        expect(edge(p[0]!)).toBeLessThan(8);
        expect(edge(p.at(-1)!)).toBeLessThan(8);
      }
    }
  });
  test("following is the same path at 60 and at 120 frames a second, and never overshoots", () => {
    let a = 0;
    let b = 0;
    for (let i = 0; i < 12; i++) a = dockFollow(a, 100, 16, DOCK_FX.follow);
    for (let i = 0; i < 24; i++) b = dockFollow(b, 100, 8, DOCK_FX.follow);
    expect(a).toBeCloseTo(b, 6);
    expect(a).toBeLessThanOrEqual(100);
    expect(dockFollow(0, 100, 50, DOCK_FX.follow)).toBeLessThan(100);
  });
});

describe("what a frame of the dock may touch", () => {
  const dock = code("components/ui/motion/Dock.tsx");
  test("no size, no layout read and no React state while the pointer moves: one loop writes transforms", () => {
    expect(dock).not.toMatch(/useSpring|useTransform|useMotionValue/);
    expect(dock).toContain("style={{ width: REST, height: REST, x: magnet.x, y: magnet.y }}");
    const paint = dock.slice(dock.indexOf("const paint = "), dock.indexOf("const frame = "));
    expect(paint).not.toMatch(/getBoundingClientRect|offset(Left|Width)|\.width|\.height/);
    expect(paint).toContain(".style.transform = put");
    expect(dock.match(/requestAnimationFrame\(/g)!.length).toBe(2);
    expect(src("lib/motion/tokens.ts")).not.toContain("SPRING_DOCK");
  });
  test("a finger never wakes it, reduced motion never starts it, and leaving the page puts everything back", () => {
    expect(dock).toContain('if (e.pointerType === "touch") return;');
    expect(dock).toContain("useMagnify(ref, still);");
    expect(dock).toContain("cancelAnimationFrame(raf);\n      p = 0;\n      paint();");
  });
  test("both docks are this one", () => {
    for (const p of ["components/shell/StudioDock.tsx", "components/admin/AdminDock.tsx"]) expect(src(p)).toMatch(/import \{[^}]*\bDock\b[^}]*\} from "@\/components\/ui\/motion\/Dock"/);
  });
  test("a glass surface that keeps changing size gets its new lens once, when it stops", () => {
    expect(code("components/shared/LiquidGlass.tsx")).toContain("const MOVING = 120");
  });
  test("the avatar cursor is an address, never the picture itself, in the variable every element reads", () => {
    const c = code("components/shell/AvatarCursor.tsx");
    expect(c).not.toContain("encodeURIComponent");
    expect(c).not.toContain("data:image/svg");
    expect(c).toContain("urls = [drawing(wrap(normal)), drawing(wrapHot(hover))];");
    expect(c).toContain("urls.forEach((u) => URL.revokeObjectURL(u));");
  });
});

const P = (id: string, platform: BarProfile["platform"], more: Partial<BarProfile> = {}): BarProfile => ({ id, platform, name: id, ...more });
const list = [P("i1", "instagram"), P("i2", "instagram"), P("y1", "youtube"), P("x1", "x", { issue: "Reconnect needed" })];
const pages = { here: "instagram" as const, href: (p: string | null) => (p ? `/analytics/${p}` : "/analytics") };
const noop = () => {};
// The links open pages through the app's router.
const router = { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop };
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, createElement(Provider, null, el)));
const row = () => html(createElement(PlatformRow, { list, pick: ["i1"], onPick: noop, label: "Instagram profiles", countWord: "waiting", single: true, phone: true, pages }));
const bar = (more: Record<string, unknown> = {}) => html(createElement(ProfilesBar, { single: true, wide: true, accounts: list.slice(0, 2), pick: ["i1"], onPick: noop, label: "Instagram profiles", phone: { accounts: list, ...pages }, ...more } as never));
const tag = (html: string, mark: string) => html.slice(html.lastIndexOf("<", html.indexOf(mark)), html.indexOf(">", html.indexOf(mark)) + 1);

describe("a platform's Analytics page on a phone", () => {
  test("Home's row: All and the other platforms are links to their pages, the open one has its profiles to tap", () => {
    const h = row();
    expect(tag(h, 'aria-label="All profiles, 4"')).toMatch(/^<a .*href="\/analytics"/);
    expect(tag(h, 'data-platform="youtube"')).toMatch(/^<a .*href="\/analytics\/youtube"/);
    expect(tag(h, 'data-platform="x"')).toMatch(/^<a .*href="\/analytics\/x"/);
    expect(tag(h, 'data-platform="instagram"')).toMatch(/^<span /);
    expect(tag(h, 'data-profile="i1"')).toMatch(/^<button .*aria-pressed="true"/);
    expect(tag(h, 'data-profile="i2"')).toMatch(/^<button .*aria-pressed="false"/);
    expect(h).not.toContain('data-profile="y1"');
  });
  test("below 640px that row, from 640px up the platform's own profiles as before", () => {
    const h = bar();
    expect(h.match(/data-platform-row/g)!.length).toBe(2);
    expect(h).toContain('<div class="min-w-0 flex-1 sm:hidden"><div data-platform-row');
    expect(h).toContain('<div class="min-w-0 flex-1 max-sm:hidden"><div data-platform-row');
  });
  test("a platform with one profile has the row on a phone too, and nothing more on a computer", () => {
    const h = bar({ accounts: list.slice(2, 3), pick: ["y1"], phone: { accounts: list, ...pages, here: "youtube" } });
    expect(h.match(/data-platform-row/g)!.length).toBe(1);
    expect(tag(h, "data-profiles-bar")).toContain("sm:hidden");
    expect(tag(h, 'data-platform="instagram"')).toMatch(/^<a /);
    expect(tag(h, 'data-profile="y1"')).toContain('aria-pressed="true"');
  });
  test("one profile in all: there is nothing to pick, so there is no row", () => {
    expect(bar({ accounts: list.slice(2, 3), pick: ["y1"], phone: { accounts: list.slice(2, 3), ...pages, here: "youtube" } })).toBe("");
  });
  test("the Overview has the row on a phone as well, with taps, as on Home", () => {
    const h = bar({ single: false, accounts: list, pick: [], phone: true });
    expect(h.match(/data-platform-row/g)!.length).toBe(1);
    expect(h).not.toContain("max-sm:hidden\"><div data-platform-row");
    expect(tag(h, 'data-platform="youtube"')).toMatch(/^<button /);
    expect(src("components/analytics/AnalyticsView.tsx")).toMatch(/<ProfilesBar wide accounts=\{bar\}[^\n]* phone className=/);
  });
  test("the logo in the header has a fixed box, so the row stays where it is from one platform to the next", () => {
    expect(readFileSync("components/analytics/PlatformDashboardView.tsx", "utf8")).toContain('className="relative grid min-h-12 shrink-0 place-items-center"');
  });
  test("the page asks for every profile, and the header keeps the range and refresh beside each other above the row", () => {
    expect(src("components/analytics/PlatformDashboardView.tsx")).toContain("phone={{ accounts: every, here: platform, href: (p) => (p ? `/analytics/${p}` : \"/analytics\") }}");
  });
});
