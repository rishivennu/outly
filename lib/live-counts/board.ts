import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { cached } from "../cache";
import { HttpError } from "../http";
import { fmtHandle } from "../handle";
import { listProfiles, type ProfileView } from "../profiles";
import type { Scope } from "../profiles-core";
import { PLATFORM_META, type Platform } from "../domain";
import { coverPreviewUrl, previewUrl } from "../media/preview";
import { accountSyncStatus, targetSyncStatus, type AccountSyncInput, type SyncStatus } from "../analytics/read-core";
import { nounOf } from "../milestones/core";
import { usualFor } from "../milestones/engine";
import {
  addNum, engagedOf, followersNum, GAIN_KEYS, gainedOver, liveNum, noSum, parseNumbers, parseTrail, POST_KEYS, readsFrom, SUM_KEYS, thin,
  type GainKey, type LiveNum, type LiveState, type PostKey, type StepMetric, type Sum, type SumKey,
} from "./core";
import type { Board, BoardPatch, LiveAccount, LivePost, PostDetail, Reached } from "./types";

/**
 * R1629 Outlly Live, the reading side: everything the page shows for the accounts this person may see, out of the
 * database and nothing else. One board answers every filter on the page, so a pick or a mode is never another request.
 */

export type Viewer = { id: string; scope: Scope };
const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Every published destination counts in the totals up to here; a studio with more says so. */
const POSTS_READ = 3000;
const NEWEST = 120;
const BIGGEST = 80;
const MOVING = 40;
const GAIN_METRICS = new Set<string>([...GAIN_KEYS, "followers"]);
const OFTEN = 3_000;

const ROW = {
  id: true, postId: true, platform: true, socialAccountId: true, publishedAt: true, metricsCheckedAt: true, lastSyncError: true, removeMode: true,
  live: { select: { numbers: true, readAt: true } },
} satisfies Prisma.PostTargetSelect;
type Row = Prisma.PostTargetGetPayload<{ select: typeof ROW }>;
type Stored = Partial<Record<GainKey, number>> & { at: number | null };
type Counted = { row: Row; n: Record<PostKey, LiveNum>; views: number; day: number };

const time = (d: Date | null | undefined) => d?.getTime() ?? null;
const zero = () => Object.fromEntries(GAIN_KEYS.map((k) => [k, 0])) as Record<GainKey, number>;
/** What is published for real on these accounts. A practice post never reached a platform. */
const published = (ids: string[]): Prisma.PostTargetWhereInput => ({ socialAccountId: { in: ids }, practice: false, platformStatus: "published", platformPostId: { not: null } });

export const stateOf = (s: SyncStatus): LiveState => (s === "expired" ? "reconnect" : s === "pending" ? "syncing" : s === "ok" ? "ok" : "delayed");
/** An account its platform told us to wait on is behind even when its last read is recent: it says Delayed, not nothing. */
export const accountState = (s: SyncStatus, until: number | null): LiveState => (stateOf(s) === "ok" && until !== null ? "delayed" : stateOf(s));

function numbersOf(t: Row, stored: Stored | undefined, account: AccountSyncInput, now: number): Record<PostKey, LiveNum> {
  const kept = parseNumbers(t.live?.numbers);
  const readAt = time(t.live?.readAt);
  const status = targetSyncStatus({ platform: t.platform, publishedAt: t.publishedAt, lastRowAt: readAt ?? stored?.at ?? null, checkedAt: t.metricsCheckedAt, lastSyncError: t.lastSyncError, account }, now);
  const removed = t.removeMode === "deleted";
  return Object.fromEntries(
    POST_KEYS.map((k) => [k, liveNum(k, { platform: t.platform, kept: kept[k], readAt, stored: stored?.[k as GainKey], storedAt: stored?.at ?? null, status, removed })]),
  ) as Record<PostKey, LiveNum>;
}

/** Stored totals of the posts nothing was kept about yet: from before this page, until their next read. */
async function storedOf(where: Prisma.PostTargetWhereInput): Promise<Map<string, Stored>> {
  const rows = await db.targetMetric.groupBy({ by: ["targetId"], where: { views: { gte: 0 }, target: { ...where, live: { is: null } } }, _sum: { views: true, likes: true, comments: true, shares: true, saves: true }, _max: { capturedAt: true } });
  return new Map(rows.map((r) => [r.targetId, { views: r._sum.views ?? 0, likes: r._sum.likes ?? 0, comments: r._sum.comments ?? 0, shares: r._sum.shares ?? 0, saves: r._sum.saves ?? 0, at: time(r._max.capturedAt) }]));
}

async function gains(where: Prisma.PostTargetWhereInput, from: number, to: number | null) {
  const rows = await db.targetMetric.groupBy({ by: ["targetId"], where: { views: { gte: 0 }, capturedAt: { gte: new Date(from), ...(to === null ? {} : { lt: new Date(to) }) }, target: where }, _sum: { views: true, likes: true, comments: true, shares: true, saves: true } });
  return new Map(rows.map((r) => [r.targetId, { views: r._sum.views ?? 0, likes: r._sum.likes ?? 0, comments: r._sum.comments ?? 0, shares: r._sum.shares ?? 0, saves: r._sum.saves ?? 0 } as Record<GainKey, number>]));
}

type SyncRow = { accountId: string; lastSyncAt: Date | null; lastError: string | null; lastErrorAt: Date | null; cooldownUntil: Date | null };
const syncOf = (p: Pick<ProfileView, "status">, s: SyncRow | undefined): AccountSyncInput => ({ status: p.status, sync: s ?? null });

const nameOf = (p: Pick<ProfileView, "platform" | "username" | "displayName">) => (p.platform === "youtube" || p.platform === "facebook" ? p.displayName?.trim() || p.username : fmtHandle(p.username) || p.displayName?.trim() || PLATFORM_META[p.platform].name);

const PICTURE = {
  id: true, title: true, platformUrl: true, publishedAt: true,
  post: { select: { id: true, title: true, hook: true, format: true, coverKey: true, media: { select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true, duration: true, width: true, height: true } } } },
} satisfies Prisma.PostTargetSelect;
type Picture = Prisma.PostTargetGetPayload<{ select: typeof PICTURE }>;

async function pictureOf(t: Picture, platform: string) {
  const m = t.post.media;
  // The creator's own cover is what people see on the platform; then the file's still; a photo is its own picture.
  const thumb = t.post.coverKey ? await coverPreviewUrl(t.post.id, t.post.coverKey, { app: false }) : m?.thumbnailKey ? await previewUrl(m, "thumb", { app: false }) : m?.mimeType.startsWith("image/") ? await previewUrl(m, "file", { app: false }) : null;
  return {
    noun: nounOf(platform, t.post.format, m),
    title: (t.title || t.post.title || t.post.hook?.split("\n")[0] || "Untitled").slice(0, 160),
    thumb,
    tall: !!m?.width && !!m.height && m.height > m.width,
    url: t.platformUrl,
  };
}

const viewOf = (c: Counted, p: Awaited<ReturnType<typeof pictureOf>>): LivePost => ({
  id: c.row.id, postId: c.row.postId, accountId: c.row.socialAccountId!, platform: c.row.platform as Platform, ...p, publishedAt: time(c.row.publishedAt), n: c.n, day: c.day,
});

const reachedOf = (m: { key: string; targetId: string | null; accountId: string; metric: string; threshold: number; detectedAt: Date; elapsedMs: bigint | null }): Reached => ({
  key: m.key, targetId: m.targetId, accountId: m.accountId, metric: m.metric as StepMetric, step: m.threshold, at: m.detectedAt.getTime(), after: m.elapsedMs === null ? null : Number(m.elapsedMs),
});

async function detailsOf(counted: Counted[]): Promise<LivePost[]> {
  if (!counted.length) return [];
  const rows = await db.postTarget.findMany({ where: { id: { in: counted.map((c) => c.row.id) } }, select: PICTURE });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = await Promise.all(counted.map(async (c) => (byId.has(c.row.id) ? viewOf(c, await pictureOf(byId.get(c.row.id)!, c.row.platform)) : null)));
  return out.filter((x): x is LivePost => !!x);
}

const sign = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("base64url").slice(0, 16);

export async function buildBoard(user: Viewer, at = Date.now()): Promise<Board> {
  const profiles = (await listProfiles(user.id, user.scope)).filter((p) => !p.mock);
  const ids = profiles.map((p) => p.id);
  if (!ids.length) return { rev: "none", at, accounts: [], posts: [], more: 0, reached: [] };
  const where = published(ids);
  const [rows, stored, day, before, syncs, kept, days, reached] = await Promise.all([
    db.postTarget.findMany({ where, select: ROW, orderBy: { publishedAt: "desc" }, take: POSTS_READ }),
    storedOf(where),
    gains(where, at - DAY, null),
    gains(where, at - 2 * DAY, at - DAY),
    db.accountSyncState.findMany({ where: { accountId: { in: ids } }, select: { accountId: true, lastSyncAt: true, lastError: true, lastErrorAt: true, cooldownUntil: true } }),
    db.liveReading.findMany({ where: { accountId: { in: ids } }, select: { accountId: true, numbers: true, readAt: true } }),
    db.accountSnapshot.findMany({ where: { accountId: { in: ids }, followers: { not: null }, day: { gte: new Date(at - 10 * DAY).toISOString().slice(0, 10) } }, select: { accountId: true, day: true, followers: true, capturedAt: true }, orderBy: { day: "asc" } }),
    db.milestone.findMany({ where: { userId: user.id, accountId: { in: ids }, outcome: { not: "baseline" }, metric: { in: [...GAIN_METRICS] } }, orderBy: { detectedAt: "desc" }, take: 20, select: { key: true, targetId: true, accountId: true, metric: true, threshold: true, detectedAt: true, elapsedMs: true } }),
  ]);
  const sync = new Map(syncs.map((s) => [s.accountId, s]));
  const of = new Map(profiles.map((p) => [p.id, syncOf(p, sync.get(p.id))]));
  const counted: Counted[] = rows.map((row) => {
    const n = numbersOf(row, stored.get(row.id), of.get(row.socialAccountId!) ?? null, at);
    return { row, n, views: n.views.v ?? 0, day: day.get(row.id)?.views ?? 0 };
  });

  const accounts = profiles.map((p): LiveAccount => {
    const mine = counted.filter((c) => c.row.socialAccountId === p.id);
    const sums = Object.fromEntries(SUM_KEYS.map((k) => [k, noSum()])) as Record<SumKey, Sum>;
    const engaged = { acts: 0, views: 0 };
    const gained = zero();
    const past = zero();
    for (const c of mine) {
      for (const k of SUM_KEYS) addNum(sums[k], c.n[k]);
      const e = engagedOf(c.n);
      if (e) {
        engaged.acts += e.acts;
        engaged.views += e.views;
      }
      for (const k of GAIN_KEYS) {
        gained[k] += day.get(c.row.id)?.[k] ?? 0;
        past[k] += before.get(c.row.id)?.[k] ?? 0;
      }
    }
    const s = sync.get(p.id);
    const status = accountSyncStatus(of.get(p.id)!, at);
    const read = kept.find((k) => k.accountId === p.id);
    const history = days.filter((d) => d.accountId === p.id);
    const newest = history.at(-1);
    // The count a week ago, or the oldest there is while the history is younger than that.
    const old = history.filter((d) => at - Date.parse(`${d.day}T00:00:00Z`) >= 6.5 * DAY).at(-1) ?? history[0];
    const oldDays = old ? Math.round((at - old.capturedAt.getTime()) / DAY) : 0;
    const oldest = mine.at(-1)?.row.publishedAt;
    const until = s?.cooldownUntil && s.cooldownUntil.getTime() > at ? s.cooldownUntil.getTime() : null;
    return {
      id: p.id, platform: p.platform, name: nameOf(p), username: p.username, avatar: p.avatar,
      state: accountState(status, until),
      code: s?.lastError && s.lastError !== "PARTIAL" ? s.lastError : null,
      until,
      readAt: Math.max(time(s?.lastSyncAt) ?? 0, time(read?.readAt) ?? 0) || null,
      followers: followersNum(p.platform, parseNumbers(read?.numbers).followers, newest ? { v: newest.followers!, at: newest.capturedAt.getTime() } : null, status),
      followersWas: old && oldDays >= 1 ? { v: old.followers!, days: oldDays } : null,
      posts: mine.length,
      sums, engaged, day: gained,
      before: oldest && at - oldest.getTime() >= 2 * DAY ? past : null,
    };
  });

  const top = (by: (c: Counted) => number, n: number) => [...counted].filter((c) => by(c) > 0).sort((a, b) => by(b) - by(a)).slice(0, n);
  const picked = [...new Set([...counted.slice(0, NEWEST), ...top((c) => c.views, BIGGEST), ...top((c) => c.day, MOVING)])];
  const posts = await detailsOf(picked);
  const body = { accounts, posts, more: counted.length - posts.length, reached: reached.map(reachedOf) };
  return { rev: sign(body), at, ...body };
}

const boardKey = (u: Viewer) => `liveboard:${u.id}:${u.scope ? [...u.scope].sort().join(",") : "all"}`;
export const viewerKey = boardKey;
/** For a page load and for a page that cannot hold a stream: one build every few seconds, however many tabs ask. */
export const liveBoard = (user: Viewer) => cached(boardKey(user), OFTEN, () => buildBoard(user));

export function diffBoard(a: Board, b: Board): BoardPatch | null {
  if (a.rev === b.rev) return null;
  const had = new Map([...a.accounts, ...a.posts].map((x) => [x.id, JSON.stringify(x)]));
  const fresh = <T extends { id: string }>(list: T[]) => list.filter((x) => had.get(x.id) !== JSON.stringify(x));
  const now = new Set([...b.accounts, ...b.posts].map((x) => x.id));
  return { rev: b.rev, at: b.at, accounts: fresh(b.accounts), posts: fresh(b.posts), gone: [...had.keys()].filter((id) => !now.has(id)), more: b.more, reached: JSON.stringify(a.reached) === JSON.stringify(b.reached) ? null : b.reached };
}

/** Posts by words, for the ones past the board's list. */
export async function findPosts(user: Viewer, q: string, at = Date.now()): Promise<LivePost[]> {
  const profiles = (await listProfiles(user.id, user.scope)).filter((p) => !p.mock);
  const ids = profiles.map((p) => p.id);
  const words = q.trim().slice(0, 80);
  if (!ids.length || words.length < 2) return [];
  // Postgres compares case by default; SQLite (local) never does and does not know `mode`.
  const has = { contains: words, ...(/^postgres/.test(process.env.DATABASE_URL ?? "") ? { mode: "insensitive" } : {}) } as Prisma.StringNullableFilter;
  const where: Prisma.PostTargetWhereInput = { ...published(ids), OR: [{ title: has }, { caption: has }, { post: { title: has } }, { post: { hook: has } }] };
  const rows = await db.postTarget.findMany({ where, select: ROW, orderBy: { publishedAt: "desc" }, take: 40 });
  return detailsOf(await countAll(rows, profiles, at));
}

async function countAll(rows: Row[], profiles: ProfileView[], at: number): Promise<Counted[]> {
  const where = { id: { in: rows.map((r) => r.id) } };
  const [stored, day, syncs] = await Promise.all([
    storedOf(where),
    gains(where, at - DAY, null),
    db.accountSyncState.findMany({ where: { accountId: { in: [...new Set(rows.map((r) => r.socialAccountId!))] } }, select: { accountId: true, lastSyncAt: true, lastError: true, lastErrorAt: true, cooldownUntil: true } }),
  ]);
  const of = new Map(profiles.map((p) => [p.id, syncOf(p, syncs.find((s) => s.accountId === p.id))]));
  return rows.map((row) => {
    const n = numbersOf(row, stored.get(row.id), of.get(row.socialAccountId!) ?? null, at);
    return { row, n, views: n.views.v ?? 0, day: day.get(row.id)?.views ?? 0 };
  });
}

/** 404 unless this destination is published on an account this person may see. */
export async function ownedTarget(user: Viewer, targetId: string): Promise<void> {
  const ids = (await listProfiles(user.id, user.scope)).filter((p) => !p.mock).map((p) => p.id);
  if (!(await db.postTarget.findFirst({ where: { ...published(ids), id: targetId }, select: { id: true } }))) throw new HttpError(404, "We couldn't find that post.", "NOT_FOUND");
}

/** One post's own screen: its line, what it gained lately, the account's usual, and the milestones it reached. */
export async function postDetail(user: Viewer, targetId: string, at = Date.now()): Promise<PostDetail> {
  const profiles = (await listProfiles(user.id, user.scope)).filter((p) => !p.mock);
  const row = await db.postTarget.findFirst({
    where: { ...published(profiles.map((p) => p.id)), id: targetId },
    select: { ...ROW, caption: true, description: true, live: { select: { numbers: true, readAt: true, trail: true } } },
  });
  if (!row) throw new HttpError(404, "We couldn't find that post.", "NOT_FOUND");
  const publishedAt = time(row.publishedAt);
  const [counted, rows, milestones, usual] = await Promise.all([
    countAll([row], profiles, at),
    db.targetMetric.findMany({ where: { targetId }, select: { capturedAt: true, views: true }, orderBy: { capturedAt: "asc" } }),
    db.milestone.findMany({ where: { targetId, outcome: { not: "baseline" }, metric: { in: [...GAIN_KEYS] } }, orderBy: [{ detectedAt: "desc" }, { threshold: "desc" }], take: 40, select: { key: true, targetId: true, accountId: true, metric: true, threshold: true, detectedAt: true, elapsedMs: true } }),
    usualFor(row.socialAccountId!, targetId, publishedAt, at).catch(() => ({ total: null, byNow: null })),
  ]);
  const [post] = await detailsOf(counted);
  if (!post) throw new HttpError(404, "We couldn't find that post.", "NOT_FOUND");
  const reads = post.n.views.v === null ? [] : readsFrom(rows.map((r) => ({ at: r.capturedAt.getTime(), views: r.views })), parseTrail(row.live?.trail));
  const line: [number, number][] = thin(reads, 160).map((r) => [r.at, r.total]);
  if (publishedAt !== null && line.length && line[0][0] > publishedAt) line.unshift([publishedAt, 0]);
  return {
    post,
    caption: (row.caption ?? row.description)?.trim() || null,
    line,
    hour: gainedOver(reads, at, HOUR, publishedAt),
    last24: gainedOver(reads, at, DAY, publishedAt),
    usual,
    milestones: milestones.map(reachedOf),
    readAt: time(row.live?.readAt) ?? time(rows.at(-1)?.capturedAt),
  };
}
