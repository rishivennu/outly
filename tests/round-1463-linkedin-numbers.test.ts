/**
 * R1463: LinkedIn post numbers, behind an admin switch (off by default: a member's numbers need
 * r_member_postAnalytics, which LinkedIn grants only to approved apps, and asking for it otherwise fails every
 * sign-in). Company pages read organizationalEntityShareStatistics with the pages app's rw_organization_admin.
 * While off only a super admin's own studio reads them, and nothing reads LinkedIn in the background.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

const g = globalThis as unknown as { __r1463Admin?: unknown; __cfg?: Map<string, unknown> };
const realAdminAuth = await import("../lib/admin/auth");
const realGetAdmin = realAdminAuth.getAdmin;
mock.module("../lib/admin/auth", () => ({ ...realAdminAuth, getAdmin: async () => (g.__r1463Admin !== undefined ? g.__r1463Admin : realGetAdmin()) }));

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
type Call = { url: URL; headers: Headers };
function mockFetch(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const c = { url: new URL(String(input instanceof Request ? input.url : input)), headers: new Headers(init.headers) };
    calls.push(c);
    return handler(c);
  }) as typeof fetch;
  return calls;
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const denied = () => json({ status: 403, serviceErrorCode: 100, code: "ACCESS_DENIED", message: "Not enough permissions to access: memberCreatorPostAnalytics.FINDER-entity" }, 403);
const COUNTS: Record<string, number> = { IMPRESSION: 1200, MEMBERS_REACHED: 800, REACTION: 45, COMMENT: 6, RESHARE: 3 };
const member = (c: Call) => json({ elements: [{ count: COUNTS[c.url.searchParams.get("queryType") ?? ""], metricType: { "com.linkedin.adsexternalapi.memberanalytics.v1.CreatorPostAnalyticsMetricTypeV1": c.url.searchParams.get("queryType") } }] });
const org = () => json({ elements: [{ totalShareStatistics: { impressionCount: 5000, uniqueImpressionsCount: 3100, likeCount: 120, commentCount: 14, shareCount: 9, clickCount: 77, engagement: 0.04 } }] });
const raw = (c: Call) => c.url.href.slice(c.url.href.indexOf("?") + 1);

let keys: typeof import("../lib/social/keys");
let li: typeof import("../lib/social/linkedin");
let ins: typeof import("../lib/insights/post");
let sync: typeof import("../lib/analytics/sync");
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  keys = await import("../lib/social/keys");
  li = await import("../lib/social/linkedin");
  ins = await import("../lib/insights/post");
  sync = await import("../lib/analytics/sync");
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);
afterAll(() => {
  g.__r1463Admin = undefined;
  keys.__setKeys(undefined);
});

const on = (insights?: boolean) => keys.__setKeys({ linkedin: { clientId: "li-1463", clientSecret: "s", ...(insights === undefined ? {} : { insights }) } } as never);
const scopeOf = (url: string) => (new URL(url).searchParams.get("scope") ?? "").split(" ");

let n = 0;
async function fixture(opts: { page?: boolean; superAdmin?: boolean; practice?: boolean; urn?: string } = {}) {
  n++;
  const email = `r1463-${n}-${Date.now()}@test.dev`;
  const user = await db.user.create({ data: { name: "Li", email, passwordHash: "x", ...(opts.superAdmin ? { emailVerifiedAt: new Date(), emailVerifiedFor: email } : {}) } });
  if (opts.superAdmin) await db.adminUser.create({ data: { login: email, name: "R1463 super", role: "super", passwordHash: `x-${n}` } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1463/${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", title: "Hiring in Pune" } });
  const platformUserId = opts.practice ? `mock-linkedin-r1463-${n}` : opts.page ? `urn:li:organization:9${n}` : `abcMember${n}`;
  const account = await db.socialAccount.create({ data: { userId: user.id, platform: "linkedin", platformUserId, username: opts.page ? "Outlly" : "Maya", accessToken: encrypt("tok"), status: "connected" } });
  const target = await db.postTarget.create({
    data: { postId: post.id, platform: "linkedin", socialAccountId: account.id, platformStatus: "published", platformPostId: opts.urn ?? `urn:li:share:7${n}`, practice: !!opts.practice, publishedAt: new Date() },
    include: { socialAccount: true },
  });
  return { user, account, target };
}

describe("scopes and the switch", () => {
  test("unset and false are off; true is on", () => {
    on();
    expect(keys.linkedinNumbersOn()).toBe(false);
    on(false);
    expect(keys.linkedinNumbersOn()).toBe(false);
    on(true);
    expect(keys.linkedinNumbersOn()).toBe(true);
  });
  test("a member sign-in asks for r_member_postAnalytics only while the switch is on; a page sign-in never", async () => {
    on(false);
    expect(scopeOf((await new li.LinkedInPublisher().connect("https://x.test/cb")).url)).toEqual(["openid", "profile", "email", "w_member_social"]);
    expect(scopeOf((await new li.LinkedInPublisher().connect("https://x.test/cb", { insights: true })).url)).not.toContain("r_member_postAnalytics");
    on(true);
    expect(scopeOf((await new li.LinkedInPublisher().connect("https://x.test/cb")).url)).toEqual(["openid", "profile", "email", "w_member_social", "r_member_postAnalytics"]);
    keys.__setKeys({ linkedin: { clientId: "li", clientSecret: "s", insights: true }, linkedin_pages: { clientId: "lp", clientSecret: "s" } } as never);
    expect(scopeOf((await new li.LinkedInPublisher().connect("https://x.test/cb", { kind: "page" })).url).join(" ")).toBe(li.PAGE_SCOPES);
  });
  test("the connect route never adds a LinkedIn scope for a super admin (LinkedIn has no app roles)", () => {
    const route = src("app/api/accounts/[platform]/connect/route.ts");
    expect(route).toContain('const insights = params.platform === "instagram" && !insightsOn() && (await getAdmin())?.role === "super";');
    expect(route).not.toContain("linkedinNumbersOn");
  });
  test("linkedinNumbersUsable: on for everyone, off for all but a proven super admin's own studio", async () => {
    on(false);
    const plain = await fixture();
    const boss = await fixture({ superAdmin: true });
    expect(await keys.linkedinNumbersUsable(plain.user.id)).toBe(false);
    expect(await keys.linkedinNumbersUsable(boss.user.id)).toBe(true);
    expect(await keys.linkedinNumbersUsable(null)).toBe(false);
    on(true);
    expect(await keys.linkedinNumbersUsable(plain.user.id)).toBe(true);
  });
  test("the background sync reads LinkedIn only while the switch is on", () => {
    on(false);
    expect(sync.syncablePlatforms()).toEqual(sync.SYNCABLE);
    expect(sync.SYNCABLE).not.toContain("linkedin");
    on(true);
    expect(sync.syncablePlatforms()).toEqual([...sync.SYNCABLE, "linkedin"]);
    expect(src("lib/analytics/sync.ts")).toContain("platform: { in: syncablePlatforms() }");
    expect(src("lib/analytics/refresh.ts")).toContain("const syncable = syncablePlatforms() as string[];");
    expect(src("lib/pip/tools-analytics.ts")).toContain("const syncable = syncablePlatforms() as string[];");
  });
});

describe("linkedinPostNumbers request shapes", () => {
  test("a member share: one TOTAL call per number, versioned REST headers, the urn encoded inside the entity", async () => {
    const calls = mockFetch(member);
    const out = await li.linkedinPostNumbers("tok", "abcMember", "urn:li:share:7100");
    expect(out).toEqual({ impressions: 1200, reach: 800, likes: 45, comments: 6, shares: 3, clicks: null });
    expect(calls.map((c) => c.url.searchParams.get("queryType")).sort()).toEqual(["COMMENT", "IMPRESSION", "MEMBERS_REACHED", "REACTION", "RESHARE"]);
    for (const c of calls) {
      expect(c.url.origin + c.url.pathname).toBe("https://api.linkedin.com/rest/memberCreatorPostAnalytics");
      expect(raw(c)).toContain("q=entity&entity=(share:urn%3Ali%3Ashare%3A7100)&queryType=");
      expect(c.url.searchParams.get("aggregation")).toBe("TOTAL");
      expect(c.headers.get("authorization")).toBe("Bearer tok");
      expect(c.headers.get("linkedin-version")).toMatch(/^\d{6}$/);
      expect(c.headers.get("x-restli-protocol-version")).toBe("2.0.0");
    }
  });
  test("a member ugcPost uses the ugc entity", async () => {
    const calls = mockFetch(member);
    await li.linkedinPostNumbers("tok", "abcMember", "urn:li:ugcPost:7200");
    expect(raw(calls[0]!)).toContain("entity=(ugc:urn%3Ali%3AugcPost%3A7200)");
  });
  test("a company page asks share statistics once, with shares or ugcPosts by the urn's kind", async () => {
    let calls = mockFetch(org);
    expect(await li.linkedinPostNumbers("tok", "urn:li:organization:42", "urn:li:share:7300")).toEqual({ impressions: 5000, reach: 3100, likes: 120, comments: 14, shares: 9, clicks: 77 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe("/rest/organizationalEntityShareStatistics");
    expect(raw(calls[0]!)).toBe("q=organizationalEntity&organizationalEntity=urn%3Ali%3Aorganization%3A42&shares=List(urn%3Ali%3Ashare%3A7300)");
    calls = mockFetch(org);
    await li.linkedinPostNumbers("tok", "urn:li:organization:42", "urn:li:ugcPost:7301");
    expect(raw(calls[0]!)).toContain("&ugcPosts=List(urn%3Ali%3AugcPost%3A7301)");
  });
  test("a number LinkedIn leaves out stays null, never zero", async () => {
    mockFetch((c) => (c.url.searchParams.get("queryType") === "MEMBERS_REACHED" ? json({ elements: [] }) : member(c)));
    expect((await li.linkedinPostNumbers("tok", "m", "urn:li:share:1")).reach).toBeNull();
    mockFetch(() => json({ elements: [{ totalShareStatistics: { impressionCount: 10 } }] }));
    expect(await li.linkedinPostNumbers("tok", "urn:li:organization:1", "urn:li:share:1")).toEqual({ impressions: 10, reach: null, likes: null, comments: null, shares: null, clicks: null });
  });
  test("an empty page answer is a soft refusal, not a deleted post; an unknown id is refused with no call", async () => {
    mockFetch(() => json({ elements: [] }));
    const e = (await li.linkedinPostNumbers("tok", "urn:li:organization:1", "urn:li:share:1").catch((x) => x)) as { code: string; gone?: boolean };
    expect(e.code).toBe("UNKNOWN");
    expect(e.gone).toBeUndefined();
    const calls = mockFetch(member);
    expect(((await li.linkedinPostNumbers("tok", "m", "urn:li:video:9").catch((x) => x)) as { code: string }).code).toBe("MEDIA_REJECTED");
    expect(calls).toHaveLength(0);
  });
  test("a scope LinkedIn has not granted answers FORBIDDEN, an expired token AUTH_EXPIRED", async () => {
    mockFetch(denied);
    expect(((await li.linkedinPostNumbers("tok", "m", "urn:li:share:1").catch((x) => x)) as { code: string }).code).toBe("FORBIDDEN");
    mockFetch(() => json({ status: 401, code: "EXPIRED_ACCESS_TOKEN", message: "The token used in the request has expired" }, 401));
    expect(((await li.linkedinPostNumbers("tok", "m", "urn:li:share:1").catch((x) => x)) as { code: string }).code).toBe("AUTH_EXPIRED");
  });
});

describe("the insights sheet", () => {
  test("CAN lists what LinkedIn can give; SUPPORTED holds it behind the switch", () => {
    expect(ins.CAN.linkedin).toEqual(["views", "reach", "likes", "comments", "shares", "engagementRate"]);
    expect(src("lib/insights/post.ts")).toContain('const liOff = platform === "linkedin" && !(await linkedinNumbersUsable(t.socialAccount?.userId));');
  });
  test("switch off: a creator's LinkedIn post says it has no numbers here and LinkedIn is never called", async () => {
    on(false);
    const { target } = await fixture();
    const calls = mockFetch(member);
    const r = await ins.targetInsights(target);
    expect(r.status).toBe("unavailable");
    expect(r.message).toBe("Outlly can't read per-post analytics from LinkedIn yet. Open the post on LinkedIn to see them.");
    expect(calls).toHaveLength(0);
  });
  test("switch off, super admin's own company page: live numbers, impressions as views, clicks in a note", async () => {
    on(false);
    const { target } = await fixture({ superAdmin: true, page: true });
    mockFetch(org);
    const r = await ins.targetInsights(target);
    expect(r.status).toBe("live");
    expect(r.metrics).toMatchObject({ views: 5000, reach: 3100, likes: 120, comments: 14, shares: 9 });
    expect(r.metrics.engagementRate).toBeGreaterThan(0);
    expect(r.unavailable).toContain("saves");
    expect(r.unavailable).not.toContain("views");
    expect(r.notes.join(" ")).toContain("LinkedIn counts views as impressions and every reaction as a like.");
    expect(r.notes.join(" ")).toContain("77 clicks");
    expect(r.supported).toEqual(ins.CAN.linkedin);
  });
  test("switch off, super admin's own member post refused: says profile numbers aren't open yet, not 'reconnect'", async () => {
    on(false);
    const { target } = await fixture({ superAdmin: true });
    mockFetch(denied);
    const r = await ins.targetInsights(target);
    expect(r.status).toBe("error");
    expect(r.code).toBe("FORBIDDEN");
    expect(r.message).toBe("LinkedIn numbers for profile posts aren't open on Outlly yet. Company page posts show theirs.");
  });
  test("switch on: every creator's member post is live; a refusal asks for one reconnect", async () => {
    on(true);
    const { target } = await fixture();
    mockFetch(member);
    const r = await ins.targetInsights(target);
    expect(r.status).toBe("live");
    expect(r.metrics).toMatchObject({ views: 1200, reach: 800, likes: 45, comments: 6, shares: 3 });
    mockFetch(denied);
    const d = await ins.targetInsights(target);
    expect(d.message).toBe("LinkedIn didn't give Outlly permission to read this post's insights. Reconnect it once to allow it.");
  });
  test("a practice LinkedIn post stays practice with the switch on", async () => {
    on(true);
    const { target } = await fixture({ practice: true });
    const calls = mockFetch(member);
    expect((await ins.targetInsights(target)).status).toBe("practice");
    expect(calls).toHaveLength(0);
  });
  test("live numbers are stored like any platform's (snapshotTarget writes the first row)", async () => {
    on(true);
    const { target } = await fixture();
    mockFetch(member);
    const r = await ins.targetInsights(target);
    await ins.snapshotTarget(r);
    const row = await db.targetMetric.findFirst({ where: { targetId: target.id } });
    expect(row).toMatchObject({ views: 1200, likes: 45, comments: 6, shares: 3 });
  });
});

describe("wiring and copy", () => {
  test("the admin card has the switch, off by default, saves it for LinkedIn, and the scopes line follows it", () => {
    const form = src("components/admin/PlatformKeysForm.tsx");
    expect(form).toContain('const li = p === "linkedin";');
    expect(form).toContain('<Switch on={insights} onChange={setInsights} label="Show LinkedIn post numbers" describedBy="linkedin-numbers-hint" />');
    expect(form).toContain("...(ig || li ? { insights } : {})");
    expect(form).toContain("li && insights ? `${baseScopes}, r_member_postAnalytics`");
    expect(form).toContain('role="group" aria-label="LinkedIn post numbers"');
  });
  test("new copy has no dashes", () => {
    const form = src("components/admin/PlatformKeysForm.tsx");
    const card = form.slice(form.indexOf("Show LinkedIn post numbers") - 300, form.indexOf("company pages need no reconnect.") + 40);
    const post = src("lib/insights/post.ts");
    const copy = post.slice(post.indexOf("async function linkedin("), post.indexOf("const FETCH"));
    for (const w of [card, copy, "LinkedIn numbers for profile posts aren't open on Outlly yet. Company page posts show theirs."]) expect(w).not.toMatch(/[\u2013\u2014]/);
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
    return (await readConfig("platforms")) as Record<string, { insights?: boolean }>;
  };
  beforeAll(async () => {
    g.__r1463Admin = { id: "adm-r1463", name: "R1463 admin", login: "r1463", role: "super" };
    readConfig = (await import("../lib/settings")).readConfig;
    PUT = (await import("../app/api/admin/platforms/route")).PUT;
    before = await db.setting.findUnique({ where: { key: "platforms" } });
  });
  afterAll(async () => {
    if (before) await db.setting.update({ where: { key: "platforms" }, data: { value: before.value } });
    else await db.setting.deleteMany({ where: { key: "platforms" } });
    g.__cfg?.delete("platforms");
    const ev = await db.adminEvent.findMany({ where: { href: "/admin/platforms", title: { contains: "R1463 admin" }, createdAt: { gte: start } } });
    expect(ev.some((e) => /LinkedIn: .*post numbers on/.test(e.body ?? ""))).toBe(true);
    await db.adminEvent.deleteMany({ where: { id: { in: ev.map((e) => e.id) } } });
  });
  test("saving LinkedIn stores the switch and the live snapshot follows", async () => {
    expect((await put({ platform: "linkedin", clientId: "li-r1463", clientSecret: "sec", insights: true })).linkedin.insights).toBe(true);
    expect(keys.linkedinNumbersOn()).toBe(true);
  });
  test("a Facebook save never stores insights; a LinkedIn save without it keeps it; false turns it off", async () => {
    expect((await put({ platform: "facebook", clientId: "fb-r1463", insights: true })).facebook.insights).toBeUndefined();
    expect((await put({ platform: "linkedin", clientId: "li-r1463" })).linkedin.insights).toBe(true);
    expect((await put({ platform: "linkedin", clientId: "li-r1463", insights: false })).linkedin.insights).toBe(false);
    expect(keys.linkedinNumbersOn()).toBe(false);
  });
});

describe("review fixes", () => {
  test("a member refusal costs one call, not five (impressions is asked first and alone)", async () => {
    const calls = mockFetch(denied);
    const e = (await li.linkedinPostNumbers("tok", "m", "urn:li:share:1").catch((x) => x)) as { code: string };
    expect(e.code).toBe("FORBIDDEN");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get("queryType")).toBe("IMPRESSION");
  });
  test("LinkedIn's real scope refusal body stays FORBIDDEN, never AUTH_EXPIRED", async () => {
    mockFetch(() => json({ serviceErrorCode: 100, code: "ACCESS_DENIED", message: "Not enough permissions to access: memberCreatorPostAnalytics.FINDER-entity.20261101", status: 403 }, 403));
    expect(((await li.linkedinPostNumbers("tok", "m", "urn:li:share:1").catch((x) => x)) as { code: string }).code).toBe("FORBIDDEN");
  });
  test("sync, switch on: a member refusal stops and cools that account after one post", async () => {
    on(true);
    const { account } = await fixture();
    const post2 = await db.post.create({ data: { userId: account.userId, mediaId: (await db.media.findFirstOrThrow({ where: { userId: account.userId } })).id, status: "published", title: "Second" } });
    await db.postTarget.create({ data: { postId: post2.id, platform: "linkedin", socialAccountId: account.id, platformStatus: "published", platformPostId: "urn:li:share:99", publishedAt: new Date() } });
    const calls = mockFetch(denied);
    const rep = await sync.syncMetrics({ accountIds: [account.id], force: true, budgetMs: 20_000 });
    const out = rep.outcomes.find((o) => o.accountId === account.id);
    expect(out).toMatchObject({ ok: false, code: "FETCH_FAILED" });
    expect(calls.filter((c) => c.url.pathname.includes("memberCreatorPostAnalytics"))).toHaveLength(1);
    const st = await db.accountSyncState.findUnique({ where: { accountId: account.id } });
    expect(st?.lastError).toBe("FORBIDDEN");
    expect(st?.cooldownUntil?.getTime() ?? 0).toBeGreaterThan(Date.now());
  });
  test("sync, switch off: LinkedIn accounts are not candidates at all", async () => {
    on(false);
    const { account } = await fixture();
    const calls = mockFetch(member);
    const rep = await sync.syncMetrics({ accountIds: [account.id], force: true, budgetMs: 5_000 });
    expect(rep.outcomes.find((o) => o.accountId === account.id)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
  test("an empty page answer leaves the post unflagged (never missing)", async () => {
    on(true);
    const { target } = await fixture({ page: true });
    mockFetch(() => json({ elements: [] }));
    const r = await ins.targetInsights(target);
    expect(r.status).toBe("error");
    expect(r.code).toBe("UNKNOWN");
    const row = await db.postTarget.findUniqueOrThrow({ where: { id: target.id } });
    expect(row.missingSince).toBeNull();
  });
});
