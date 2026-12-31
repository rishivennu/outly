import "server-only";
import { db } from "../db";
import { storedTotals } from "./stored";
import { cached } from "../cache";
import { onPostRead } from "../milestones/engine";
import { keepPostRead } from "../live-counts/keep";
import { isPlatform, PLATFORM_META, type Platform } from "../domain";
import { liveAccount } from "../live/account";
import { asPublisherError, httpFailure, PublisherError } from "../social/types";
import type { AccountContext } from "../social/types";
import { blueskyPostNumbers } from "../social/bluesky";
import { platformErrorRef, postState, stateAfter } from "../social/post-gone";
import { credentialPlatformUsable, linkedinNumbersOn, linkedinNumbersUsable } from "../social/keys";
import { linkedinPostNumbers } from "../social/linkedin";
import { engagementNote, engagementRate, type MetricKey, type PostInsights, type TargetInsights } from "./post-core";
import { X_CAN, xNumbersConfig, xTargetInsights } from "./x-numbers";

/**
 * 1088: live numbers for ONE post, per destination, straight from the platform APIs.
 * Nothing here is invented: a metric the platform did not return is left out and listed in `unavailable`,
 * practice posts say they are practice, and every answer carries the time it was fetched.
 */

export const INSIGHTS_TTL_MS = 120_000; // one platform round trip per post per 2 minutes, per server instance
export const REFRESH_MIN_AGE_MS = 30_000; // a manual refresh younger than this gets the numbers we just fetched
/**
 * R1623: a stored row about every 10 minutes at most (was 30), so a fast post's reads are kept as often as they are made
 * (lib/analytics/read-core.ts staleAfter). A read that found nothing new still writes nothing.
 */
export const SNAPSHOT_EVERY_MS = 9 * 60_000;
const T = () => AbortSignal.timeout(10_000);

// R1432: X only while the admin switch "X post numbers" is on (lib/insights/x-numbers.ts).
// R1463: LinkedIn only while its switch is on (or for a super admin's own studio), lib/social/keys.ts linkedinNumbersUsable.
const SUPPORTED: Platform[] = ["instagram", "youtube", "facebook", "threads", "tiktok", "bluesky", "x", "linkedin"];

/** Per platform, what its API can ever give for a single video. Used to label the rest "not available". */
export const CAN: Record<string, MetricKey[]> = {
  instagram: ["views", "reach", "likes", "comments", "shares", "saves", "engagementRate", "avgWatchSec", "watchTimeMin"],
  youtube: ["views", "likes", "comments", "shares", "engagementRate", "avgWatchSec", "watchTimeMin"],
  facebook: ["views", "reach", "likes", "comments", "avgWatchSec", "watchTimeMin", "engagementRate"],
  threads: ["views", "likes", "comments", "shares", "engagementRate"],
  tiktok: ["views", "likes", "comments", "shares", "engagementRate"],
  bluesky: ["likes", "comments", "shares"],
  x: X_CAN,
  linkedin: ["views", "reach", "likes", "comments", "shares", "engagementRate"],
};
const ALL: MetricKey[] = ["views", "reach", "impressions", "likes", "comments", "shares", "saves", "engagementRate", "watchTimeMin", "avgWatchSec"];

async function getJson<T>(url: string, what: string, headers?: Record<string, string>): Promise<T> {
  const r = await fetch(url, { headers, signal: T(), cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, what);
  return (await r.json()) as T;
}
const tok = (t: string) => `access_token=${encodeURIComponent(t)}`;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(+v) ? +v : null);

type Metrics = Partial<Record<MetricKey, number>>;
type Fetched = { metrics: Metrics; notes: string[] };

/* ------------------------------------------------------------ Instagram */

type IgIns = { data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] };
async function instagram(acct: AccountContext, mediaId: string): Promise<Fetched> {
  const G = "https://graph.instagram.com/v21.0";
  const reel = "views,reach,likes,comments,shares,saved,total_interactions,ig_reels_avg_watch_time,ig_reels_video_view_total_time";
  const plain = "views,reach,likes,comments,shares,saved,total_interactions";
  let ins: IgIns;
  try {
    ins = await getJson<IgIns>(`${G}/${encodeURIComponent(mediaId)}/insights?metric=${reel}&${tok(acct.accessToken)}`, "instagram media insights");
  } catch (e) {
    // Not a Reel (photo or carousel): the watch-time metrics are refused, the rest still exist.
    const pe = asPublisherError(e);
    if (pe.code !== "MEDIA_REJECTED") throw e;
    ins = await getJson<IgIns>(`${G}/${encodeURIComponent(mediaId)}/insights?metric=${plain}&${tok(acct.accessToken)}`, "instagram media insights");
  }
  const v = (k: string) => {
    const row = ins.data?.find((d) => d.name === k);
    return num(row?.total_value?.value ?? row?.values?.[0]?.value);
  };
  const m: Metrics = {};
  const put = (k: MetricKey, x: number | null) => {
    if (x !== null) m[k] = x;
  };
  put("views", v("views"));
  put("reach", v("reach"));
  put("likes", v("likes"));
  put("comments", v("comments"));
  put("shares", v("shares"));
  put("saves", v("saved"));
  const avgMs = v("ig_reels_avg_watch_time");
  const totalMs = v("ig_reels_video_view_total_time");
  if (avgMs !== null) m.avgWatchSec = avgMs / 1000;
  if (totalMs !== null) m.watchTimeMin = totalMs / 60_000;
  const er = engagementRate(m, "reach");
  if (er !== null) m.engagementRate = er;
  return { metrics: m, notes: [engagementNote(m, "reach"), "Instagram no longer reports impressions; views replaced them."].filter((x): x is string => !!x) };
}

/* ------------------------------------------------------------ YouTube */

type YtVideos = { items?: { statistics?: { viewCount?: string; likeCount?: string; commentCount?: string }; snippet?: { publishedAt?: string } }[] };
type YtReport = { columnHeaders?: { name: string }[]; rows?: (string | number)[][] };
async function youtube(acct: AccountContext, videoId: string): Promise<Fetched> {
  const auth = { authorization: `Bearer ${acct.accessToken}` };
  const vids = await getJson<YtVideos>(`https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet&id=${encodeURIComponent(videoId)}`, "youtube video", auth);
  const it = vids.items?.[0];
  if (!it) throw Object.assign(new Error("gone"), { gone: true });
  const s = it.statistics ?? {};
  const m: Metrics = {};
  const views = num(s.viewCount);
  const likes = num(s.likeCount); // null when the creator hides likes
  const comments = num(s.commentCount); // null when comments are off
  if (views !== null) m.views = views;
  if (likes !== null) m.likes = likes;
  if (comments !== null) m.comments = comments;
  const notes = ["Views, likes and comments are live. Watch time and shares come from YouTube Analytics, which runs 1 to 2 days behind."];
  const start = (it.snippet?.publishedAt ?? new Date().toISOString()).slice(0, 10);
  const end = new Date().toISOString().slice(0, 10);
  try {
    const r = await getJson<YtReport>(
      `https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE&startDate=${start}&endDate=${end < start ? start : end}&metrics=estimatedMinutesWatched,averageViewDuration,shares&filters=video==${encodeURIComponent(videoId)}`,
      "youtube analytics video",
      auth,
    );
    const row = r.rows?.[0];
    const at = (k: string) => {
      const i = r.columnHeaders?.findIndex((h) => h.name === k) ?? -1;
      return row && i >= 0 ? num(row[i]) : null;
    };
    const wt = at("estimatedMinutesWatched");
    const avg = at("averageViewDuration");
    const sh = at("shares");
    if (row) {
      if (wt !== null) m.watchTimeMin = wt;
      if (avg !== null) m.avgWatchSec = avg;
      if (sh !== null) m.shares = sh;
    } else notes.push("YouTube Analytics has no rows for this video yet (new uploads take a day or two).");
  } catch (e) {
    const pe = asPublisherError(e);
    notes.push(pe.code === "FORBIDDEN" || pe.code === "AUTH_EXPIRED" ? "Reconnect YouTube once to allow analytics, then watch time and shares appear." : "YouTube Analytics didn't answer just now, so watch time and shares are missing.");
  }
  const er = engagementRate(m, "views");
  if (er !== null) m.engagementRate = er;
  const yn = engagementNote(m, "views");
  if (yn) notes.push(yn);
  return { metrics: m, notes };
}

/* ------------------------------------------------------------ Facebook */

type FbIns = { data?: { name: string; values?: { value: number | Record<string, number> }[] }[] };
type FbObj = { likes?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } };
type FbPost = { reactions?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } }; shares?: { count?: number } };
/** R1408: a photo post's id is "<page>_<post>" (a Reel's is the bare video id): reactions, comments and shares. */
async function facebookPost(acct: AccountContext, postId: string): Promise<Fetched> {
  const G = "https://graph.facebook.com/v21.0";
  const p = await getJson<FbPost>(`${G}/${encodeURIComponent(postId)}?fields=reactions.summary(true).limit(0),comments.summary(true).limit(0),shares&${tok(acct.accessToken)}`, "facebook post");
  const m: Metrics = {};
  const l = num(p.reactions?.summary?.total_count);
  const c = num(p.comments?.summary?.total_count);
  const s = num(p.shares?.count ?? 0);
  if (l !== null) m.likes = l;
  if (c !== null) m.comments = c;
  if (s !== null) m.shares = s;
  return { metrics: m, notes: ["Likes count every reaction. Facebook's API doesn't give views or reach for a single photo post."] };
}
async function facebook(acct: AccountContext, videoId: string): Promise<Fetched> {
  if (videoId.includes("_")) return facebookPost(acct, videoId);
  const G = "https://graph.facebook.com/v21.0";
  const id = encodeURIComponent(videoId);
  const [insR, objR] = await Promise.allSettled([
    getJson<FbIns>(`${G}/${id}/video_insights?metric=fb_reels_total_plays,post_impressions_unique,post_video_avg_time_watched,post_video_view_time&${tok(acct.accessToken)}`, "facebook video insights"),
    getJson<FbObj>(`${G}/${id}?fields=likes.summary(true).limit(0),comments.summary(true).limit(0)&${tok(acct.accessToken)}`, "facebook video"),
  ]);
  if (insR.status === "rejected" && objR.status === "rejected") throw objR.reason;
  const m: Metrics = {};
  const notes: string[] = [];
  if (insR.status === "fulfilled") {
    const v = (k: string) => num(insR.value.data?.find((d) => d.name === k)?.values?.[0]?.value);
    const plays = v("fb_reels_total_plays");
    const reach = v("post_impressions_unique");
    const avgMs = v("post_video_avg_time_watched");
    const totalMs = v("post_video_view_time");
    if (plays !== null) m.views = plays;
    if (reach !== null) m.reach = reach;
    if (avgMs !== null) m.avgWatchSec = avgMs / 1000;
    if (totalMs !== null) m.watchTimeMin = totalMs / 60_000;
  } else notes.push("Facebook didn't share plays and reach (the Page needs the read_insights permission).");
  if (objR.status === "fulfilled") {
    const l = num(objR.value.likes?.summary?.total_count);
    const c = num(objR.value.comments?.summary?.total_count);
    if (l !== null) m.likes = l;
    if (c !== null) m.comments = c;
  }
  const er = engagementRate(m, "reach");
  if (er !== null) m.engagementRate = er;
  const fn = engagementNote(m, "reach");
  if (fn) notes.push(fn);
  notes.push("Facebook's API does not give share counts for a single Reel.");
  return { metrics: m, notes };
}

/* ------------------------------------------------------------ Threads */

type ThIns = { data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] };
/** 1251: one Threads post's lifetime numbers (threads_manage_insights). Replies are its comments; reposts, quotes and shares together are its shares. */
async function threads(acct: AccountContext, mediaId: string): Promise<Fetched> {
  const G = "https://graph.threads.net/v1.0";
  const ins = await getJson<ThIns>(`${G}/${encodeURIComponent(mediaId)}/insights?metric=views,likes,replies,reposts,quotes,shares&${tok(acct.accessToken)}`, "threads post insights");
  const v = (k: string) => {
    const row = ins.data?.find((d) => d.name === k);
    return num(row?.total_value?.value ?? row?.values?.[0]?.value);
  };
  const m: Metrics = {};
  const put = (k: MetricKey, x: number | null) => {
    if (x !== null) m[k] = x;
  };
  put("views", v("views"));
  put("likes", v("likes"));
  put("comments", v("replies"));
  const spread = [v("reposts"), v("quotes"), v("shares")];
  if (spread.some((x) => x !== null)) m.shares = spread.reduce<number>((a, x) => a + (x ?? 0), 0);
  const er = engagementRate(m, "views");
  if (er !== null) m.engagementRate = er;
  return { metrics: m, notes: [engagementNote(m, "views"), "Threads counts replies as comments here, and reposts, quotes and shares together as shares.", "Threads does not report reach or saves for a post."].filter((x): x is string => !!x) };
}

type TtVideo = { id: string; view_count?: number; like_count?: number; comment_count?: number; share_count?: number };
/** 1296: one TikTok video's lifetime counts (Display API video.query, scope video.list). TikTok reports no reach, saves or watch time per video. */
async function tiktok(acct: AccountContext, videoId: string): Promise<Fetched> {
  const r = await fetch("https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count", {
    method: "POST",
    headers: { authorization: `Bearer ${acct.accessToken}`, "content-type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ filters: { video_ids: [videoId] } }),
    signal: T(),
    cache: "no-store",
  });
  if (!r.ok) throw await httpFailure(r, "tiktok video query");
  const j = (await r.json()) as { data?: { videos?: TtVideo[] }; error?: { code?: string; message?: string } };
  const code = j.error?.code ?? "ok";
  if (code !== "ok") {
    const technical = `tiktok video query: ${code} ${j.error?.message ?? ""}`;
    if (/token|unauthori/i.test(code)) throw new PublisherError("AUTH_EXPIRED", "Authorization expired", technical, false);
    if (/scope|permission/i.test(`${code} ${j.error?.message ?? ""}`)) throw new PublisherError("FORBIDDEN", "TikTok refused this permission", technical, false);
    throw new PublisherError("UNKNOWN", "TikTok didn't answer", technical);
  }
  const v = j.data?.videos?.find((x) => x.id === videoId) ?? j.data?.videos?.[0];
  if (!v) throw new PublisherError("MEDIA_REJECTED", "Video not found", `tiktok video query: no video ${videoId} in the answer`, false);
  const m: Metrics = {};
  const put = (k: MetricKey, x: number | null) => {
    if (x !== null) m[k] = x;
  };
  put("views", num(v.view_count));
  put("likes", num(v.like_count));
  put("comments", num(v.comment_count));
  put("shares", num(v.share_count));
  const er = engagementRate(m, "views");
  if (er !== null) m.engagementRate = er;
  return { metrics: m, notes: [engagementNote(m, "views"), "TikTok does not report reach, saves or watch time for a video."].filter((x): x is string => !!x) };
}

/* ------------------------------------------------------------ Bluesky */

/** R1426: the public AppView's counts. Replies are its comments; reposts and quotes together are its shares. */
async function bluesky(_acct: AccountContext, uri: string): Promise<Fetched> {
  const n = (await blueskyPostNumbers([uri])).get(uri);
  // getPosts leaves out a post that no longer exists.
  if (!n) throw Object.assign(new Error("bluesky post not returned"), { gone: true });
  return { metrics: { likes: n.likes, comments: n.replies, shares: n.reposts + n.quotes }, notes: ["Bluesky does not report views, reach or saves for a post."] };
}

/* ------------------------------------------------------------ LinkedIn */

/** R1463: LinkedIn calls its views impressions; reach is the members who saw it (unique impressions on a page). */
async function linkedin(acct: AccountContext, urn: string): Promise<Fetched> {
  const n = await linkedinPostNumbers(acct.accessToken, acct.platformUserId, urn);
  const m: Metrics = {};
  const put = (k: MetricKey, x: number | null) => {
    if (x !== null) m[k] = x;
  };
  put("views", n.impressions);
  put("reach", n.reach);
  put("likes", n.likes);
  put("comments", n.comments);
  put("shares", n.shares);
  const er = engagementRate(m, "views");
  if (er !== null) m.engagementRate = er;
  const notes = [engagementNote(m, "views"), "LinkedIn counts views as impressions and every reaction as a like. It does not report saves or watch time for a post."];
  if (n.clicks !== null) notes.push(`${n.clicks.toLocaleString("en-US")} clicks on the post's content or link.`);
  return { metrics: m, notes: notes.filter((x): x is string => !!x) };
}

const FETCH: Partial<Record<Platform, (a: AccountContext, id: string) => Promise<Fetched>>> = { instagram, youtube, facebook, threads, tiktok, bluesky, linkedin };

/* ------------------------------------------------------------ one destination */

/** A PostTarget with its account loaded: what the per-destination reader needs. Exported so the 1140
 * background sync can hand it rows it queried itself instead of going through one post at a time. */
export type InsightsTarget = Awaited<ReturnType<typeof loadTargets>>[number];
type Row = InsightsTarget;
async function loadTargets(userId: string, postId: string) {
  return db.postTarget.findMany({ where: { postId, post: { userId } }, include: { socialAccount: true } });
}

/** Live numbers for ONE destination, or the reason there are none. The only place a platform is called. */
export async function targetInsights(t: Row, opts: { refresh?: boolean; quiet?: boolean } = {}): Promise<TargetInsights> {
  const platform = t.platform as Platform;
  const name = isPlatform(platform) ? PLATFORM_META[platform].name : t.platform;
  const base: TargetInsights = {
    targetId: t.id,
    platform,
    accountName: t.socialAccount?.displayName || t.socialAccount?.username || null,
    url: t.platformUrl,
    publishedAt: t.publishedAt?.toISOString() ?? null,
    status: "unavailable",
    metrics: {},
    unavailable: [],
    notes: [],
    fetchedAt: null,
    message: null,
  };
  if (t.platformStatus !== "published" || !t.platformPostId) return { ...base, status: "not_published", message: `Not live on ${name} yet, so there are no numbers.` };
  if (t.removeMode === "deleted") return { ...base, status: "removed", message: `Deleted from ${name}. Its numbers went with it.` };
  if (t.practice) return { ...base, status: "practice", message: "Practice post: it never reached a real platform, so there are no live numbers." };
  const run = FETCH[platform];
  // X has no live fetcher: every read is billed, so xTargetInsights below rations them.
  const xOff = platform === "x" && !(await xNumbersConfig()).enabled;
  const liOff = platform === "linkedin" && !(await linkedinNumbersUsable(t.socialAccount?.userId));
  if ((!run && platform !== "x") || !SUPPORTED.includes(platform) || xOff || liOff) return { ...base, status: "unavailable", message: `Outlly can't read per-post analytics from ${name} yet. Open the post on ${name} to see them.` };
  const acct = t.socialAccount;
  // R1619: a destination whose account was removed has no account id: nothing to ask.
  if (!acct || !t.socialAccountId || acct.status !== "connected") return { ...base, status: "error", code: "NOT_CONNECTED", message: `Reconnect ${name} in Accounts to see this post's numbers.` };
  // R1426/R1427: switched off: no call, no error, so the sync and reconcile pass over it quietly.
  if (!(await credentialPlatformUsable(platform, acct.userId))) return { ...base, status: "unavailable", message: `${name} is switched off on Outlly right now, so there are no live numbers.` };
  // Every X read is billed: the sheet shows stored numbers and reads X itself at most once a day per post.
  if (platform === "x") return xTargetInsights(t, base, opts);
  const gone: TargetInsights = { ...base, status: "error", code: "GONE", message: `${name} no longer has this post. It may have been deleted there.` };
  // R1454: a post flagged as missing is asked whether it is there before its numbers are. While it is gone that is
  // one cheap lookup instead of a refused read and a lookup, and once it is there again the flag can clear even
  // when its numbers are refused (`seen`).
  const flagged = t.missingSince ? await postState(platform, acct, t.platformPostId) : null;
  if (flagged === "gone") return { ...gone, inferred: true };
  try {
    const ctx = await liveAccount(acct);
    const { metrics, notes } = await run!(ctx, t.platformPostId);
    const can = CAN[platform] ?? [];
    const unavailable = ALL.filter((k) => metrics[k] === undefined);
    return { ...base, status: "live", metrics, notes, unavailable, fetchedAt: new Date().toISOString(), supported: can };
  } catch (e) {
    if ((e as { gone?: boolean }).gone) return gone;
    const pe = asPublisherError(e);
    // R1454: Instagram answers a post it no longer has with a plain HTTP 400, the same code (MEDIA_REJECTED) as a
    // media type with no insights. Its own existence check tells the two apart (a flagged post was asked above).
    // Marked `inferred`: the background sync only flags such a post (needs_verification), and the creator's own
    // check records the delete.
    if ((flagged ?? (await stateAfter(platform, acct, t.platformPostId, pe.code))) === "gone") return { ...gone, inferred: true };
    const msg =
      pe.code === "AUTH_EXPIRED"
        ? `${name} needs you to sign in again. Reconnect it in Accounts.`
        : pe.code === "FORBIDDEN" && platform === "linkedin" && !linkedinNumbersOn()
          ? "LinkedIn numbers for profile posts aren't open on Outlly yet. Company page posts show theirs."
          : pe.code === "FORBIDDEN"
            ? `${name} didn't give Outlly permission to read this post's insights. Reconnect it once to allow it.`
            : pe.code === "RATE_LIMITED"
              ? `${name} asked us to slow down. Try again in a few minutes.`
              : pe.code === "NETWORK" || pe.code === "PLATFORM_DOWN"
                ? `We couldn't reach ${name} just now. Try again in a minute.`
                : `${name} didn't return numbers for this post.`;
    const ref = platformErrorRef(pe.technical);
    // The platform's error numbers only: no token, no body. R1619: the background sync logs one line per account instead.
    if (!opts.quiet) console.warn(`[insights] ${platform} ${t.id}: ${pe.code}${ref ? ` (${ref})` : ""}`);
    return { ...base, status: "error", code: pe.code, message: msg, ...(flagged === "up" ? { seen: true } : {}), ...(pe.retryAfterMs !== undefined ? { retryAfterMs: pe.retryAfterMs } : {}) };
  }
}

/**
 * Keep the stored history in step with what the platform says, without double counting: TargetMetric rows
 * are increments (analytics sums them), so the new row is "live total minus what is already stored".
 * At most one row per destination per SNAPSHOT_EVERY_MS, so refreshes don't write on every click.
 * Exported since 1140: the background sync writes history the same way, so there is one definition of
 * "what a stored delta means" whether the numbers came from a popup or from the sweeper.
 */
export async function snapshotTarget(r: TargetInsights, opts: { always?: boolean } = {}) {
  if (r.status !== "live") return;
  // 1140: saves ride along. Only Instagram reports them, so everywhere else the delta stays 0.
  const keys = ["views", "likes", "comments", "shares", "saves"] as const;
  // R1629: the answer itself, missing and lowered numbers included, for Outlly Live.
  const kept = await keepPostRead(r);
  if (!keys.some((k) => r.metrics[k] !== undefined)) return;
  const last = await db.targetMetric.findFirst({ where: { targetId: r.targetId }, orderBy: { capturedAt: "desc" }, select: { capturedAt: true } });
  // R1432: `always` for a billed X read: numbers that were just paid for are never dropped by that rule.
  // R1629: nor is a read that passed a milestone step, or it would be told at the next row, minutes late.
  if (last && !opts.always && !kept.step && Date.now() - last.capturedAt.getTime() < SNAPSHOT_EVERY_MS) return;
  const sum = { _sum: await storedTotals(r.targetId) };
  const delta = Object.fromEntries(keys.map((k) => [k, Math.round((r.metrics[k] ?? 0) - (sum._sum[k] ?? 0))])) as Record<(typeof keys)[number], number>;
  // Metrics this answer didn't include stay as they are rather than dropping to zero.
  for (const k of keys) if (r.metrics[k] === undefined) delta[k] = 0;
  // R1432 (X), R1485 (every platform): never a negative increment. On 12-14 Instagram answered four old Reels with
  // about 0 views; stored as -554, -621, -109 and -36 they turned Home's views, engagement and top posts negative.
  // The stored total stays at the highest count the platform sent until it passes it again.
  for (const k of keys) delta[k] = Math.max(0, delta[k]);
  if (last && !keys.some((k) => delta[k] !== 0)) return;
  await db.targetMetric.create({ data: { targetId: r.targetId, ...delta } });
  // R1623: milestones, records and pace, judged from what was stored before and what the platform says now. It writes
  // an event and returns; nothing is sent from here, and nothing it does can fail the read.
  await onPostRead(r.targetId, sum._sum, r.metrics, last?.capturedAt ?? null);
}

const key = (userId: string, postId: string) => `insights:${userId}:${postId}`;

/** The caller has already checked the post belongs to this user (ownedPost). */
export async function postInsights(userId: string, postId: string, opts: { fresh?: boolean } = {}): Promise<PostInsights & { cached: boolean }> {
  const k = key(userId, postId);
  let hit = true;
  const load = async (refresh: boolean): Promise<PostInsights> => {
    hit = false;
    const targets = await loadTargets(userId, postId);
    const results = await Promise.all(targets.map((t) => targetInsights(t, { refresh })));
    await Promise.all(results.map((r) => snapshotTarget(r).catch((e) => console.warn(`[insights] snapshot ${r.targetId}: ${(e as Error).message}`))));
    return { postId, fetchedAt: new Date().toISOString(), targets: results };
  };
  let v = await cached(k, INSIGHTS_TTL_MS, () => load(!!opts.fresh));
  // A refresh fetches again only when what we hold is older than 30 s: double clicks and several tabs share one call.
  if (opts.fresh && hit && Date.now() - Date.parse(v.fetchedAt) >= REFRESH_MIN_AGE_MS) {
    v = await cached(k, 0, () => load(true));
  }
  return { ...v, cached: hit };
}
