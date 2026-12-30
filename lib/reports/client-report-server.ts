import { fmtHandle } from "@/lib/handle";
import "server-only";
import { db } from "../db";
import { getAnalytics } from "../analytics";
import { fairPrevious } from "../analytics/trend";
import { dailyViews, readTotal } from "../analytics/read-core";
import { analyticsScope, listProfiles } from "../profiles";
import { platformName, type ClientReport } from "./client-report";
import type { SessionUser } from "../auth";
import { HttpError } from "../http";

/** Most rows a report lists. A client deck needs the standouts, not every post in a 90-day window. */
const POST_ROWS = 200;

/**
 * Gather one client report with the same scope rules as the analytics page: a member only ever sees the
 * accounts they were given, and `account` narrows to one profile they can see.
 */
export async function buildClientReport(user: Pick<SessionUser, "id" | "scope" | "name" | "timezone">, days: number, account: string | null): Promise<ClientReport> {
  const ids = await analyticsScope(user, account);
  // R1624: a report asked for profiles that are gone is refused, never made about other profiles.
  if (account && ids && !ids.length) throw new HttpError(404, "Those profiles are not connected here any more. Pick another one and download the report again.");
  const [a, profiles] = await Promise.all([getAnalytics(user.id, days, ids), listProfiles(user.id, user.scope)]);
  const now = new Date();
  const since = new Date(now.getTime() - days * 864e5);

  // Per target, summed in the database (groupBy), so a manager with 10 accounts and hundreds of posts
  // never pulls every metric snapshot into memory just to list them.
  const sums = await db.targetMetric.groupBy({
    by: ["targetId"],
    where: { capturedAt: { gte: since }, target: { post: { userId: user.id }, practice: false, ...(ids ? { socialAccountId: { in: ids } } : {}) } },
    _sum: { views: true, likes: true, comments: true, shares: true },
    orderBy: { _sum: { views: "desc" } },
    take: POST_ROWS,
  });
  const targets = sums.length
    ? await db.postTarget.findMany({
        where: { id: { in: sums.map((s) => s.targetId) } },
        select: { id: true, platform: true, title: true, platformUrl: true, publishedAt: true, socialAccount: { select: { username: true } }, post: { select: { title: true, hook: true } } },
      })
    : [];
  const byId = new Map(targets.map((t) => [t.id, t]));
  const posts = sums.flatMap((s) => {
    const t = byId.get(s.targetId);
    if (!t) return [];
    return [{
      title: t.title || t.post.title || t.post.hook || "Untitled",
      platform: t.platform,
      account: fmtHandle(t.socialAccount?.username),
      publishedAt: t.publishedAt?.toISOString() ?? null,
      // R1619: a metric the platform never reports is left empty, never printed as 0.
      views: readTotal(t.platform, "views", s._sum.views),
      likes: readTotal(t.platform, "likes", s._sum.likes),
      comments: readTotal(t.platform, "comments", s._sum.comments),
      shares: readTotal(t.platform, "shares", s._sum.shares),
      url: t.platformUrl,
    }];
  });

  const one = ids && ids.length === 1 ? profiles.find((p) => p.id === ids[0]) : null;
  const scope = one ? `${fmtHandle(one.username)} on ${platformName(one.platform)}` : ids ? `${ids.length} accounts` : "All accounts";
  return {
    workspace: user.name || "Outlly",
    scope,
    rangeDays: days,
    from: since.toISOString(),
    to: now.toISOString(),
    generatedAt: now.toLocaleString("en-GB", { timeZone: user.timezone || "UTC", dateStyle: "medium", timeStyle: "short" }),
    tz: user.timezone || "UTC",
    totals: a.totals,
    ...fairPrevious(a.totals.views, a.previous.views, a.periods, a.coverage),
    byPlatform: a.byPlatform.filter((p) => p.views > 0),
    byAccount: a.byAccount.map((x) => ({ platform: x.platform, username: fmtHandle(x.username), views: x.views, engagement: x.engagement, posts: x.posts })),
    daily: dailyViews(a.series),
    posts,
  };
}
