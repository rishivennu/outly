import "server-only";
import { db } from "../db";
import { fmtHandle } from "../handle";
import { loadNotifyPrefs } from "../notify";
import { decide, priorityOf } from "../notify-core";
import { isPracticeAccount } from "../social/registry";
import { zoneParts } from "../retention/core";
import type { NoticeInput } from "../retention/notices";
import {
  BASELINE_AFTER, ENOUGH, POST_METRICS, RECORD_DAYS, atAge, followerNotice, growthNotice, judge, median, passed, platformName, usualOf,
  type Found, type History, type PostMetric, type PostNotice, type Read, type Totals,
} from "./core";

/**
 * R1623: milestones, the server half. It has no timer and asks no platform anything: the analytics sync (and the
 * insights sheet) hand it every read they store. What a read passed is written down once per post and metric, in the
 * same transaction as the event that will tell the creator, so a restart, a second worker or the same numbers again
 * can neither repeat a notice nor lose one. The event queue (lib/notify-engine.ts) does the sending, with retries.
 *
 * Everything below reads this one account's own posts, so two accounts of one creator never share a "usual".
 */

type Outcome = "notified" | "folded" | "baseline" | "muted";
const DAY = 864e5;
/** Posts that say what is usual: the last 90 days, 80 at most. */
const WINDOW_DAYS = 90;
const WINDOW_POSTS = 80;
const PACE_POSTS = 15;
const PACE_HOURS = 78;

type Past = { id: string; publishedAt: number; totals: Record<PostMetric, number> };
type Book = { at: number; past: Past[]; bestAll: { id: string; views: number }[]; reads?: Map<string, Read[]>; readsAt?: number };
const books = new Map<string, Book>();
const BOOK_TTL = 10 * 60_000;
const READS_TTL = 3 * 3600_000;
const BOOKS_MAX = 60;
/** Tests: forget what was read about accounts. */
export const forgetBooks = () => books.clear();

/** The account's own recent posts and their stored totals; kept 10 minutes, because a sync reads several posts of one account. */
async function bookOf(accountId: string, now: number): Promise<Book> {
  const had = books.get(accountId);
  if (had && now - had.at < BOOK_TTL) return had;
  const real = { socialAccountId: accountId, practice: false, platformStatus: "published" };
  const posts = await db.postTarget.findMany({ where: { ...real, publishedAt: { gte: new Date(now - WINDOW_DAYS * DAY) } }, select: { id: true, publishedAt: true }, orderBy: { publishedAt: "desc" }, take: WINDOW_POSTS });
  // views >= 0: rows from before R1485 could be negative (lib/insights/stored.ts counts them as 0).
  const sums = posts.length ? await db.targetMetric.groupBy({ by: ["targetId"], where: { targetId: { in: posts.map((p) => p.id) }, views: { gte: 0 } }, _sum: { views: true, likes: true, comments: true, shares: true, saves: true } }) : [];
  const of = new Map(sums.map((s) => [s.targetId, s._sum]));
  const top = await db.targetMetric.groupBy({ by: ["targetId"], where: { target: real, views: { gt: 0 } }, _sum: { views: true }, orderBy: { _sum: { views: "desc" } }, take: 2 });
  const book: Book = {
    at: now,
    past: posts.flatMap((p) => {
      const s = of.get(p.id);
      return s && p.publishedAt ? [{ id: p.id, publishedAt: p.publishedAt.getTime(), totals: Object.fromEntries(POST_METRICS.map((m) => [m, s[m] ?? 0])) as Record<PostMetric, number> }] : [];
    }),
    bestAll: top.map((t) => ({ id: t.targetId, views: t._sum.views ?? 0 })),
    ...(had?.reads && now - (had.readsAt ?? 0) < READS_TTL ? { reads: had.reads, readsAt: had.readsAt } : {}),
  };
  if (books.size >= BOOKS_MAX) books.delete(books.keys().next().value!);
  books.set(accountId, book);
  return book;
}

/** The first three days of the account's last posts, read by read, for "your usual by now". */
async function readsOf(book: Book, now: number): Promise<Map<string, Read[]>> {
  if (book.reads) return book.reads;
  const posts = book.past.slice(0, PACE_POSTS + 1);
  const rows = posts.length
    ? await db.targetMetric.findMany({
        where: { views: { gt: 0 }, OR: posts.map((p) => ({ targetId: p.id, capturedAt: { lte: new Date(p.publishedAt + PACE_HOURS * 3600_000) } })) },
        select: { targetId: true, capturedAt: true, views: true },
        orderBy: { capturedAt: "asc" },
        take: 3000,
      })
    : [];
  const out = new Map<string, Read[]>();
  for (const r of rows) {
    const list = out.get(r.targetId) ?? [];
    list.push({ at: r.capturedAt.getTime(), total: (list.at(-1)?.total ?? 0) + r.views });
    out.set(r.targetId, list);
  }
  book.reads = out;
  book.readsAt = now;
  return out;
}

async function historyOf(accountId: string, targetId: string, publishedAt: number | null, now: number, pace: boolean): Promise<History> {
  const book = await bookOf(accountId, now);
  const others = book.past.filter((p) => p.id !== targetId);
  // A post from the last day has not had its run yet, so it says nothing about what is usual.
  const settled = others.filter((p) => now - p.publishedAt >= 2 * DAY);
  const enough = others.length >= ENOUGH;
  const recent = others.filter((p) => now - p.publishedAt <= RECORD_DAYS * DAY).map((p) => p.totals.views);
  let paceUsual: number | null = null;
  if (pace && publishedAt !== null) {
    const age = now - publishedAt;
    const reads = await readsOf(book, now);
    const at = others
      .filter((p) => now - p.publishedAt > age)
      .slice(0, PACE_POSTS)
      .map((p) => atAge(reads.get(p.id) ?? [], p.publishedAt, age))
      .filter((n): n is number => n !== null);
    paceUsual = at.length >= ENOUGH ? median(at) : null;
  }
  return {
    usual: Object.fromEntries(POST_METRICS.map((m) => [m, usualOf(settled.map((p) => p.totals[m]))])) as Record<PostMetric, number | null>,
    best30: enough && recent.length >= ENOUGH ? Math.max(...recent) : null,
    bestAll: enough ? (book.bestAll.find((b) => b.id !== targetId)?.views ?? null) : null,
    paceUsual,
  };
}

/** R1629: what this account's posts usually reach, for Outlly Live: in total, and by this post's age in its first three days. */
export async function usualFor(accountId: string, targetId: string, publishedAt: number | null, now: number): Promise<{ total: number | null; byNow: number | null }> {
  const h = await historyOf(accountId, targetId, publishedAt, now, publishedAt !== null && now - publishedAt <= 72 * 3600_000);
  return { total: h.usual.views, byNow: h.paceUsual };
}

type Row = { key: string; metric: string; threshold: number; value: number; outcome: Outcome };
/**
 * Everything a read passed, and at most one event, written together or not at all. True when what was asked for is
 * stored. A step somebody else stored a moment ago is left out and the rest tried once more: theirs did its telling.
 */
async function record(
  who: { userId: string; accountId: string; targetId: string | null; publishedAt: number | null; exact: boolean; now: number; /** When the event may go out; now unless said otherwise. */ sendAt?: Date },
  rows: Row[],
  notice: (NoticeInput & { key: string }) | null,
  again = false,
): Promise<boolean> {
  if (!rows.length) return false;
  const at = new Date(who.now);
  const data = rows.map((r) => ({
    userId: who.userId,
    accountId: who.accountId,
    targetId: who.targetId,
    key: r.key,
    metric: r.metric,
    threshold: Math.min(2_147_483_647, Math.round(r.threshold)),
    value: Math.min(2_147_483_647, Math.round(r.value)),
    elapsedMs: who.publishedAt && r.outcome !== "baseline" ? BigInt(Math.max(0, who.now - who.publishedAt)) : null,
    detectedAt: at,
    confirmedAt: who.exact && r.outcome !== "baseline" ? at : null,
    outcome: r.outcome,
  }));
  try {
    await db.$transaction([
      db.milestone.createMany({ data }),
      ...(notice
        ? [db.notifyEvent.create({ data: { userId: who.userId, kind: notice.kind, source: "milestones", idemKey: notice.key, accountId: who.accountId, priority: priorityOf(notice.kind), payload: JSON.stringify(notice), nextAt: who.sendAt ?? at } })]
        : []),
    ]);
    return true;
  } catch (e) {
    if ((e as { code?: string } | null)?.code !== "P2002") throw e;
    if (again) return false;
    const have = new Set((await db.milestone.findMany({ where: { key: { in: rows.map((r) => r.key) } }, select: { key: true } })).map((r) => r.key));
    const left = rows.filter((r) => !have.has(r.key));
    const mine = notice && left.some((r) => r.key === notice.key) ? notice : null;
    const stored = await record(who, left, mine, true);
    return stored && !!mine === !!notice;
  }
}

const suffix = (targetId: string, s: string) => `ms:${targetId}:${s}`;

/**
 * One stored read of one post. `before` is what was stored, `after` what the platform just said, `lastRowAt` when the
 * stored numbers were last raised. Never throws: a milestone is worth less than the numbers it is about.
 */
export async function onPostRead(targetId: string, before: Totals, after: Totals, lastRowAt: Date | null, at = new Date()): Promise<PostNotice | null> {
  try {
    const grew = POST_METRICS.some((m) => (after[m] ?? 0) > (before[m] ?? 0));
    if (!grew) return null;
    const t = await db.postTarget.findUnique({
      where: { id: targetId },
      select: {
        platform: true, practice: true, publishedAt: true, title: true, postId: true,
        socialAccount: { select: { id: true, username: true, platformUserId: true } },
        post: { select: { userId: true, title: true, hook: true, format: true, user: { select: { name: true } }, media: { select: { duration: true, width: true, height: true } } } },
      },
    });
    if (!t || t.practice || !t.socialAccount || isPracticeAccount(t.socialAccount)) return null;
    const now = at.getTime();
    const publishedAt = t.publishedAt?.getTime() ?? null;
    const who = { userId: t.post.userId, accountId: t.socialAccount.id, targetId, publishedAt, exact: false, now };
    // The first number ever read of a post that is days old: its past is not news. That is one metric at a time, because a
    // platform can start answering a count (saves after a reconnect) on a post whose views have been read for weeks.
    const first = publishedAt === null || now - publishedAt > BASELINE_AFTER ? POST_METRICS.filter((m) => !((before[m] ?? 0) > 0) && (after[m] ?? 0) > 0) : [];
    if (first.length) {
      const old: Row[] = first.flatMap((m) => passed(m, 0, after[m] ?? 0).map((s) => ({ key: suffix(targetId, `${m}:${s}`), metric: m, threshold: s, value: after[m] ?? 0, outcome: "baseline" as const })));
      await record(who, old, null);
      before = { ...before, ...Object.fromEntries(first.map((m) => [m, after[m]])) };
      if (!lastRowAt || !POST_METRICS.some((m) => (after[m] ?? 0) > (before[m] ?? 0))) return null;
    }
    const views = after.views ?? 0;
    const pace = publishedAt !== null && now - publishedAt <= 72 * 3600_000 && views >= 50 && views > (before.views ?? 0);
    const crossed = POST_METRICS.some((m) => passed(m, before[m] ?? 0, after[m] ?? 0).length > 0);
    // Most reads pass nothing: only a view count high enough for a record, or a young post, is worth the history.
    if (!crossed && !pace && views < 50) return null;
    const [prefs, saidRows, history] = await Promise.all([
      loadNotifyPrefs(t.post.userId),
      db.milestone.findMany({ where: { targetId }, select: { key: true } }),
      historyOf(t.socialAccount.id, targetId, publishedAt, now, pace),
    ]);
    const said = new Set(saidRows.map((r) => r.key.slice(suffix(targetId, "").length)));
    const name = platformName(t.platform);
    const ctx = {
      platform: t.platform,
      format: t.post.format,
      shape: t.post.media,
      title: t.title || t.post.title || t.post.hook || "Your post",
      handle: fmtHandle(t.socialAccount.username) || name,
      firstName: t.post.user.name.trim().split(/\s+/)[0] ?? "",
      publishedAt,
      // Only a stored read proves the count was lower at that time. A later check that failed or was too soon to store proves nothing.
      prevReadAt: lastRowAt?.getTime() ?? null,
      now,
    };
    const on = (kind: PostNotice["kind"]) => decide(prefs, kind, at, prefs.tz, { platform: t.platform, accountId: t.socialAccount!.id }).wanted;
    const v = judge(before, after, ctx, history, prefs.ms, said, on);
    if (!v.found.length && !v.quiet.length) return null;
    const outcome = (f: Found): Outcome => (!v.notice || v.quiet.includes(f) ? "muted" : f.key === v.notice.found.key ? "notified" : "folded");
    const rows: Row[] = [...v.found, ...v.quiet].map((f) => ({ key: suffix(targetId, f.key), metric: f.metric, threshold: f.threshold, value: f.value, outcome: outcome(f) }));
    const n = v.notice;
    const done = await record({ ...who, exact: v.exact }, rows, n
      ? { kind: n.kind, tone: "info", title: n.title, body: n.body, href: `/content?open=${encodeURIComponent(t.postId)}&stats=1`, action: "View insights", key: suffix(targetId, n.found.key), platform: t.platform, accountId: t.socialAccount.id, postId: t.postId }
      : null);
    return done ? n : null;
  } catch (e) {
    console.error(JSON.stringify({ evt: "milestone.failed", target: targetId, error: (e as Error)?.message?.slice(0, 200) ?? "error" }));
    return null;
  }
}

/**
 * The day's count is read just after midnight UTC, which is half past five in India: not when anybody wants to hear about
 * followers. Good news of that kind waits for nine in the creator's own morning.
 */
export const FOLLOWER_HOUR = 9;
export function morningOf(now: Date, tz: string): Date {
  const { hour, minute } = zoneParts(now, tz);
  return hour >= FOLLOWER_HOUR ? now : new Date(now.getTime() + (FOLLOWER_HOUR * 60 - hour * 60 - minute) * 60_000);
}

const dayBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10);

/** The day's follower count of one account, just stored (lib/analytics/sync.ts). Never throws. */
export async function onFollowerRead(accountId: string, day: string, followers: number | null, at = new Date()): Promise<string | null> {
  if (followers === null) return null;
  try {
    const [a, past] = await Promise.all([
      db.socialAccount.findUnique({ where: { id: accountId }, select: { userId: true, platform: true, platformUserId: true, username: true, user: { select: { name: true } } } }),
      db.accountSnapshot.findMany({ where: { accountId, day: { lt: day }, followers: { not: null } }, select: { day: true, followers: true }, orderBy: { day: "desc" }, take: 9 }),
    ]);
    const last = past[0];
    // The first count ever says how big the account is, not that it grew.
    if (!a || !last || isPracticeAccount(a)) return null;
    const prefs = await loadNotifyPrefs(a.userId);
    const handle = fmtHandle(a.username) || platformName(a.platform);
    const first = a.user.name.trim().split(/\s+/)[0] ?? "";
    const who = { userId: a.userId, accountId, targetId: null, publishedAt: null, exact: false, now: at.getTime(), sendAt: morningOf(at, prefs.tz) };
    const base = { tone: "info" as const, href: `/analytics?account=${encodeURIComponent(accountId)}`, action: "View insights", platform: a.platform, accountId };
    const want = (kind: NoticeInput["kind"]) => decide(prefs, kind, at, prefs.tz, { platform: a.platform, accountId }).wanted;
    const steps = passed("followers", last.followers!, followers);
    const m = followerNotice(a.platform, handle, first, last.followers!, followers);
    if (m) {
      const on = want("follower_milestone");
      const seen = new Set((await db.milestone.findMany({ where: { key: { in: steps.map((s) => `fm:${accountId}:${s}`) } }, select: { threshold: true } })).map((r) => r.threshold));
      const rows: Row[] = steps.filter((s) => !seen.has(s)).map((s) => ({ key: `fm:${accountId}:${s}`, metric: "followers", threshold: s, value: followers, outcome: !on ? "muted" : s === m.threshold ? "notified" : "folded" }));
      // A count that dipped under a step and came back has been said before.
      const again = seen.has(m.threshold);
      if (await record(who, rows, on && !again ? { ...base, kind: "follower_milestone", title: m.title, body: m.body, key: `fm:${accountId}:${m.threshold}` } : null)) return again || !on ? null : "follower_milestone";
      return null;
    }
    const week = past.find((p) => p.day <= dayBefore(day, 6) && p.day >= dayBefore(day, 8));
    const g = week ? growthNotice(a.platform, handle, week.followers!, followers, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${week.day}T00:00:00Z`)) / DAY)) : null;
    if (!g) return null;
    if (await db.milestone.findFirst({ where: { accountId, metric: "follower_growth", detectedAt: { gt: new Date(at.getTime() - 7 * DAY + 3600_000) } }, select: { id: true } })) return null;
    const on = want("follower_growth");
    const key = `fg:${accountId}:${day}`;
    const done = await record(who, [{ key, metric: "follower_growth", threshold: g.gained, value: followers, outcome: on ? "notified" : "muted" }], on ? { ...base, kind: "follower_growth", title: g.title, body: g.body, key } : null);
    return done && on ? "follower_growth" : null;
  } catch (e) {
    console.error(JSON.stringify({ evt: "milestone.followers_failed", account: accountId, error: (e as Error)?.message?.slice(0, 200) ?? "error" }));
    return null;
  }
}
