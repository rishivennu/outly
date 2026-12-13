/**
 * R1481: Facebook login without publish_video and read_insights (Meta turned both down on 12-13). read_insights comes
 * back only behind an admin switch (off by default) or for a signed-in super admin, for the review recording. The Page
 * dashboard gains the Page's own reach and impressions, named for the Page, with a dash and a plain note without them.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { AccountContext } from "../lib/social/types";

const g = globalThis as unknown as { __r1481Admin?: unknown; __cfg?: Map<string, unknown> };
// Run-wide mock: falls through to the real getAdmin unless this file's flag is set (cleared in afterAll).
const realAdminAuth = await import("../lib/admin/auth");
const realGetAdmin = realAdminAuth.getAdmin;
mock.module("../lib/admin/auth", () => ({ ...realAdminAuth, getAdmin: async () => (g.__r1481Admin !== undefined ? g.__r1481Admin : realGetAdmin()) }));

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const GRAPH = "https://graph.facebook.com/v21.0";

let keys: typeof import("../lib/social/keys");
let fb: typeof import("../lib/social/facebook");
let live: typeof import("../lib/live/facebook");
let db: typeof import("../lib/db").db;

beforeAll(async () => {
  keys = await import("../lib/social/keys");
  fb = await import("../lib/social/facebook");
  live = await import("../lib/live/facebook");
  ({ db } = await import("../lib/db"));
}, 60_000);
afterAll(() => {
  g.__r1481Admin = undefined;
  keys.__setKeys(undefined);
});

const set = (o: { pageInsights?: boolean; comments?: boolean; dms?: boolean } = {}) => keys.__setKeys({ facebook: { clientId: "fb-1481", clientSecret: "s", ...o } } as never);
const scopeOf = (url: string) => (new URL(url).searchParams.get("scope") ?? "").split(",");

describe("Facebook login scopes", () => {
  test("the base asks for neither publish_video nor read_insights", () => {
    expect(fb.FB_INSIGHTS_SCOPE).toBe("read_insights");
    for (const s of [fb.FACEBOOK_SCOPES, fb.facebookScopes(true), fb.facebookScopes(false), fb.facebookScopes(true, true)]) {
      expect(s.split(",")).not.toContain("publish_video");
      expect(s.split(",")).not.toContain("read_insights");
    }
    expect(fb.facebookScopes(false).split(",")).toEqual(["pages_show_list", "pages_read_engagement", "pages_manage_posts"]);
    expect(fb.facebookScopes(true, true, true).split(",")).toEqual([...fb.FACEBOOK_SCOPES.split(","), "pages_read_user_content", "pages_manage_engagement", "read_insights"]);
  });
  test("the switch is off unless set to true, and stored as pageInsights", () => {
    set();
    expect(keys.fbInsightsOn()).toBe(false);
    set({ pageInsights: false });
    expect(keys.fbInsightsOn()).toBe(false);
    set({ pageInsights: true });
    expect(keys.fbInsightsOn()).toBe(true);
    keys.__setKeys({ instagram: { clientId: "ig", clientSecret: "s", insights: true } } as never);
    expect(keys.fbInsightsOn()).toBe(false);
  });
  test("switch off: connect leaves read_insights out; asked for (a super admin): it is there once", async () => {
    set();
    const plain = scopeOf((await new fb.FacebookPublisher().connect("https://x.test/cb")).url);
    expect(plain).not.toContain("read_insights");
    expect(plain).not.toContain("publish_video");
    expect(plain).toContain("pages_manage_posts");
    const asked = scopeOf((await new fb.FacebookPublisher().connect("https://x.test/cb", { insights: true })).url);
    expect(asked.filter((s) => s === "read_insights")).toHaveLength(1);
    expect(asked.filter((s) => s !== "read_insights")).toEqual(plain);
  });
  test("switch on: every creator is asked; the comment and DM switches stay independent", async () => {
    set({ pageInsights: true, dms: false });
    const s = scopeOf((await new fb.FacebookPublisher().connect("https://x.test/cb")).url);
    expect(s).toContain("read_insights");
    expect(s).not.toContain("pages_messaging");
    expect(s).not.toContain("pages_read_user_content");
    set({ pageInsights: false, comments: true });
    const c = scopeOf((await new fb.FacebookPublisher().connect("https://x.test/cb")).url);
    expect(c).toContain("pages_read_user_content");
    expect(c).not.toContain("read_insights");
  });
});

describe("wiring and copy", () => {
  test("the connect route asks a super admin for read_insights while the switch is off, and keeps the Instagram line", () => {
    const route = src("app/api/accounts/[platform]/connect/route.ts");
    expect(route).toContain('const fbInsights = params.platform === "facebook" && !fbInsightsOn() && (await getAdmin())?.role === "super";');
    expect(route).toContain("...(fbInsights ? { insights: true } : {})");
    expect(route).toContain('const insights = params.platform === "instagram" && !insightsOn() && (await getAdmin())?.role === "super";');
  });
  test("the setup card lists neither scope; the admin card has the switch, off by default", () => {
    const setup = src("lib/social/platform-setup.ts");
    const fbLine = setup.split("\n").find((l) => l.trimStart().startsWith("facebook:"))!;
    expect(fbLine).not.toContain("publish_video");
    expect(fbLine).not.toContain("read_insights");
    const form = src("components/admin/PlatformKeysForm.tsx");
    expect(form).toContain("useState(saved.pageInsights === true)");
    expect(form).toContain('<Switch on={pageInsights} onChange={setPageInsights} label="Ask creators for Page insights" describedBy="facebook-insights-hint" />');
    expect(form).toContain("...(fb ? { pageInsights } : {})");
    expect(form).toContain('(fb && pageInsights ? ", read_insights" : "")');
    const card = form.slice(form.indexOf('aria-label="Facebook Page insights"'), form.indexOf("see Page insights after they reconnect Facebook once.") + 60);
    expect(card.length).toBeGreaterThan(200);
    expect(card).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("admin save", () => {
  let readConfig: typeof import("../lib/settings").readConfig;
  let PUT: typeof import("../app/api/admin/platforms/route").PUT;
  let before: { value: string } | null = null;
  const start = new Date();
  const put = async (body: Record<string, unknown>) => {
    const res = await PUT(
      new NextRequest("http://localhost/api/admin/platforms", { method: "PUT", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({}) } as never,
    );
    expect(res.status).toBe(200);
    return (await readConfig("platforms")) as Record<string, { pageInsights?: boolean; comments?: boolean }>;
  };
  beforeAll(async () => {
    g.__r1481Admin = { id: "adm-r1481", name: "R1481 admin", login: "r1481", role: "super" };
    readConfig = (await import("../lib/settings")).readConfig;
    PUT = (await import("../app/api/admin/platforms/route")).PUT;
    before = await db.setting.findUnique({ where: { key: "platforms" } });
  });
  afterAll(async () => {
    if (before) await db.setting.update({ where: { key: "platforms" }, data: { value: before.value } });
    else await db.setting.deleteMany({ where: { key: "platforms" } });
    g.__cfg?.delete("platforms");
    const ev = await db.adminEvent.findMany({ where: { href: "/admin/platforms", title: { contains: "R1481 admin" }, createdAt: { gte: start } } });
    expect(ev.some((e) => /Page insights on/.test(e.body ?? ""))).toBe(true);
    await db.adminEvent.deleteMany({ where: { id: { in: ev.map((e) => e.id) } } });
  });
  test("saving Facebook stores the switch and the live snapshot follows", async () => {
    expect((await put({ platform: "facebook", clientId: "fb-r1481", clientSecret: "sec", pageInsights: true })).facebook.pageInsights).toBe(true);
    expect(keys.fbInsightsOn()).toBe(true);
  });
  test("an Instagram save never stores it; a Facebook save without it keeps it; false turns it off", async () => {
    expect((await put({ platform: "instagram", clientId: "ig-r1481", pageInsights: true })).instagram.pageInsights).toBeUndefined();
    const kept = await put({ platform: "facebook", clientId: "fb-r1481", comments: true });
    expect(kept.facebook.pageInsights).toBe(true);
    expect(kept.facebook.comments).toBe(true);
    expect((await put({ platform: "facebook", clientId: "fb-r1481", pageInsights: false })).facebook.pageInsights).toBe(false);
    expect(keys.fbInsightsOn()).toBe(false);
  });
});

describe("Page dashboard: reach and impressions for the Page", () => {
  const acct = { id: "acc1", platformUserId: "page1", username: "Maya's Page", accessToken: "tok" } as AccountContext;
  const day = (d: number) => new Date(Date.UTC(2026, 11, d, 8)).toISOString().replace(".000Z", "+0000");
  type Handler = (url: URL) => Response | null;
  function graph(insights: Handler) {
    const urls: URL[] = [];
    globalThis.fetch = (async (input: unknown) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      urls.push(url);
      const path = url.pathname.replace("/v21.0", "");
      if (path === "/page1") return json({ id: "page1", name: "Maya's Kitchen", followers_count: 1200, fan_count: 1100, link: "https://www.facebook.com/mayaskitchen" });
      if (path === "/page1/video_reels") return json({ data: [] });
      if (path === "/page1/insights") return insights(url) ?? json({ error: { message: "unexpected" } }, 500);
      return json({ error: { message: `unexpected ${path}` } }, 500);
    }) as typeof fetch;
    return urls;
  }
  const v21: Handler = (u) => {
    const metric = u.searchParams.get("metric");
    if (u.searchParams.get("period") === "day" && metric === "page_impressions_unique,page_impressions")
      return json({ data: [
        { name: "page_impressions_unique", period: "day", values: [{ value: 40, end_time: day(11) }, { value: 60, end_time: day(12) }] },
        { name: "page_impressions", period: "day", values: [{ value: 90, end_time: day(11) }, { value: 110, end_time: day(12) }] },
      ] });
    if (u.searchParams.get("period") === "days_28" && metric === "page_impressions_unique")
      return json({ data: [{ name: "page_impressions_unique", period: "days_28", values: [{ value: 700, end_time: day(11) }, { value: 750, end_time: day(12) }] }] });
    if (u.searchParams.get("period") === "week" && metric === "page_impressions_unique")
      return json({ data: [{ name: "page_impressions_unique", period: "week", values: [{ value: 300, end_time: day(12) }] }] });
    return null;
  };

  test("with the permission: Page reach (window) and impressions (summed days), each named for the Page, plus a daily chart", async () => {
    set({ pageInsights: true });
    const urls = graph(v21);
    const d = await live.facebookDashboard(acct, 28);
    const h = Object.fromEntries(d.headline.map((x) => [x.key, x]));
    expect(d.headline.map((x) => x.key)).toEqual(["followers", "reach", "impressions", "views", "likes", "comments"]);
    expect(h.reach).toMatchObject({ label: "Page reach", value: 750, hint: "Maya's Kitchen, last 28 days" });
    expect(h.impressions).toMatchObject({ label: "Page impressions", value: 200, hint: "Maya's Kitchen, 28 days" });
    expect(d.series.map((s) => [s.key, s.label, s.points.map((p) => p.value)])).toEqual([["reach", "Page reach", [40, 60]], ["impressions", "Page impressions", [90, 110]]]);
    expect(d.series[0].points[0].date).toBe("2026-12-11");
    expect(d.notes).toEqual([]);
    expect(d.profile.name).toBe("Maya's Kitchen");
    const daily = urls.find((u) => u.pathname.endsWith("/insights") && u.searchParams.get("period") === "day")!;
    const span = Number(daily.searchParams.get("until")) - Number(daily.searchParams.get("since"));
    expect(span).toBe(28 * 86_400);
    expect(daily.searchParams.get("access_token")).toBe("tok");
  });
  test("7 days reads the week's reach; 90 days says it is the last 28", async () => {
    graph(v21);
    const w = await live.facebookDashboard(acct, 7);
    expect(w.headline.find((x) => x.key === "reach")).toMatchObject({ value: 300, hint: "Maya's Kitchen, last 7 days" });
    graph(v21);
    const q = await live.facebookDashboard(acct, 90);
    expect(q.headline.find((x) => x.key === "reach")).toMatchObject({ value: 750, hint: "Maya's Kitchen, last 28 days" });
    expect(q.headline.find((x) => x.key === "impressions")!.hint).toBe("Maya's Kitchen, 90 days");
  });
  test("a version without the impressions pair falls back to the views pair, labelled as views", async () => {
    const urls = graph((u) => {
      const metric = u.searchParams.get("metric") ?? "";
      if (metric.startsWith("page_impressions")) return json({ error: { message: "(#100) The value must be a valid insights metric", type: "OAuthException", code: 100 } }, 400);
      if (u.searchParams.get("period") === "day") return json({ data: [{ name: "page_total_media_view_unique", values: [{ value: 5, end_time: day(12) }] }, { name: "page_media_view", values: [{ value: 9, end_time: day(12) }] }] });
      return json({ data: [{ name: "page_total_media_view_unique", values: [{ value: 55, end_time: day(12) }] }] });
    });
    const d = await live.facebookDashboard(acct, 28);
    expect(d.headline.find((x) => x.key === "reach")).toMatchObject({ label: "Page reach", value: 55 });
    expect(d.headline.find((x) => x.key === "impressions")).toMatchObject({ label: "Page views", value: 9 });
    expect(urls.filter((u) => u.pathname.endsWith("/insights")).length).toBe(4);
  });
  test("without the permission and the switch off: dashes, one note naming the Page, no reconnect advice, one try only", async () => {
    set();
    const urls = graph(() => json({ error: { message: "(#10) Application does not have permission for this action", type: "OAuthException", code: 10 } }, 403));
    const d = await live.facebookDashboard(acct, 28);
    expect(d.headline.find((x) => x.key === "reach")!.value).toBeNull();
    expect(d.headline.find((x) => x.key === "impressions")!.value).toBeNull();
    expect(d.headline.find((x) => x.key === "followers")!.value).toBe(1200);
    expect(d.series).toEqual([]);
    expect(d.notes).toHaveLength(1);
    expect(d.notes[0].text).toBe("Facebook isn't sharing reach and impressions for Maya's Kitchen with Outlly yet.");
    expect(d.notes[0].text).not.toMatch(/[\u2013\u2014]/);
    // A refused permission is the same for both metric pairs, so the second pair is never asked.
    expect(urls.filter((u) => u.pathname.endsWith("/insights")).length).toBe(2);
  });
  test("switch on but not granted: the note says to reconnect once", async () => {
    set({ pageInsights: true });
    graph(() => json({ error: { message: "(#10) Application does not have permission for this action", code: 10 } }, 403));
    const d = await live.facebookDashboard(acct, 28);
    expect(d.notes.map((n) => n.text)).toEqual(["Facebook isn't sharing reach and impressions for Maya's Kitchen with Outlly yet. Reconnect Facebook once to grant the insights permission."]);
  });
  test("Reel plays missing too: still one note, naming both", async () => {
    set();
    globalThis.fetch = (async (input: unknown) => {
      const url = new URL(String(input));
      const path = url.pathname.replace("/v21.0", "");
      if (path === "/page1") return json({ id: "page1", name: "Maya's Kitchen", followers_count: 3 });
      if (path === "/page1/video_reels") return json({ data: [{ id: "r1", created_time: new Date().toISOString(), description: "Hi" }] });
      return json({ error: { message: "(#10) Application does not have permission for this action", code: 10 } }, 403);
    }) as typeof fetch;
    const d = await live.facebookDashboard(acct, 28);
    expect(d.notes.map((n) => n.text)).toEqual(["Facebook isn't sharing reach and impressions for Maya's Kitchen, or Reel plays, with Outlly yet."]);
    expect(d.posts[0].views).toBeNull();
  });
  test("the dashboard card explains impressions", () => {
    expect(src("components/analytics/PlatformDashboardView.tsx")).toContain('impressions: "Times anything from this Page came on someone\'s screen in the reporting period. One person can count more than once.",');
  });
});
