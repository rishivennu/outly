import { fmtHandle } from "@/lib/handle";
import "server-only";
import { httpFailure } from "../social/types";
import type { AccountContext } from "../social/types";
// The keys snapshot is loaded upstream (lib/live/index.ts platformDashboard) before any reader runs.
import { fbInsightsOn } from "../social/keys";
import type { Headline, LivePost, PlatformDashboard, Series } from "./types";

// Facebook Page dashboard. The connected account IS the Page (platformUserId = Page id, token = Page token),
// so everything here is read with that token. Page reach and impressions (R1481) and per-Reel plays need
// read_insights; without it those numbers show a dash and a note says why.
const G = "https://graph.facebook.com/v21.0";

async function fb<T>(path: string, token: string, what: string): Promise<T> {
  const r = await fetch(`${G}${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, what);
  return (await r.json()) as T;
}

type Page = { id: string; name: string; username?: string; link?: string; about?: string; fan_count?: number; followers_count?: number; picture?: { data?: { url?: string } } };
type Count = { summary?: { total_count?: number } };
type Reel = { id: string; title?: string; description?: string; created_time: string; permalink_url?: string; length?: number; picture?: string; likes?: Count; comments?: Count };
type VideoInsights = { data: { name: string; values?: { value: number | Record<string, number> }[] }[] };
type PageInsights = { data?: { name: string; period?: string; values?: { value?: number | Record<string, number>; end_time?: string }[] }[] };

/**
 * R1481: the Page's own reach (people) and impressions (times on screen), the numbers Meta's read_insights review asks to
 * see. Graph v21 names them page_impressions_unique and page_impressions; the newer "views" pair is the fallback for a
 * version that has retired them. Each pair is one request, so a missing permission costs two calls at most.
 */
export const PAGE_METRICS = [
  { reach: "page_impressions_unique", seen: "page_impressions", seenLabel: "Page impressions" },
  { reach: "page_total_media_view_unique", seen: "page_media_view", seenLabel: "Page views" },
] as const;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Daily values for the window plus the window's own reach (people are counted once, so daily reach can't be added up). */
export async function facebookPageInsights(page: string, token: string, rangeDays: number, now = Date.now()) {
  const until = Math.floor(now / 1000);
  const since = until - rangeDays * 86_400;
  // Facebook keeps a unique count for a week or 28 days; a 90-day window shows the last 28 days and says so.
  const period = rangeDays <= 7 ? "week" : "days_28";
  let last: unknown = null;
  for (const m of PAGE_METRICS) {
    try {
      const [daily, window] = await Promise.all([
        fb<PageInsights>(`/${page}/insights?metric=${m.reach},${m.seen}&period=day&since=${since}&until=${until}`, token, "facebook page insights"),
        fb<PageInsights>(`/${page}/insights?metric=${m.reach}&period=${period}`, token, "facebook page reach"),
      ]);
      const points = (name: string) =>
        (daily.data?.find((d) => d.name === name)?.values ?? []).flatMap((v) => (num(v.value) !== null && v.end_time ? [{ date: v.end_time.slice(0, 10), value: num(v.value)! }] : []));
      const reachDaily = points(m.reach);
      const seenDaily = points(m.seen);
      const vals = window.data?.find((d) => d.name === m.reach)?.values ?? [];
      return {
        reach: num(vals[vals.length - 1]?.value),
        reachDays: period === "week" ? 7 : 28,
        seen: seenDaily.length ? seenDaily.reduce((a, p) => a + p.value, 0) : null,
        seenLabel: m.seenLabel,
        series: [
          ...(reachDaily.length ? [{ key: "reach", label: "Page reach", points: reachDaily }] : []),
          ...(seenDaily.length ? [{ key: "impressions", label: m.seenLabel, points: seenDaily }] : []),
        ] as Series[],
      };
    } catch (e) {
      last = e;
      // Only an unknown metric is worth the second pair; a refused permission or token is the same for both.
      const t = String((e as { technical?: string })?.technical ?? e);
      if (!/\(#100\)|invalid.*metric|metric.*invalid|valid insights metric/i.test(t)) break;
    }
  }
  throw last;
}

const abs = (u?: string) => (u ? (u.startsWith("http") ? u : `https://www.facebook.com${u}`) : null);

export async function facebookDashboard(acct: AccountContext, rangeDays = 28): Promise<Omit<PlatformDashboard, "suggestions">> {
  const t = acct.accessToken;
  const page = acct.platformUserId;
  const notes: PlatformDashboard["notes"] = [];

  const pageP = fb<Page>(`/${page}?fields=id,name,username,link,about,fan_count,followers_count,picture{url}`, t, "facebook page");
  const reelsP = fb<{ data?: Reel[] }>(
    `/${page}/video_reels?fields=id,title,description,created_time,permalink_url,length,picture,likes.summary(true).limit(0),comments.summary(true).limit(0)&limit=24`,
    t,
    "facebook reels",
  ).catch(() =>
    // Some Pages refuse the like/comment summaries; the list alone is still worth showing.
    fb<{ data?: Reel[] }>(`/${page}/video_reels?fields=id,title,description,created_time,permalink_url,length,picture&limit=24`, t, "facebook reels"),
  );
  const pageInsP = facebookPageInsights(page, t, rangeDays);
  const insightsP = reelsP.then((r) =>
    Promise.allSettled((r.data ?? []).slice(0, 12).map((v) => fb<VideoInsights>(`/${v.id}/video_insights?metric=fb_reels_total_plays,post_impressions_unique,post_video_avg_time_watched`, t, "facebook reel insights"))),
  );
  const [pageR, reelsR, insightsR, pageInsR] = await Promise.allSettled([pageP, reelsP, insightsP, pageInsP]);
  // The Page itself failing means the token is the problem: report that error (it decides "reconnect" vs "try later").
  if (pageR.status === "rejected") throw pageR.reason;
  const p = pageR.value;

  let reels: Reel[] = [];
  if (reelsR.status === "fulfilled") reels = reelsR.value.data ?? [];
  else notes.push({ level: "warning", text: "Facebook didn't return your Reels this time.", detail: (reelsR.reason as { technical?: string })?.technical ?? String(reelsR.reason) });

  const insights = insightsR.status === "fulfilled" ? insightsR.value : [];
  const missed = insights.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  const pageIns = pageInsR.status === "fulfilled" ? pageInsR.value : null;
  // R1481: while the insights switch is off creators aren't asked for read_insights, so a reconnect would not help them.
  const fix = fbInsightsOn() ? " Reconnect Facebook once to grant the insights permission." : "";
  const noPlays = missed.length > 0 && missed.length === insights.length;
  if (!pageIns)
    notes.push({
      level: "info",
      text: `Facebook isn't sharing reach and impressions for ${p.name}${noPlays ? ", or Reel plays," : ""} with Outlly yet.${fix}`,
      detail: ((pageInsR as PromiseRejectedResult).reason as { technical?: string })?.technical ?? String((pageInsR as PromiseRejectedResult).reason),
    });
  if (missed.length && !(noPlays && !pageIns))
    notes.push({
      level: "info",
      text: noPlays ? `Facebook isn't sharing play counts with Outlly yet.${fix}` : `Facebook didn't return play counts for ${missed.length} of your newest ${insights.length} Reels this time.`,
      detail: (missed[0].reason as { technical?: string })?.technical ?? String(missed[0].reason),
    });

  const posts: LivePost[] = reels.map((r, i) => {
    const ins = insights[i]?.status === "fulfilled" ? (insights[i] as PromiseFulfilledResult<VideoInsights>).value : null;
    const n = (k: string) => {
      const v = ins?.data.find((d) => d.name === k)?.values?.[0]?.value;
      return typeof v === "number" ? v : null;
    };
    const text = (r.description ?? "").trim();
    const watch = n("post_video_avg_time_watched");
    return {
      id: r.id,
      title: (r.title || text.split("\n")[0] || "Untitled Reel").slice(0, 120),
      thumb: r.picture ?? null,
      url: abs(r.permalink_url),
      publishedAt: r.created_time,
      format: "Reels",
      duration: r.length ?? null,
      views: n("fb_reels_total_plays"),
      reach: n("post_impressions_unique"),
      likes: r.likes?.summary?.total_count ?? null,
      comments: r.comments?.summary?.total_count ?? null,
      avgWatch: watch !== null ? watch / 1000 : null,
      captionLength: text.length,
      hashtags: (text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length,
    };
  });

  const recent = posts.filter((x) => Date.now() - new Date(x.publishedAt).getTime() <= rangeDays * 864e5);
  const sum = (k: "views" | "likes" | "comments") => (recent.some((x) => x[k] !== null) ? recent.reduce((a, x) => a + (x[k] ?? 0), 0) : null);
  const hint = recent.length ? `${recent.length} Reel${recent.length === 1 ? "" : "s"} in ${rangeDays} days` : `No Reels in ${rangeDays} days`;
  // R1481: the Page's own reach and impressions, named for the Page, so it is plain which Page the numbers belong to.
  const reachHint = pageIns ? `${p.name}, last ${Math.min(rangeDays, pageIns.reachDays)} days` : p.name;
  const headline: Headline[] = [
    { key: "followers", label: "Followers", value: p.followers_count ?? null },
    { key: "reach", label: "Page reach", value: pageIns?.reach ?? null, hint: reachHint },
    { key: "impressions", label: pageIns?.seenLabel ?? "Page impressions", value: pageIns?.seen ?? null, hint: `${p.name}, ${rangeDays} days` },
    { key: "views", label: "Reel plays", value: sum("views"), hint },
    { key: "likes", label: "Reactions", value: sum("likes"), hint },
    { key: "comments", label: "Comments", value: sum("comments"), hint },
  ];

  return {
    platform: "facebook",
    status: "ok",
    fetchedAt: new Date().toISOString(),
    rangeDays,
    profile: { name: p.name, handle: fmtHandle(p.username) || p.name, avatar: p.picture?.data?.url ?? null, url: p.link ?? `https://www.facebook.com/${p.id}`, bio: p.about ?? null },
    headline,
    // A Page reports no post total; the card falls back to the posts sent from Outlly and says so.
    totals: { followers: p.followers_count ?? null, posts: null, views: sum("views"), viewsScope: "28_days" },
    series: pageIns?.series ?? [],
    posts,
    notes,
  };
}
