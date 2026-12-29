import "server-only";
import { db } from "../db";
import { cachedStale } from "../cache";
import { fromApp, previewUrl } from "../media/preview";
import { PLATFORMS } from "../domain";
import { bucket, dayKey, dayKeys, gapDays, knownDays, unionKnown, type KnownDays, type PlatformHealth, type Pulse, type PulseRange, type TopPost } from "./pulse-core";
import type { Coverage } from "../analytics/trend";
import { syncEvidence } from "../analytics/read";

/**
 * Same 60 s per-creator copy as Analytics: metrics only change when the sync job writes them. 1142: a copy up to
 * 15 minutes old answers at once while a fresh one loads behind it, so opening Home never waits on these queries
 * twice in a row on the same server. Deleting a post clears it (lib/posts/delete.ts).
 */
export const PULSE_FRESH_MS = 60_000;
export const PULSE_STALE_MS = 15 * 60_000;
export async function getPulse(userId: string, days: PulseRange, accountIds: string[] | null): Promise<Pulse> {
  const ids = accountIds ? [...new Set(accountIds)].sort() : null;
  // R1387: decided here, inside the request, because a stale copy refreshes after the response has gone.
  const app = await fromApp();
  return cachedStale(`pulse:${userId}:${days}:${ids ? ids.join(",") : "all"}:${app ? "app" : "web"}`, PULSE_FRESH_MS, PULSE_STALE_MS, () => compute(userId, days, ids, app));
}

async function compute(userId: string, days: PulseRange, accountIds: string[] | null, app: boolean): Promise<Pulse> {
  const now = Date.now();
  const since = new Date(now - 2 * days * 864e5 - 864e5); // a day of slack: the oldest day key starts before `since`
  const acct = accountIds ? { socialAccountId: { in: accountIds } } : {};
  const [metrics, sent, accounts] = await Promise.all([
    db.targetMetric.findMany({
      where: { capturedAt: { gte: since }, target: { post: { userId }, practice: false, ...acct } },
      select: { capturedAt: true, views: true, likes: true, comments: true, shares: true, target: { select: { platform: true, postId: true, socialAccountId: true } } },
    }),
    db.postTarget.findMany({
      where: { publishedAt: { gte: since }, platformStatus: "published", practice: false, post: { userId }, ...acct },
      select: { publishedAt: true, platform: true },
    }),
    db.socialAccount.findMany({ where: { userId, status: { not: "disconnected" }, ...(accountIds ? { id: { in: accountIds } } : {}) }, select: { platform: true, status: true, createdAt: true, tokenExpiresAt: true, refreshToken: true, syncState: { select: { lastSyncAt: true, lastError: true } } } }),
  ]);
  const seen = new Set<string>([...accounts.map((a) => a.platform), ...metrics.map((m) => m.target.platform)]);
  const platforms = PLATFORMS.filter((p) => seen.has(p));
  const b = bucket(
    now,
    days,
    platforms,
    metrics.map((m) => ({ at: m.capturedAt.getTime(), platform: m.target.platform, postId: m.target.postId, views: m.views, likes: m.likes, comments: m.comments, shares: m.shares })),
    sent.map((s) => ({ at: s.publishedAt!.getTime(), platform: s.platform })),
  );

  // 1154: coverage per scope. When Outlly started counting (the oldest row ever, not just in this window), how many
  // rows landed in the current period, and the newest sync that confirmed numbers. One indexed lookup per platform.
  const curStart = Date.parse(`${b.dates[0]}T00:00:00Z`);
  const prevStart = curStart - days * 864e5;
  const firstRow = (platform?: string) =>
    db.targetMetric
      .findFirst({ where: { target: { post: { userId }, practice: false, ...acct, ...(platform ? { platform } : {}) } }, orderBy: { capturedAt: "asc" }, select: { capturedAt: true } })
      .then((r) => r?.capturedAt.getTime() ?? null)
      .catch(() => null);
  const firsts = await Promise.all([firstRow(), ...platforms.map((p) => firstRow(p))]);
  const cov: Record<string, Coverage> = {};
  // "All" is only as old as its youngest platform with numbers in either period: a platform that started counting
  // recently would otherwise inflate the current period while the oldest platform claims a full history.
  const withRows = platforms.map((p, i) => (metrics.some((m) => m.target.platform === p) ? firsts[i + 1] : undefined)).filter((t) => t !== undefined);
  const allSince = withRows.length ? (withRows.some((t) => t === null) ? null : Math.max(...(withRows as number[]))) : firsts[0];
  ["all", ...platforms].forEach((k, i) => {
    const inScope = (pl: string) => k === "all" || pl === k;
    const syncs = accounts.filter((a) => inScope(a.platform)).map((a) => a.syncState?.lastSyncAt?.getTime() ?? 0).filter(Boolean);
    cov[k] = {
      trackedSince: k === "all" ? allSince : firsts[i],
      rows: metrics.filter((m) => inScope(m.target.platform) && m.capturedAt.getTime() >= curStart).length,
      lastSync: syncs.length ? Math.max(...syncs) : null,
    };
  });

  // R1606: the days with real numbers per scope, and how each platform's connections stand.
  const newest = (pl?: string) => {
    const ts = metrics.filter((m) => !pl || m.target.platform === pl).map((m) => m.capturedAt.getTime());
    return ts.length ? Math.max(...ts) : null;
  };
  const known: Record<string, KnownDays> = {};
  platforms.forEach((pl, i) => {
    const mine = accounts.filter((a) => a.platform === pl);
    known[pl] = knownDays([firsts[i + 1], ...mine.map((a) => a.createdAt.getTime())], [newest(pl), ...mine.map((a) => a.syncState?.lastSyncAt?.getTime() ?? null)]);
  });
  known.all = platforms.length ? unionKnown(platforms.map((pl) => known[pl])) : knownDays([firsts[0]], [newest()]);
  // R1619: a day inside the span that nothing synced is a gap in the line, not a 0.
  const span = dayKeys(now, 2 * days);
  const evidence = await syncEvidence(metrics, span[0], dayKey(now + 864e5)).catch(() => null);
  if (evidence) {
    const rowDays = new Map<string, Set<string>>();
    for (const m of metrics) (rowDays.get(m.target.platform) ?? rowDays.set(m.target.platform, new Set()).get(m.target.platform)!).add(dayKey(m.capturedAt.getTime()));
    for (const [k, gaps] of Object.entries(gapDays(span, platforms, rowDays, evidence))) if (gaps.length && known[k]) known[k] = { ...known[k], gaps };
  }
  const health: Record<string, PlatformHealth> = {};
  for (const pl of platforms) {
    const mine = accounts.filter((a) => a.platform === pl);
    const expired = mine.filter((a) => a.status === "needs_reconnect" || a.syncState?.lastError === "AUTH_EXPIRED" || (!a.refreshToken && a.tokenExpiresAt !== null && a.tokenExpiresAt.getTime() <= now)).length;
    const err = mine.map((a) => a.syncState?.lastError).find((e) => e && e !== "AUTH_EXPIRED" && e !== "PARTIAL" && e !== "RATE_LIMITED") ?? null;
    const syncs = mine.map((a) => a.syncState?.lastSyncAt?.getTime() ?? 0).filter(Boolean);
    health[pl] = { accounts: mine.length, expired, error: err, lastSync: syncs.length ? Math.max(...syncs) : null };
  }

  // Top five overall and per platform; one query and one signing batch for every post that made a list.
  const lists: Record<string, typeof b.ranked> = { all: b.ranked.slice(0, 5) };
  for (const p of platforms) lists[p] = b.ranked.filter((r) => r.platform === p).slice(0, 5);
  const postIds = [...new Set(Object.values(lists).flat().map((r) => r.postId))];
  const posts = postIds.length
    ? await db.post.findMany({ where: { id: { in: postIds }, userId }, select: { id: true, title: true, hook: true, media: { select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true } } } })
    : [];
  const thumbs = new Map(
    await Promise.all(
      posts.map(async (p) => {
        const url = p.media?.thumbnailKey ? await previewUrl(p.media, "thumb", { app }) : null;
        return [p.id, url] as const;
      }),
    ),
  );
  const byId = new Map(posts.map((p) => [p.id, p]));
  const top: Record<string, TopPost[]> = {};
  for (const [k, rs] of Object.entries(lists))
    top[k] = rs.filter((r) => byId.has(r.postId)).map((r) => ({ postId: r.postId, platform: r.platform, views: r.views, title: byId.get(r.postId)!.title ?? byId.get(r.postId)!.hook ?? "Untitled", thumbnailUrl: thumbs.get(r.postId) ?? null }));

  return { days, dates: b.dates, platforms, cur: b.cur, prev: b.prev, top, hasData: metrics.length > 0 || sent.length > 0, cov, periods: { curStart, prevStart }, known, health };
}
