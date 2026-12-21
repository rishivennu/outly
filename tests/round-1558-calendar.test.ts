/**
 * R1558 Calendar: filters in the address, the Gallery and Day timeline helpers, and the calendar route's search,
 * batch and summary lists against the throwaway database. Setup follows p2-calendar-api.test.ts.
 * P2 calendar read route (GET /api/calendar) against the throwaway database: only the window asked for, only the
 * signed-in studio's posts, cursor pages for upcoming and undated drafts, no tokens in the account summary.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { readFileSync } from "node:fs";
import { HOURS, NO_FILTERS, atHour, byHour, captionless, defaultView, filterCount, filterParams, filterPills, hasFilters, hourOf, parseFilters, sameFilters, startHour, withFilters } from "../lib/calendar/filters";
import { shiftAnchor, visibleDays } from "../lib/calendar/range";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
const g = globalThis as unknown as { __calUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__calUser !== undefined ? g.__calUser : realGetCurrentUser()) }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let calRoute: typeof import("../app/api/calendar/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  calRoute = await import("../app/api/calendar/route");
}, 60_000);
afterAll(() => {
  delete g.__calUser;
});

let n = 0;
async function studio() {
  n++;
  const user = await db.user.create({ data: { name: "Cal", email: `cal${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `ig-${n}-${Date.now()}`, username: "u", accessToken: encrypt("tok"), refreshToken: null, tokenExpiresAt: new Date(Date.now() + 2 * 864e5), status: "connected" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "v.mp4", storageKey: `cal/${Date.now()}-${Math.random()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, width: 1080, height: 1920, status: "ready" } });
  const mk = (title: string, data: Record<string, unknown>) =>
    db.post.create({ data: { userId: user.id, mediaId: media.id, title, status: "scheduled", ...data, targets: { create: [{ platform: "instagram", socialAccountId: ig.id }] } } });
  return { user, ig, mk };
}
const as = (user: { id: string; createdAt: Date }) => (g.__calUser = { ...user, role: "owner", scope: null, joinedAt: user.createdAt });
const get = (qs: string) => calRoute.GET(new NextRequest(`http://localhost/api/calendar?${qs}`, { headers: { origin: "http://localhost", host: "localhost" } }), { params: {} } as never);
const day = (d: number, h = 10) => new Date(Date.UTC(2030, 0, d, h));
const titles = (b: { posts: { title: string }[] }) => b.posts.map((p) => p.title).sort();
const src = (f: string) => readFileSync(f, "utf8");

describe("R1558 filters in the address", () => {
  test("anything invalid is dropped, never an error", () => {
    expect(parseFilters(new URLSearchParams("q=%20%20launch%20%20reel%20&platform=instagram&account=acc_1&batch=bt_12345678&status=failed"))).toEqual({ q: "launch reel", platform: "instagram", account: "acc_1", batch: "bt_12345678", status: "failed" });
    expect(parseFilters({ platform: "myspace", account: "a b", batch: "x", status: "lost", q: ["a", "b"] })).toEqual(NO_FILTERS);
    expect(parseFilters({ q: "x".repeat(500) }).q.length).toBe(100);
  });
  test("one filter set is one URL, in a fixed order", () => {
    const f = { ...NO_FILTERS, status: "draft" as const, q: "hi there" };
    expect(filterParams(f)).toBe("q=hi+there&status=draft");
    expect(withFilters("/api/calendar?list=range", f)).toBe("/api/calendar?list=range&q=hi+there&status=draft");
    expect(withFilters("/api/calendar", NO_FILTERS)).toBe("/api/calendar");
    expect(hasFilters(NO_FILTERS)).toBe(false);
    expect(filterCount(f)).toBe(1);
    expect(sameFilters(f, { ...f })).toBe(true);
  });
  test("pills name what is on, with readable account and batch names", () => {
    const pills = filterPills({ q: "tips", platform: "youtube", account: "a1", batch: "b1234567", status: "attention" }, { account: () => "@studio", batch: () => "December drop" });
    expect(pills.map((p) => p.label)).toEqual(["Search: tips", "YouTube", "Account: @studio", "Batch: December drop", "Needs attention"]);
    expect(pills.map((p) => p.key)).toEqual(["q", "platform", "account", "batch", "status"]);
  });
  test("No caption only marks a booked post with no words anywhere", () => {
    expect(captionless({ status: "scheduled", targets: [{ caption: " ", description: null }] })).toBe(true);
    expect(captionless({ status: "scheduled", targets: [{ caption: null }, { description: "words" }] })).toBe(false);
    expect(captionless({ status: "draft", targets: [{ caption: null }] })).toBe(false);
  });
});

describe("R1558 views", () => {
  test("a phone starts on Upcoming, wider on Week, a kept view wins", () => {
    expect(defaultView(390, null)).toBe("upcoming");
    expect(defaultView(1280, null)).toBe("week");
    expect(defaultView(390, "gallery")).toBe("gallery");
    expect(defaultView(390, "nonsense")).toBe("upcoming");
  });
  test("Gallery shows the days of the month and pages a month at a time", () => {
    const d = visibleDays("gallery", "2030-02-14");
    expect(d[0]).toBe("2030-02-01");
    expect(d).toHaveLength(28);
    expect(shiftAnchor("gallery", "2030-01-31", 1)).toBe("2030-02-01");
  });
  test("the Day timeline: posts by hour in the creator's timezone, drops keep the minutes", () => {
    const ps = [
      { id: "a", scheduledAt: "2030-01-07T03:45:00Z", publishedAt: null },
      { id: "b", scheduledAt: "2030-01-07T04:15:00Z", publishedAt: null },
      { id: "c", scheduledAt: null, publishedAt: null },
    ];
    expect(hourOf(ps[0], "Asia/Kolkata")).toBe(9);
    const m = byHour(ps, "Asia/Kolkata");
    expect(m.get(9)?.map((p) => p.id)).toEqual(["a", "b"]);
    expect([...m.keys()]).toEqual([9]);
    expect(atHour("2030-01-07T03:45:00Z", "2030-01-08", 14, "Asia/Kolkata").toISOString()).toBe("2030-01-08T08:45:00.000Z");
    expect(startHour(ps, "UTC", null)).toBe(3);
    expect(startHour(ps, "UTC", 10)).toBe(9);
    expect(startHour([], "UTC", null)).toBe(8);
    expect(HOURS).toHaveLength(24);
  });
});

describe("R1558 Calendar surfaces", () => {
  test("toolbar, gallery, popover and undo keep their hooks", () => {
    const t = src("components/calendar/CalendarToolbar.tsx");
    expect(t).toContain("data-cal-toolbar");
    expect(t).toContain("lg:sticky");
    expect(src("components/calendar/GalleryView.tsx")).toContain("data-cal-gallery");
    expect(src("components/calendar/Popover.tsx")).toContain('e.key === "Escape"');
    const c = src("components/calendar/CalendarView.tsx");
    expect(c).toContain('label: "Undo"');
    expect(c).toContain("page-frame frame-wide");
    expect(c).toContain("<CalendarToolbar");
    expect(c).toContain("<SummaryChips");
    expect(c).toContain('"/api/calendar?list=summary"');
    expect(src("components/calendar/PostCard.tsx")).toContain("export function BatchPill");
    expect(src("components/calendar/SummaryChips.tsx")).toContain("aria-pressed={on}");
    for (const f of ["CalendarToolbar", "SummaryChips", "GalleryView", "Popover", "CalendarView", "QuickActions"]) {
      const s = src(`components/calendar/${f}.tsx`);
      expect(s, f).not.toMatch(/[\u2013\u2014]/);
      expect(s, f).not.toContain("transition-all");
    }
  });
});

describe("R1558 GET /api/calendar search, batches, summary", () => {
  test("search looks across every date, dated first, and filters reach the range too", async () => {
    const a = await studio();
    const b = await studio();
    await a.mk("Launch reel", { scheduledAt: day(20) });
    await a.mk("Launch teaser", { scheduledAt: day(7) });
    await a.mk("Launch notes", { status: "draft", scheduledAt: null });
    await a.mk("Other", { scheduledAt: day(7) });
    await b.mk("Launch elsewhere", { scheduledAt: day(7) });
    as(a.user);
    const s = await (await get("list=search&q=launch")).json();
    expect(s.posts.map((p: { title: string }) => p.title)).toEqual(["Launch teaser", "Launch reel", "Launch notes"]);
    const r = await (await get(`list=range&from=${day(6, 0).toISOString()}&to=${day(13, 0).toISOString()}&q=launch`)).json();
    expect(titles(r)).toEqual(["Launch teaser"]);
    const d = await (await get("list=drafts&status=draft")).json();
    expect(titles(d)).toEqual(["Launch notes"]);
  });
  test("batch choices and the batch filter are this studio's own", async () => {
    const a = await studio();
    const b = await studio();
    await a.mk("one", { scheduledAt: day(7), batchId: "batch_aaaa1111", batchName: "Week one" });
    await a.mk("two", { scheduledAt: day(8), batchId: "batch_aaaa1111", batchName: "Week one" });
    await a.mk("solo", { scheduledAt: day(9) });
    await b.mk("theirs", { scheduledAt: day(7), batchId: "batch_bbbb2222", batchName: "Theirs" });
    as(a.user);
    const bs = await (await get("list=batches")).json();
    expect(bs.batches.map((x: { id: string; name: string; count: number }) => [x.id, x.name, x.count])).toEqual([["batch_aaaa1111", "Week one", 2]]);
    const s = await (await get("list=search&batch=batch_aaaa1111")).json();
    expect(titles(s)).toEqual(["one", "two"]);
    const none = await (await get("list=search&batch=batch_bbbb2222")).json();
    expect(none.posts).toHaveLength(0);
  });
  test("summary counts only what is still to go out", async () => {
    const a = await studio();
    const soon = new Date(Date.now() + 3600_000);
    await a.mk("soon", { scheduledAt: soon });
    await a.mk("later", { scheduledAt: new Date(Date.now() + 40 * 864e5) });
    await a.mk("gone", { status: "published", scheduledAt: null, publishedAt: new Date() });
    as(a.user);
    const { summary } = await (await get("list=summary")).json();
    expect(summary.upcoming).toBe(2);
    // Today counts what goes out today, the one already published included.
    expect(summary.today).toBeGreaterThanOrEqual(1);
    expect(summary.today).toBeLessThanOrEqual(2);
    expect(summary.week).toBeGreaterThanOrEqual(summary.today);
    expect(summary.week).toBeLessThanOrEqual(3);
    expect(typeof summary.attention).toBe("number");
  });
});
