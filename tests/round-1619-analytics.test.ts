/**
 * R1619 analytics truth: the sync backs off and stops on the right failures, every stored number says what it is
 * (read, never read, not reported, account expired, last read failed), a sync gap is a gap, an expired account's
 * frozen numbers are never ranked, and the agent says "I couldn't check" instead of a wrong 0.
 */
import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { accountSyncStatus, dailyViews, gapUnsyncedDays, metaNote, metricRead, rankable, readTotal, statusLabel, targetSyncStatus, type TargetReadInput } from "../lib/analytics/read-core";
import { gapDays, knownMask } from "../lib/dashboard/pulse-core";
import { fromFirstKnown } from "../lib/dashboard/home-core";
import { diagnose, missingOf, type DiagTarget } from "../lib/agent/diagnose-core";
import { reportCsv, reportPdf, type ClientReport } from "../lib/reports/client-report";
import { weeklyIntelligence } from "../lib/intelligence/report-core";

let db: typeof import("../lib/db").db;
let sync: typeof import("../lib/analytics/sync");
let keys: typeof import("../lib/social/keys");
let rel: typeof import("../lib/reliability");
let enc: (s: string) => string;
let n = 0;

const H = 3600_000;
const DAY = 24 * H;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  keys?.__setKeys(undefined);
  rel?.__reliabilityTest.set(null);
});

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  sync = await import("../lib/analytics/sync");
  keys = await import("../lib/social/keys");
  rel = await import("../lib/reliability");
  enc = (await import("../lib/crypto")).encrypt;
}, 60_000);

function stubFetch(handler: (url: string) => Response | Promise<Response>): { urls: string[] } {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    return handler(url);
  }) as typeof fetch;
  return { urls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const igMetrics = (views: number) =>
  json({ data: [{ name: "views", total_value: { value: views } }, { name: "likes", total_value: { value: 10 } }, { name: "comments", total_value: { value: 2 } }, { name: "shares", total_value: { value: 1 } }, { name: "saved", total_value: { value: 4 } }] });
const igKeys = () => keys.__setKeys({ instagram: { clientId: "c", clientSecret: "s" } } as never);

async function account(o: { posts?: number; status?: string } = {}) {
  const tag = `${++n}-${Date.now()}`;
  const u = await db.user.create({ data: { name: `A ${tag}`, email: `r1619-an-${tag}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: u.id, storageKey: `sample/r1619-${tag}.mp4`, originalFilename: "a.mp4", mimeType: "video/mp4", size: 10, status: "ready" } });
  const acct = await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `real-ig-${tag}`, username: "me", accessToken: enc("tok-secret"), status: o.status ?? "connected" } });
  const targets = [];
  for (let i = 0; i < (o.posts ?? 1); i++) {
    const p = await db.post.create({ data: { userId: u.id, mediaId: media.id, status: "published", title: `Clip ${i}` } });
    targets.push(
      await db.postTarget.create({
        data: { postId: p.id, platform: "instagram", socialAccountId: acct.id, platformStatus: "published", platformPostId: `igpost${tag.replace("-", "x")}n${i}z`, platformUrl: `https://example.com/p/${tag}/${i}`, publishedAt: new Date(Date.now() - DAY) },
      }),
    );
  }
  return { u, acct, targets, media };
}
const state = (accountId: string) => db.accountSyncState.findUnique({ where: { accountId } });
const left = (s: { cooldownUntil: Date | null } | null, now: Date) => (s?.cooldownUntil ? s.cooldownUntil.getTime() - now.getTime() : 0);

describe("R1619 sync failure handling", () => {
  test("AUTH_EXPIRED twice with syncAuth on: needs_reconnect, and the third run asks nothing", async () => {
    igKeys();
    rel.__reliabilityTest.set({ syncAuth: true });
    const { acct } = await account();
    const f = stubFetch(() => json({ error: { message: "Invalid OAuth access token", code: 190 } }, 401));
    const t0 = new Date();
    await sync.syncMetrics({ accountIds: [acct.id], now: t0, force: true });
    expect((await db.socialAccount.findUnique({ where: { id: acct.id } }))!.status).toBe("connected");
    expect((await state(acct.id))!.authFails).toBe(1);
    const t1 = new Date(t0.getTime() + 2 * H);
    await sync.syncMetrics({ accountIds: [acct.id], now: t1, force: true });
    expect((await db.socialAccount.findUnique({ where: { id: acct.id } }))!.status).toBe("needs_reconnect");
    const asked = f.urls.length;
    expect(asked).toBeGreaterThan(0);
    await sync.syncMetrics({ accountIds: [acct.id], now: new Date(t0.getTime() + 4 * H), force: true });
    expect(f.urls.length).toBe(asked);
  });

  test("AUTH_EXPIRED with the switch off: the cooldown grows and the account stays connected", async () => {
    igKeys();
    rel.__reliabilityTest.set({ syncAuth: false });
    const { acct } = await account();
    stubFetch(() => json({ error: { message: "expired", code: 190 } }, 401));
    let now = new Date();
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      await sync.syncMetrics({ accountIds: [acct.id], now, force: true });
      waits.push(left(await state(acct.id), now));
      now = new Date(now.getTime() + 2 * DAY);
    }
    expect(waits[0]).toBe(30 * 60_000);
    expect(waits[1]).toBeGreaterThan(waits[0]);
    expect(waits[2]).toBeGreaterThan(waits[1]);
    expect((await db.socialAccount.findUnique({ where: { id: acct.id } }))!.status).toBe("connected");
  });

  test("FORBIDDEN on the first post: the other posts are not asked, and the account waits 24 h", async () => {
    igKeys();
    const { acct, targets } = await account({ posts: 3 });
    const f = stubFetch(() => json({ error: { message: "Application does not have permission for this action", code: 10 } }, 400));
    const now = new Date();
    await sync.syncMetrics({ accountIds: [acct.id], now, force: true });
    const touched = targets.filter((t) => f.urls.some((u) => u.includes(t.platformPostId!)));
    expect(touched.length).toBe(1);
    const s = await state(acct.id);
    expect(s!.lastError).toBe("FORBIDDEN");
    expect(left(s, now)).toBeGreaterThanOrEqual(24 * H);
  });

  test("three NETWORK runs back off further each time; a good run resets the count", async () => {
    igKeys();
    const { acct } = await account();
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    let now = new Date();
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      await sync.syncMetrics({ accountIds: [acct.id], now, force: true, budgetMs: 60_000 });
      waits.push(left(await state(acct.id), now));
      now = new Date(now.getTime() + 7 * H);
    }
    expect(waits[0]).toBeGreaterThan(0);
    expect(waits[1]).toBeGreaterThan(waits[0]);
    expect(waits[2]).toBeGreaterThan(waits[1]);
    expect((await state(acct.id))!.failCount).toBe(3);
    stubFetch(() => igMetrics(50));
    await sync.syncMetrics({ accountIds: [acct.id], now, force: true });
    const s = await state(acct.id);
    expect(s!.failCount).toBe(0);
    expect(s!.cooldownUntil).toBeNull();
    expect(s!.lastSyncAt?.getTime()).toBe(now.getTime());
  }, 60_000);

  test("a destination with no account is never read", async () => {
    igKeys();
    const { u, acct, media } = await account();
    const p = await db.post.create({ data: { userId: u.id, mediaId: media.id, status: "published", title: "Orphan" } });
    const orphan = await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: null, platformStatus: "published", platformPostId: `orphan${n}x${Date.now()}`, publishedAt: new Date(Date.now() - DAY) } });
    const f = stubFetch(() => igMetrics(10));
    await sync.syncMetrics({ accountIds: [acct.id], force: true });
    expect(f.urls.some((x) => x.includes(orphan.platformPostId!))).toBe(false);
    expect((await db.targetMetric.count({ where: { targetId: orphan.id } }))).toBe(0);
  });

  test("the cooldown steps", () => {
    expect(sync.syncCooldownMs("FAILING", 1)).toBe(5 * 60_000);
    expect(sync.syncCooldownMs("FAILING", 20)).toBe(6 * H);
    expect(sync.syncCooldownMs("AUTH_EXPIRED", 20)).toBe(24 * H);
    expect(sync.syncCooldownMs("FORBIDDEN", 1)).toBe(24 * H);
    expect(sync.syncCooldownMs("RATE_LIMITED", 1, 2 * H)).toBe(2 * H);
  });
});

describe("R1619 metric state", () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  const ok = { status: "connected", sync: { lastSyncAt: new Date(now - H) } };
  const base: TargetReadInput = { platform: "instagram", publishedAt: new Date(now - 3 * DAY), lastRowAt: null, checkedAt: null, lastSyncError: null, account: ok };

  test("never read: pending, no number", () => {
    expect(metricRead(base, "views", null, now)).toEqual({ value: null, status: "pending", asOf: null });
    expect(statusLabel(metricRead(base, "views", null, now), "instagram")).toBe("Not available yet");
  });
  test("read 0 views: ok and a real 0", () => {
    const r = metricRead({ ...base, lastRowAt: new Date(now - 2 * H) }, "views", 0, now);
    expect(r.status).toBe("ok");
    expect(r.value).toBe(0);
    expect(statusLabel(r, "instagram")).toBeNull();
  });
  test("a metric the platform never reports: not_exposed", () => {
    const r = metricRead({ ...base, platform: "tiktok", lastRowAt: new Date(now - H) }, "saves", 5, now);
    expect(r).toEqual({ value: null, status: "not_exposed", asOf: null });
    expect(statusLabel(r, "tiktok")).toBe("Not reported by TikTok");
    expect(readTotal("tiktok", "saves", 5)).toBeNull();
    expect(readTotal("instagram", "saves", 0)).toBe(0);
  });
  test("account needs reconnecting: expired, never rankable", () => {
    const r = metricRead({ ...base, lastRowAt: new Date(now - DAY), account: { status: "needs_reconnect", sync: ok.sync } }, "views", 900, now);
    expect(r.status).toBe("expired");
    expect(r.value).toBe(900);
    expect(rankable(r.status as "expired")).toBe(false);
    expect(statusLabel(r, "instagram")).toBe("Reconnect to update");
    expect(accountSyncStatus({ status: "connected", sync: { lastError: "AUTH_EXPIRED" } }, now)).toBe("expired");
  });
  test("last read failed: sync_failed", () => {
    const t = { ...base, lastRowAt: new Date(now - DAY), lastSyncError: "MEDIA_REJECTED", checkedAt: new Date(now - H) };
    expect(targetSyncStatus(t, now)).toBe("sync_failed");
    expect(metricRead(t, "views", 40, now).status).toBe("sync_failed");
  });
  test("metaNote names expired accounts first", () => {
    const m = (state: "ok" | "expired" | "stale") => ({ lastSyncAt: null, lastError: null, lastErrorAt: null, cooldownUntil: null, partial: false, state });
    expect(metaNote({ accounts: { a: m("ok") }, overall: { asOf: null, stale: false } })).toBeNull();
    expect(metaNote({ accounts: { a: m("expired"), b: m("stale") }, overall: { asOf: null, stale: true } })).toMatch(/^Reconnect to update: 1 account/);
    expect(metaNote({ accounts: { b: m("stale") }, overall: { asOf: null, stale: true } })).toMatch(/didn't sync lately/);
  });
});

describe("R1619 series gaps", () => {
  test("a 3 day sync gap is null on those days, a synced 0 stays 0", () => {
    const days = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"];
    const series = days.map((date) => ({ date, instagram: 0 as number | null, youtube: 0 as number | null }));
    series[4].instagram = 300;
    const out = gapUnsyncedDays(series, new Map([["instagram", ["ig1"]], ["youtube", []]]), new Map([["ig1", new Set([days[0], days[4]])]]));
    expect(out.map((r) => r.instagram)).toEqual([0, null, null, null, 300]);
    // A platform the sync doesn't track keeps its 0 on a day something synced, and is unknown on a day nothing did,
    // so the day's total is a gap too.
    expect(out.map((r) => r.youtube)).toEqual([0, null, null, null, 0]);
    expect(dailyViews(out)).toEqual([
      { date: days[0], views: 0 },
      { date: days[1], views: null },
      { date: days[2], views: null },
      { date: days[3], views: null },
      { date: days[4], views: 300 },
    ]);
  });
});

describe("R1619 Home gaps", () => {
  const days = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"];
  const ev = (synced: Record<string, string[]>, firstDay: Record<string, string>) => ({
    byPlatform: new Map([["instagram", ["ig"]], ["youtube", ["yt"]]]),
    synced: new Map(Object.entries(synced).map(([k, v]) => [k, new Set(v)])),
    firstDay: new Map(Object.entries(firstDay)),
  });
  test("a day nothing synced is a gap for every scope; one platform missing is only its own gap", () => {
    const g = gapDays(days, ["instagram", "youtube", "linkedin"], new Map(), ev({ ig: [days[0], days[2], days[3]], yt: [days[0], days[3]] }, { ig: "2026-12-01", yt: "2026-12-01" }));
    expect(g).toEqual({ all: [days[1]], instagram: [days[1]], youtube: [days[1], days[2]], linkedin: [days[1]] });
  });
  test("a row that landed keeps the day, and days before the first snapshot are not judged", () => {
    const g = gapDays(days, ["instagram", "youtube", "linkedin"], new Map([["linkedin", new Set([days[3]])]]), ev({ ig: [days[1]], yt: [days[1]] }, { ig: days[1], yt: days[1] }));
    expect(g.all).toEqual([days[2]]);
    expect(g.instagram).toEqual([days[2], days[3]]);
    expect(g.linkedin).toEqual([days[2]]);
  });
  test("the mask and the sparkline leave gap days out", () => {
    const mask = knownMask(days, { from: days[0], to: days[3], gaps: [days[1]] });
    expect(mask).toEqual([true, false, true, true]);
    expect(fromFirstKnown([5, 0, 7, 8], mask)).toEqual([5, 7, 8]);
  });
});

describe("R1619 client report printing", () => {
  const report: ClientReport = {
    workspace: "W",
    scope: "All accounts",
    rangeDays: 3,
    from: "2026-12-20T00:00:00.000Z",
    to: "2026-12-23T00:00:00.000Z",
    generatedAt: "2026-12-23T00:00:00.000Z",
    tz: "UTC",
    totals: { views: 10, likes: 1, comments: 0, shares: 0, engagement: 10 },
    previousViews: null,
    byPlatform: [{ platform: "bluesky", views: 0, engagement: 0 }],
    byAccount: [],
    daily: [
      { date: "2026-12-20", views: 10 },
      { date: "2026-12-21", views: null },
    ],
    posts: [{ title: "Sky post", platform: "bluesky", account: "@me", publishedAt: "2026-12-20T00:00:00.000Z", views: null, likes: 1, comments: 0, shares: 0, url: null }],
  };
  test("CSV leaves a not reported number empty, never 0", () => {
    const csv = reportCsv(report);
    const post = csv.split("\r\n").find((l) => l.startsWith("Sky post"))!;
    expect(post.split(",")[4]).toBe("");
    expect(csv).toContain("\r\n2026-12-21,\r\n");
  });
  test("the PDF prints with nulls in it", () => {
    const pdf = reportPdf(report);
    expect(pdf.length).toBeGreaterThan(500);
  });
});

describe("R1619 intelligence and the agent", () => {
  test("an expired account's post is not ranked as best, and the report says why", async () => {
    const svc = await import("../lib/intelligence/service");
    const { u, acct, media } = await account({ posts: 0 });
    const gone = await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `real-ig-gone-${++n}-${Date.now()}`, username: "old", accessToken: enc("t"), status: "needs_reconnect" } });
    const add = async (accountId: string, views: number) => {
      const at = new Date(Date.now() - 3 * DAY);
      const post = await db.post.create({ data: { userId: u.id, mediaId: media.id, status: "published", title: `V${views}`, format: "video", publishedAt: at } });
      const t = await db.postTarget.create({ data: { postId: post.id, platform: "instagram", socialAccountId: accountId, platformStatus: "published", publishedAt: at } });
      await db.targetMetric.create({ data: { targetId: t.id, capturedAt: new Date(at.getTime() + H), views, likes: 1, comments: 1, shares: 0, saves: 0 } });
      return t;
    };
    for (const v of [100, 120, 140, 160, 180]) await add(acct.id, v);
    const frozen = await add(gone.id, 100_000);
    const rows = await svc.loadPostRecords({ id: u.id, scope: null }, { days: 28, accountIds: null });
    expect(rows.find((r) => r.id === frozen.id)?.needsReconnect).toBe(true);
    expect(rows.filter((r) => r.needsReconnect).length).toBe(1);
    const o = await svc.overview({ id: u.id, scope: null }, { days: 28, accountIds: null, readOnly: true });
    const ranked = o.formats.flatMap((g) => g.top.map((t) => t.id));
    expect(ranked).not.toContain(frozen.id);
    expect(o.posts).toBe(6);
    expect(o.caveats?.[0]).toMatch(/^1 post was left out of the ranking: its account needs reconnecting/);
    expect(weeklyIntelligence(o).caveats.some((c) => c.startsWith("1 post was left out"))).toBe(true);
  });

  test("diagnose tells an expired account apart from a post not read yet", () => {
    const now = new Date("2026-12-29T12:00:00Z");
    const t = (id: string, expired: boolean): DiagTarget => ({ targetId: id, postId: id, title: id, platform: "instagram", format: "video", publishedAt: new Date(now.getTime() - 5 * DAY), checkedAt: null, rows: [], traits: null, ...(expired ? { expired: true } : {}) });
    const d = diagnose([t("a", true), t("b", false)], { platforms: null, format: null, focus: "why", limit: null }, { now, personal: false });
    expect(d.expired).toBe(1);
    expect(d.unsynced).toBe(1);
    const lines = missingOf(d);
    expect(lines.some((l) => l.includes("needs reconnecting, so its numbers stopped updating"))).toBe(true);
    expect(lines.some((l) => l.startsWith("1 published") && l.includes("no numbers in Outlly yet"))).toBe(true);
  });

  test("agent usage: a DB error is unavailable, not 0 credits", async () => {
    const usage = await import("../lib/agent/usage");
    const { u } = await account({ posts: 0 });
    const topups = await import("../lib/billing/topups");
    const spy = spyOn(topups, "creditsLeft").mockImplementation((() => Promise.reject(new Error("db down"))) as never);
    try {
      expect(await usage.agentReplyCreditsRead(u.id)).toBeNull();
      expect(await usage.agentReplyCredits(u.id)).toBe(0);
      const view = await usage.agentUsage(u.id, "UTC");
      expect(view.unavailable).toContain("reply_credits");
    } finally {
      spy.mockRestore();
    }
    expect(await usage.agentReplyCreditsRead(u.id)).toBe(0);
    expect(usage.UNAVAILABLE).toBe("I couldn't check that just now.");
  });
});
