import "server-only";
import { db } from "./db";
import { cached } from "./cache";
import { fromApp, previewUrl } from "./media/preview";
import { PLATFORMS, type Platform } from "./domain";
import { engagementPct, hasStoredReader, resolveRange, type RangeWindow, type StandoutPost } from "./analytics/core";
import { accountHistory, syncTimes, type SyncTimes } from "./analytics/sync";
import { gapUnsyncedDays, type AnalyticsMeta } from "./analytics/read-core";
import { analyticsMeta, syncEvidence } from "./analytics/read";
import { bestWeekday, type Coverage, type Periods } from "./analytics/trend";
import { positive } from "./dashboard/pulse-core";

export interface AnalyticsSummary {
  rangeDays: number;
  /** 1140: the exact window these numbers cover, so a custom range can be named and exported honestly. */
  window: RangeWindow;
  totals: { views: number; likes: number; comments: number; shares: number; saves: number; engagement: number };
  previous: { views: number; engagement: number };
  /** R1619: null for a platform on a day none of its accounts synced (a gap in the chart, not a 0). */
  series: ({ date: string } & Record<Platform, number | null>)[];
  /** 1140: interactions per view for each day, null on days with no views (never drawn as zero). */
  engagementSeries: { date: string; value: number | null }[];
  /**
   * 1140: follower history per account, from the daily snapshots Outlly keeps. Never summed across
   * accounts or platforms: every platform counts followers its own way.
   */
  followerHistory: { accountId: string; platform: Platform; username: string; metric: "followers" | "subscribers"; points: { date: string; value: number }[] }[];
  /** R1456: likes, comments, shares and saves per platform feed the "where engagement comes from" flow chart. */
  byPlatform: { platform: Platform; views: number; engagement: number; posts: number; connected: boolean; reader: boolean; likes: number; comments: number; shares: number; saves: number }[];
  top: { postId: string; title: string; thumbnailUrl: string | null; views: number; platform: Platform } | null;
  /** 1140: the ranked list behind "Your standout content". Ordering happens on the client. */
  standouts: StandoutPost[];
  /** Mean views per published destination in this window, for the "vs your average" comparison. */
  avgViews: number;
  /** 1154: only when the range shows a real weekday pattern (lib/analytics/trend bestWeekday). */
  bestDay: string | null;
  /** How many times a usual day's views the best day gets. */
  bestDayLift: number | null;
  /** 1154: sync coverage of this scope and the two periods, so the page only compares what is fair to compare. */
  coverage: Coverage;
  periods: Periods;
  hasData: boolean;
  /** 1037: the same numbers per connected account, for the combined view's drilldown. Biggest first. */
  byAccount: { accountId: string; platform: Platform; username: string; avatar: string | null; views: number; engagement: number; posts: number; saves: number; lastSyncAt: string | null }[];
  /** The accounts these numbers cover; null = every account. */
  accountIds: string[] | null;
  /** R1619: how fresh each covered account's numbers are (lib/analytics/read.ts). Absent when it could not be read. */
  meta?: AnalyticsMeta;
}

const STANDOUT_ROWS = 24;

/** Metrics only change when the sync job writes them, so a 60 s per-creator copy makes range switches and revisits instant. */
export async function getAnalytics(userId: string, rangeDays = 30, accountIds: string[] | null = null, opts: { from?: string | null; to?: string | null; maxDays?: number } = {}): Promise<AnalyticsSummary> {
  const ids = accountIds ? [...new Set(accountIds)].sort() : null;
  // 1140: a custom range is resolved here, inside the plan's history window, so every caller gets the
  // same clamping and the cache key names the real window rather than the request.
  const w = resolveRange({ days: rangeDays, from: opts.from, to: opts.to }, opts.maxDays ?? rangeDays);
  // R1387: the app gets direct thumbnail links and the web gets preview paths, so each keeps its own copy.
  const app = await fromApp();
  return cached(`analytics:${userId}:${w.from}:${w.to}:${ids ? ids.join(",") : "all"}:${app ? "app" : "web"}`, 60_000, () => computeAnalytics(userId, w, ids, app));
}

/** R1619: a day no account of a platform synced is a gap in its line, not a 0 (syncEvidence says which days did). */
async function gapSeries(series: AnalyticsSummary["series"], rows: { capturedAt: Date; target: { platform: string; socialAccountId: string | null } }[], w: RangeWindow) {
  const e = await syncEvidence(rows, w.from.slice(0, 10), w.to.slice(0, 10));
  if (e) gapUnsyncedDays(series, e.byPlatform, e.synced);
}

async function computeAnalytics(userId: string, w: RangeWindow, accountIds: string[] | null, app: boolean): Promise<AnalyticsSummary> {
  const since = new Date(w.from);
  const until = new Date(w.to);
  const prevSince = new Date(since.getTime() - w.days * 864e5);
  // Numbers only (10-14 perf): the post title and thumbnail used to ride along on every metric row,
  // which multiplied the payload by the number of snapshots. Only the standouts need them, fetched below.
  const rows = (
    await db.targetMetric.findMany({
      where: { capturedAt: { gte: prevSince, lt: until }, target: { post: { userId }, practice: false, ...(accountIds ? { socialAccountId: { in: accountIds } } : {}) } },
      select: { capturedAt: true, views: true, likes: true, comments: true, shares: true, saves: true, targetId: true, target: { select: { platform: true, postId: true, socialAccountId: true } } },
    })
  ).map(positive); // R1485: a negative stored row counts as 0

  const cur = rows.filter((r) => r.capturedAt >= since);
  const prev = rows.filter((r) => r.capturedAt < since);
  type Row = (typeof rows)[number];
  const sum = (rs: Row[], k: "views" | "likes" | "comments" | "shares" | "saves") => rs.reduce((a, r) => a + r[k], 0);
  const eng = (rs: Row[]) => {
    const v = sum(rs, "views");
    return v ? ((sum(rs, "likes") + sum(rs, "comments") + sum(rs, "shares") + sum(rs, "saves")) / v) * 100 : 0;
  };

  const days = new Map<string, Record<Platform, number>>();
  const dayEng = new Map<string, { views: number; acts: number }>();
  for (let t = since.getTime(); t < until.getTime(); t += 864e5) {
    const k = new Date(t).toISOString().slice(0, 10);
    days.set(k, Object.fromEntries(PLATFORMS.map((p) => [p, 0])) as Record<Platform, number>);
    dayEng.set(k, { views: 0, acts: 0 });
  }
  for (const r of cur) {
    const k = r.capturedAt.toISOString().slice(0, 10);
    const d = days.get(k);
    if (d && (PLATFORMS as readonly string[]).includes(r.target.platform)) d[r.target.platform as Platform] += r.views;
    const e = dayEng.get(k);
    if (e) {
      e.views += r.views;
      e.acts += r.likes + r.comments + r.shares + r.saves;
    }
  }
  const series: AnalyticsSummary["series"] = [...days].map(([date, v]) => ({ date, ...v }));
  await gapSeries(series, rows, w);
  // A day with no views has no engagement rate: null, so the chart leaves a gap instead of drawing 0%.
  const engagementSeries = [...dayEng].map(([date, e]) => ({ date, value: e.views ? (e.acts / e.views) * 100 : null }));

  // Per destination, which is what a "post" means here: the same video on two platforms is two rows.
  const perTarget = new Map<string, { views: number; likes: number; comments: number; shares: number; saves: number; row: Row }>();
  for (const r of cur) {
    const e = perTarget.get(r.targetId) ?? { views: 0, likes: 0, comments: 0, shares: 0, saves: 0, row: r };
    e.views += r.views;
    e.likes += r.likes;
    e.comments += r.comments;
    e.shares += r.shares;
    e.saves += r.saves;
    perTarget.set(r.targetId, e);
  }
  const ranked = [...perTarget].sort((a, b) => b[1].views - a[1].views);
  const topIds = ranked.slice(0, STANDOUT_ROWS).map(([id]) => id);

  // 1154: a weekday claim needs a pattern, judged on UTC days like the rest of the page (it used local getDay()).
  const bestWd = bestWeekday(series.filter((s) => PLATFORMS.some((p) => s[p] !== null)).map((s) => ({ date: s.date, views: PLATFORMS.reduce((a, p) => a + (s[p] ?? 0), 0) })));

  // One query for the standouts' titles, links and thumbnails (1140: a list, not just the single best).
  const targets = topIds.length
    ? await db.postTarget.findMany({
        where: { id: { in: topIds } },
        select: { id: true, postId: true, platform: true, title: true, platformUrl: true, publishedAt: true, socialAccountId: true, socialAccount: { select: { username: true } }, post: { select: { title: true, hook: true, media: { select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true } } } } },
      })
    : [];
  const byTargetId = new Map(targets.map((t) => [t.id, t]));
  const thumbs = new Map<string, string | null>();
  const withThumb = new Map(targets.flatMap((t) => (t.post.media?.thumbnailKey ? [[t.post.media.thumbnailKey, t.post.media] as const] : [])));
  await Promise.all([...withThumb].map(async ([k, m]) => thumbs.set(k, await previewUrl(m, "thumb", { app }))));
  const standouts: StandoutPost[] = topIds.flatMap((id) => {
    const t = byTargetId.get(id);
    const m = perTarget.get(id);
    if (!t || !m) return [];
    const tk = t.post.media?.thumbnailKey;
    return [{
      targetId: id,
      postId: t.postId,
      title: t.title || t.post.title || t.post.hook?.split("\n")[0] || "Untitled",
      thumbnailUrl: tk ? (thumbs.get(tk) ?? null) : null,
      platform: t.platform,
      accountId: t.socialAccountId,
      username: t.socialAccount?.username ?? null,
      url: t.platformUrl,
      publishedAt: t.publishedAt?.toISOString() ?? null,
      views: m.views,
      likes: m.likes,
      comments: m.comments,
      shares: m.shares,
      saves: m.saves,
      engagement: engagementPct(m),
    }];
  });

  const topE = ranked[0];
  const topT = topE ? byTargetId.get(topE[0]) : undefined;
  const topTk = topT?.post.media?.thumbnailKey;

  // Per account (1037). One small query for names; numbers come from the rows already loaded.
  const acctIds = [...new Set(cur.map((r) => r.target.socialAccountId).filter((x): x is string => !!x))];
  const [accts, times] = await Promise.all([
    acctIds.length ? db.socialAccount.findMany({ where: { id: { in: acctIds }, userId }, select: { id: true, platform: true, username: true, avatar: true } }) : Promise.resolve([]),
    acctIds.length ? syncTimes(acctIds).catch((): SyncTimes => ({})) : Promise.resolve({} as SyncTimes),
  ]);
  const byAccount = accts
    .filter((a) => (PLATFORMS as readonly string[]).includes(a.platform))
    .map((a) => {
      const rs = cur.filter((r) => r.target.socialAccountId === a.id);
      return {
        accountId: a.id,
        platform: a.platform as Platform,
        username: a.username,
        avatar: a.avatar,
        views: sum(rs, "views"),
        engagement: eng(rs),
        posts: new Set(rs.map((r) => r.target.postId)).size,
        saves: sum(rs, "saves"),
        lastSyncAt: times[a.id]?.lastSyncAt ?? null,
      };
    })
    .sort((a, b) => b.views - a.views);

  // 1140: follower history, per account, from Outlly's own daily snapshots. Two points at least, or the
  // chart says there is no history yet rather than drawing a line through one number.
  const histIds = accountIds ?? accts.map((a) => a.id);
  const snaps = histIds.length ? await accountHistory(histIds, w.from, w.to).catch(() => []) : [];
  const nameOf = new Map(accts.map((a) => [a.id, a]));
  const histAccts = [...new Set(snaps.map((s) => s.accountId))];
  const extra = histAccts.filter((id) => !nameOf.has(id));
  if (extra.length) for (const a of await db.socialAccount.findMany({ where: { id: { in: extra }, userId }, select: { id: true, platform: true, username: true, avatar: true } })) nameOf.set(a.id, a);
  const followerHistory = histAccts.flatMap((id) => {
    const a = nameOf.get(id);
    if (!a || !(PLATFORMS as readonly string[]).includes(a.platform)) return [];
    const points = snaps.filter((s) => s.accountId === id && typeof s.followers === "number").map((s) => ({ date: s.day, value: s.followers as number }));
    if (points.length < 2) return [];
    return [{ accountId: id, platform: a.platform as Platform, username: a.username, metric: (a.platform === "youtube" ? "subscribers" : "followers") as "followers" | "subscribers", points }];
  });

  const scope = { post: { userId }, practice: false, ...(accountIds ? { socialAccountId: { in: accountIds } } : {}) };
  // 1154: the combined scope is only as old as its youngest platform with numbers in either period (see pulse.ts).
  const live = [...new Set([...cur, ...prev].map((r) => r.target.platform))];
  const firstOf = (platform?: string) =>
    db.targetMetric
      .findFirst({ where: { target: { ...scope, ...(platform ? { platform } : {}) } }, orderBy: { capturedAt: "asc" }, select: { capturedAt: true } })
      .then((r) => r?.capturedAt.getTime() ?? null)
      .catch(() => null);
  const metaIds = accountIds ? Promise.resolve(accountIds) : db.socialAccount.findMany({ where: { userId, status: { not: "disconnected" } }, select: { id: true } }).then((xs) => xs.map((a) => a.id));
  const [connectedRows, firsts, synced, meta] = await Promise.all([
    db.socialAccount.findMany({ where: { userId, status: "connected", ...(accountIds ? { id: { in: accountIds } } : {}) }, select: { platform: true } }),
    Promise.all(live.length ? live.map((p) => firstOf(p)) : [firstOf()]),
    db.accountSyncState.aggregate({ where: { account: { userId, ...(accountIds ? { id: { in: accountIds } } : {}) } }, _max: { lastSyncAt: true } }).catch(() => null),
    metaIds.then((ids) => analyticsMeta(ids)).catch(() => undefined),
  ]);
  const connectedSet = new Set(connectedRows.map((r) => r.platform));

  return {
    rangeDays: w.days,
    window: w,
    byAccount,
    accountIds,
    ...(meta ? { meta } : {}),
    totals: { views: sum(cur, "views"), likes: sum(cur, "likes"), comments: sum(cur, "comments"), shares: sum(cur, "shares"), saves: sum(cur, "saves"), engagement: eng(cur) },
    previous: { views: sum(prev, "views"), engagement: eng(prev) },
    series,
    engagementSeries,
    followerHistory,
    byPlatform: PLATFORMS.map((p) => {
      const rs = cur.filter((r) => r.target.platform === p);
      return { platform: p, views: sum(rs, "views"), engagement: eng(rs), posts: new Set(rs.map((r) => r.target.postId)).size, connected: connectedSet.has(p), reader: hasStoredReader(p), likes: sum(rs, "likes"), comments: sum(rs, "comments"), shares: sum(rs, "shares"), saves: sum(rs, "saves") };
    }),
    top: topE
      ? {
          postId: topT?.postId ?? topE[1].row.target.postId,
          title: topT?.title || topT?.post.title || topT?.post.hook?.split("\n")[0] || "Untitled",
          thumbnailUrl: topTk ? (thumbs.get(topTk) ?? null) : null,
          views: topE[1].views,
          platform: topE[1].row.target.platform as Platform,
        }
      : null,
    standouts,
    avgViews: perTarget.size ? sum(cur, "views") / perTarget.size : 0,
    bestDay: bestWd?.day ?? null,
    bestDayLift: bestWd ? Math.round(bestWd.lift * 10) / 10 : null,
    coverage: { trackedSince: firsts.some((t) => t === null) ? null : Math.max(...(firsts as number[])), rows: cur.length, lastSync: synced?._max.lastSyncAt?.getTime() ?? null },
    periods: { curStart: since.getTime(), prevStart: prevSince.getTime(), curEnd: until.getTime() },
    hasData: cur.length > 0,
  };
}
