/**
 * R1479: the studio's Live tab. Real people only: online now, active today and this week, and a dot per country, with
 * "A few" under 5 and nothing invented. Pure view rules, the counts against a throwaway database, the switch, and the
 * wiring in the source (nav gate, routes, admin card).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as core from "../lib/community/core";
import { placePoint } from "../lib/geo-points";
import { mapPoint } from "../lib/marketing/facts-map";
import { studioItems } from "../components/shell/nav-items";
import { drawerItems } from "../components/shell/MobileDrawer";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const place = (cc: string) => placePoint(cc);
const stats = (o: Partial<core.CommunityStats> = {}): core.CommunityStats => ({ online: 0, today: 0, week: 0, countries: [], at: 0, ...o });

describe("R1479 what the Live tab may say", () => {
  test("under 5 reads 'A few', zero reads 'None yet', 5 and up is exact", () => {
    expect(core.COMMUNITY_MIN).toBe(5);
    expect(core.figure(0)).toEqual({ value: null, text: "None yet" });
    expect(core.figure(1)).toEqual({ value: null, text: "A few" });
    expect(core.figure(4)).toEqual({ value: null, text: "A few" });
    expect(core.figure(5)).toEqual({ value: 5, text: "5" });
    expect(core.figure(12_345)).toEqual({ value: 12_345, text: "12,345" });
  });

  test("the headline never shows a tiny exact number", () => {
    expect(core.headline(0)).toBe("It's quiet right now");
    expect(core.headline(1)).toBe("A few people are online right now");
    expect(core.headline(4)).toBe("A few people are online right now");
    expect(core.headline(5)).toBe("5 people are online right now");
    expect(core.headline(1200)).toBe("1,200 people are online right now");
  });

  test("bad input never becomes a number: negatives, NaN, fractions, missing stats", () => {
    expect(core.figure(-3).text).toBe("None yet");
    expect(core.figure(Number.NaN).text).toBe("None yet");
    expect(core.figure(7.9)).toEqual({ value: 7, text: "7" });
    const v = core.communityView(null, place, mapPoint);
    expect(v.headline).toBe("It's quiet right now");
    expect(v.dots).toEqual([]);
    expect(v.places).toBeNull();
  });

  test("wider windows never read lower than narrower ones", () => {
    const v = core.communityView(stats({ online: 9, today: 3, week: 6 }), place, mapPoint);
    expect(v.online.value).toBe(9);
    expect(v.today.value).toBe(9);
    expect(v.week.value).toBe(9);
  });

  test("one dot per real country, sized by bucket, never a count; junk codes dropped", () => {
    const v = core.communityView(
      stats({ week: 80, countries: [{ cc: "IN", n: 60 }, { cc: "us", n: 7 }, { cc: "GB", n: 1 }, { cc: "XX", n: 3 }, { cc: "T1", n: 2 }, { cc: "ZZZ", n: 4 }, { cc: "QQ", n: 2 }, { cc: "DE", n: 0 }] }),
      place,
      mapPoint,
    );
    expect(v.dots.map((d) => [d.cc, d.size])).toEqual([["IN", 3], ["US", 2], ["GB", 1]]);
    for (const d of v.dots) {
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.x).toBeLessThanOrEqual(100);
      expect(d.y).toBeGreaterThanOrEqual(0);
      expect(d.y).toBeLessThanOrEqual(100);
      expect(Object.keys(d).sort()).toEqual(["cc", "size", "x", "y"]);
    }
    expect(v.places).toBe("Creators in 3 countries this week");
  });

  test("the same country twice (case) is one dot; one country gives no 'countries' line", () => {
    const v = core.communityView(stats({ week: 6, countries: [{ cc: "in", n: 3 }, { cc: "IN", n: 3 }] }), place, mapPoint);
    expect(v.dots).toHaveLength(1);
    expect(v.dots[0]!.size).toBe(2);
    expect(v.places).toBeNull();
  });
});

/* ------------------------------------------------------------------ counts and the switch, on a throwaway database */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;
let mod: typeof import("../lib/community/stats");
const mark = `r1479-${Date.now()}`;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  mod = await import("../lib/community/stats");
}, 60_000);
afterAll(async () => {
  await db.user.deleteMany({ where: { email: { contains: mark } } });
  await db.setting.deleteMany({ where: { key: mod.COMMUNITY_SETTING } });
  await db.$disconnect();
});

describe("R1479 counts real people by when they were last seen", () => {
  test("online, today, week and countries; sample and suspended accounts never count", async () => {
    const now = Date.now();
    const ago = (ms: number) => new Date(now - ms);
    const mk = (i: number, data: Record<string, unknown>, email = `p${i}-${mark}@example.com`) =>
      db.user.create({ data: { email, name: `P${i}`, ...data } });
    await Promise.all([
      mk(1, { lastSeenAt: ago(60_000), locCountry: "IN" }),
      mk(2, { lastSeenAt: ago(3 * 60 * 60_000), locCountry: "IN" }),
      mk(3, { lastSeenAt: ago(3 * 24 * 60 * 60_000), locCountry: "US" }),
      mk(4, { lastSeenAt: ago(10 * 24 * 60 * 60_000), locCountry: "GB" }), // older than a week
      mk(5, { lastSeenAt: ago(30_000), locCountry: null }),
      mk(6, { lastSeenAt: ago(30_000), locCountry: "FR" }, `s6-${mark}@sample.outly.test`), // admin sample data
      mk(7, { lastSeenAt: ago(30_000), locCountry: "DE", suspendedAt: ago(1000) }), // suspended
      mk(8, { lastSeenAt: null, locCountry: "JP" }), // never seen
    ]);
    const s = await mod.communityStats();
    expect(s.online).toBe(2);
    expect(s.today).toBe(3);
    expect(s.week).toBe(4);
    const by = Object.fromEntries(s.countries.map((c) => [c.cc, c.n]));
    expect(by).toEqual({ IN: 2, US: 1 });
  });

  test("the switch ships off, saves, and a bad stored value reads as off", async () => {
    expect(await mod.communityOn()).toBe(false);
    expect(await mod.saveCommunitySwitch(true)).toBe(true);
    expect(await mod.communityOn()).toBe(true);
    await db.setting.update({ where: { key: mod.COMMUNITY_SETTING }, data: { value: "{not json" } });
    const { invalidate } = await import("../lib/cache");
    invalidate(mod.COMMUNITY_SETTING);
    expect(await mod.communityOn()).toBe(false);
    expect(() => mod.CommunitySwitch.parse({ on: true, extra: 1 })).toThrow();
  });
});

/* ------------------------------------------------------------------ wiring */

describe("R1479 the tab shows only while its switch is on", () => {
  test("sidebar, dock and phone drawer list Live only with the gate", () => {
    expect(studioItems({ autoReplies: false }).some((m) => m.href === "/live")).toBe(false);
    expect(studioItems({ autoReplies: false, live: true }).some((m) => m.href === "/live")).toBe(true);
    expect(drawerItems(false, false, { autoReplies: false }).some((m) => m.href === "/live")).toBe(false);
    expect(drawerItems(true, false, { autoReplies: false, live: true }).some((m) => m.href === "/live")).toBe(true);
  });

  test("the layout passes the gate, the page refuses without it, and /live needs a session", () => {
    const layout = src("app/(studio)/layout.tsx");
    expect(layout).toContain("const liveTabP = communityOn().then((on) => on || ownerIsSuperAdmin(user.id)).catch(() => false);");
    expect(layout).toContain("live: liveTab }}>");
    const page = src("app/(studio)/live/page.tsx");
    expect(page).toContain("if (!open) notFound();");
    expect(page).toContain("communityStats().catch(() => null)");
    expect(src("middleware.ts")).toContain('"/agent", "/live", "/accounts"');
    expect(src("lib/hosts.ts")).toContain('"/agent", "/live", "/accounts"');
    expect(src("components/shell/AppChrome.tsx")).toContain('...(features.live ? [{ href: "/live"');
    expect(src("components/shell/CommandPalette.tsx")).toContain('...(features.live ? [{ id: "live"');
  });

  test("the admin switch is on Social platforms, audited, and the view never names anyone", () => {
    expect(src("app/admin/(panel)/platforms/page.tsx")).toContain("<CommunityLiveCard initial={liveTab} />");
    const route = src("app/api/admin/community/route.ts");
    expect(route).toContain('adminRoute("platforms"');
    expect(route).toContain("turned the Live tab");
    const view = src("components/community/CommunityLive.tsx");
    expect(view).not.toMatch(/\.name|email|city/);
    const stats = src("lib/community/stats.ts");
    expect(stats).toContain('by: ["locCountry"]');
    expect(stats).not.toMatch(/select:\s*\{[^}]*(name|email)/);
  });
});
