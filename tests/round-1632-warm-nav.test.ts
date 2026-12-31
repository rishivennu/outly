/*
 * R1632: every admin tab felt slow, because a click only started its trip to the server. The menu pages are asked for
 * before the click now (components/admin/warm-nav.ts), and the script warm-up is remembered per build.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { AGAIN_MS, KEEP_MS, dropHollow, warmRound, warmTarget } from "../components/admin/warm-nav";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const O = "https://console.example";
const pages = new Set(["/admin", "/admin/users", "/admin/tickets", "/admin/costs"]);

describe("R1632 warmTarget", () => {
  test("a menu page, from anywhere else in the console", () => {
    expect(warmTarget("/admin/users", "/admin", O, pages)).toBe("/admin/users");
    expect(warmTarget("/admin/users/", "/admin", O, pages)).toBe("/admin/users");
    expect(warmTarget("/admin", "/admin/users?plan=free", O, pages)).toBe("/admin");
  });
  test("never a filter, a record, an export, the open page, a page outside the menu or the console, or a new tab", () => {
    expect(warmTarget("/admin/users?plan=free", "/admin", O, pages)).toBeNull();
    expect(warmTarget("/admin/users/u_1", "/admin/users", O, pages)).toBeNull();
    expect(warmTarget("/admin/users", "/admin", O, pages, { download: true })).toBeNull();
    expect(warmTarget("/admin/users", "/admin/users", O, pages)).toBeNull();
    expect(warmTarget("/admin/team", "/admin", O, pages)).toBeNull(); // this role cannot open it
    expect(warmTarget("/home", "/admin", O, pages)).toBeNull();
    expect(warmTarget("https://other.example/admin/users", "/admin", O, pages)).toBeNull();
    expect(warmTarget("/admin/users", "/admin", O, pages, { target: "_blank" })).toBeNull();
    expect(warmTarget("", "/admin", O, pages)).toBeNull();
  });
});

describe("R1632 the background round", () => {
  const list = ["/admin", "/admin/users", "/admin/blog"];
  test("in order, not the open page, and the same page at most once a minute", () => {
    expect(warmRound(list, "/admin", new Map(), 1e9)).toEqual(["/admin/users", "/admin/blog"]);
    expect(warmRound(list, "/admin", new Map([["/admin/users", 1e9 - AGAIN_MS + 1]]), 1e9)).toEqual(["/admin/blog"]);
    expect(warmRound(list, "/admin", new Map([["/admin/users", 1e9 - AGAIN_MS]]), 1e9)).toEqual(["/admin/users", "/admin/blog"]);
  });
});

describe("R1632 dropHollow", () => {
  const now = 1e9;
  const c = (pathname: string, kind: string, lastUsedTime: number | null) => ({ kind, lastUsedTime, url: { pathname } });
  test("a link preview and the outdated first page go; a full copy, one still good to show and other pages stay", () => {
    const m = new Map([
      ["a", c("/admin/users", "auto", null)],
      ["b", c("/admin/users", "full", null)],
      ["c", c("/admin/blog", "auto", null)],
    ]);
    dropHollow(m, "/admin/users", now);
    expect([...m.keys()]).toEqual(["b", "c"]);
    const first = (age: number) => new Map([["/admin", c("/admin", "auto", now - age)]]);
    const old = first(KEEP_MS);
    dropHollow(old, "/admin", now);
    expect(old.size).toBe(0);
    const fresh = first(10_000);
    dropHollow(fresh, "/admin", now);
    expect(fresh.size).toBe(1);
    dropHollow(undefined, "/admin", now);
  });
});

describe("R1632 wiring", () => {
  test("no menu link asks for its own preview (they queue in front of the page somebody clicked)", () => {
    for (const f of ["AdminShell", "AdminTabBar", "AdminDock", "AdminMenu", "aurora/AuroraNav", "aurora/AuroraShell"]) {
      const links = read(`components/admin/${f}.tsx`).match(/<Link\s[^\n]*/g) ?? [];
      expect(links.length).toBeGreaterThan(0);
      for (const l of links) expect(l).toStartWith("<Link prefetch={false}");
    }
  });
  test("both console designs ask ahead, and only for pages the role may open", () => {
    for (const f of ["components/admin/AdminShell.tsx", "components/admin/aurora/AuroraShell.tsx"]) {
      const s = read(f);
      expect(s).toContain("useWarmNav(path, pages, keep)");
      expect(s).toContain("onClickCapture={onClickCapture} {...warm}>");
    }
    expect(read("components/admin/AdminShell.tsx")).toContain("pages: NAV.filter((n) => can(role, n.area))");
  });
  test("an old copy is refreshed in place, and a refresh forgets every copy", () => {
    const s = read("components/admin/warm-nav.ts");
    expect(s).toContain("Date.now() - at < KEEP_MS) return;");
    expect(s).toMatch(/held\.current\.delete\(path\);\s*router\.refresh\(\);/);
    expect(s).toMatch(/onRouterRefresh\(router, \(\) => \{\s*held\.current\.clear\(\);\s*coolPages\(\);/);
    expect(s).toContain("if (saveData()) return;");
  });
  test("the script warm-up runs once per build, not once per tab", () => {
    const b = read("components/admin/AdminBoot.tsx");
    expect(b).toContain("sessionStorage.getItem(WARM_KEY) === BUILD");
    expect(b).toContain("sessionStorage.setItem(WARM_KEY, BUILD)");
  });
});
