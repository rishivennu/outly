import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import { pickedPosts } from "@/lib/posts/pick-server";
import { inScope, type Scope } from "@/lib/profiles-core";
import { postView, type PostView } from "@/lib/services";
import type { AccountState } from "@/lib/posts/attention";
import { dayKey } from "@/lib/client/tz";
import { DRAFTS_PAGE, UPCOMING_PAGE, rangeOf, visibleDays } from "./range";
import { BATCHES_MAX, SEARCH_PAGE, accountIdsOf, type CalBatch, type CalFilters, type CalSummary } from "./filters";
import { ATTENTION_WHERE, filterWhere } from "./where";

type U = Pick<SessionUser, "id" | "scope">;

/** A post as the calendar holds it: the shared view plus what "Requires attention" needs and PostView leaves out. */
export type CalendarPost = PostView & { accountIds: Record<string, string | null>; slideCount: number };

const INCLUDE = { targets: true, media: true, reviews: { orderBy: { createdAt: "desc" } }, _count: { select: { items: true } } } satisfies Prisma.PostInclude;
type Row = Prisma.PostGetPayload<{ include: typeof INCLUDE }>;

async function view(rows: Row[]): Promise<CalendarPost[]> {
  return Promise.all(
    rows.map(async (r) => ({
      ...(await postView(r)),
      accountIds: Object.fromEntries(r.targets.map((t) => [t.id, t.socialAccountId])),
      slideCount: r._count.items,
    })),
  );
}

async function scoped(user: U, extra: Prisma.PostWhereInput, f?: CalFilters | null): Promise<Prisma.PostWhereInput> {
  // R1624: the profiles picked on the page, with the posts not tied to a profile yet (lib/posts/pick-where.ts).
  const where = await pickedPosts(user, accountIdsOf(f?.account), !!f?.every || !!f?.platform);
  // R1219: an archived post is out of the active views; the calendar is one. R1558: search and filters narrow it further.
  return { AND: [{ userId: user.id, archivedAt: null }, where, extra, ...filterWhere(f && { ...f, account: null })] };
}

/** R1558: the account filter names them. */
export type CalendarAccount = AccountState & { name: string; avatar?: string | null; displayName?: string | null };

/** The accounts a post can go out on, without tokens: enough to tell whether it still can. A scoped member sees only theirs. */
export async function accountStates(userId: string, scope: Scope = null): Promise<CalendarAccount[]> {
  const rows = await db.socialAccount.findMany({
    where: { userId },
    select: { id: true, platform: true, status: true, tokenExpiresAt: true, refreshToken: true, username: true, displayName: true, avatar: true },
    orderBy: { createdAt: "asc" },
  });
  // Same rule as profileOnline: an account with a refresh token renews itself, so its expiry is not a deadline.
  return rows.filter((a) => inScope(scope, a.id)).map((a) => ({ id: a.id, platform: a.platform, status: a.status, expiresAt: a.refreshToken || !a.tokenExpiresAt ? null : a.tokenExpiresAt.toISOString(), name: a.username ?? "", avatar: a.avatar ?? null, displayName: a.displayName ?? null }));
}

/** Most posts one range returns. A month of a very busy studio still fits; past this the grid would be unreadable anyway. */
export const RANGE_CAP = 400;

/** Everything placed in [from, to): booked there, or (never booked) went out there. `truncated`: there were more than RANGE_CAP. */
export async function loadRangePage(user: U, from: Date, to: Date, f?: CalFilters | null): Promise<{ posts: CalendarPost[]; truncated: boolean }> {
  const rows = await db.post.findMany({
    where: await scoped(user, placedIn(from, to), f),
    include: INCLUDE,
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    take: RANGE_CAP + 1,
  });
  return { posts: await view(rows.slice(0, RANGE_CAP)), truncated: rows.length > RANGE_CAP };
}

export async function loadRange(user: U, from: Date, to: Date, f?: CalFilters | null): Promise<CalendarPost[]> {
  return (await loadRangePage(user, from, to, f)).posts;
}

const placedIn = (from: Date, to: Date): Prisma.PostWhereInput => ({ OR: [{ scheduledAt: { gte: from, lt: to } }, { scheduledAt: null, publishedAt: { gte: from, lt: to } }] });

type Page = { posts: CalendarPost[]; nextCursor: string | null };

async function paged(user: U, extra: Prisma.PostWhereInput, orderBy: Prisma.PostOrderByWithRelationInput[], cursor: string | null, take: number, cap: number, f?: CalFilters | null): Promise<Page> {
  const n = Math.max(1, Math.min(cap, Math.floor(take) || cap));
  // A cursor from another account (or a deleted post) never pages into someone else's posts.
  const from = cursor ? await db.post.findFirst({ where: { id: cursor, userId: user.id }, select: { id: true } }) : null;
  if (cursor && !from) return { posts: [], nextCursor: null };
  const rows = await db.post.findMany({ where: await scoped(user, extra, f), include: INCLUDE, orderBy, take: n + 1, ...(from ? { cursor: { id: from.id }, skip: 1 } : {}) });
  const page = rows.slice(0, n);
  return { posts: await view(page), nextCursor: rows.length > n ? page[page.length - 1].id : null };
}

/** Booked from now on, soonest first, a page at a time. */
export function loadUpcoming(user: U, cursor: string | null = null, take = UPCOMING_PAGE, now = new Date(), f?: CalFilters | null) {
  return paged(user, { scheduledAt: { gte: now }, status: { notIn: ["published"] } }, [{ scheduledAt: "asc" }, { id: "asc" }], cursor, take, UPCOMING_PAGE, f);
}

/** Drafts with no date: they live in a tray, never on a day. */
export function loadUnscheduled(user: U, cursor: string | null = null, take = DRAFTS_PAGE, f?: CalFilters | null) {
  return paged(user, { status: "draft", scheduledAt: null }, [{ updatedAt: "desc" }, { id: "desc" }], cursor, take, DRAFTS_PAGE * 3, f);
}

/** R1558: a search cursor: "s.<id>" inside the dated posts, "n" or "n.<id>" in the undated ones after them. */
export const SEARCH_CURSOR = /^(s\.[A-Za-z0-9_-]{1,64}|n(\.[A-Za-z0-9_-]{1,64})?)$/;

/**
 * R1558: every post the search and filters find, across all dates (not only the loaded window): dated ones in
 * time order first (sorted on a non-null column, so the cursor is exact), then the undated drafts, newest edit first.
 */
export async function loadSearch(user: U, f: CalFilters | null, cursor: string | null = null, take = SEARCH_PAGE): Promise<Page> {
  if (cursor && !SEARCH_CURSOR.test(cursor)) return { posts: [], nextCursor: null };
  const phase = cursor?.[0] ?? "s";
  const id = cursor && cursor.length > 2 ? cursor.slice(2) : null;
  const n = Math.max(1, Math.min(SEARCH_PAGE, Math.floor(take) || SEARCH_PAGE));
  const posts: CalendarPost[] = [];
  const undated: Prisma.PostWhereInput = { scheduledAt: null };
  if (phase === "s") {
    const a = await paged(user, { scheduledAt: { not: null } }, [{ scheduledAt: "asc" }, { id: "asc" }], id, n, SEARCH_PAGE, f);
    if (a.nextCursor) return { posts: a.posts, nextCursor: `s.${a.nextCursor}` };
    posts.push(...a.posts);
    if (posts.length >= n) {
      const more = await db.post.findFirst({ where: await scoped(user, undated, f), select: { id: true } });
      return { posts, nextCursor: more ? "n" : null };
    }
  }
  const b = await paged(user, undated, [{ updatedAt: "desc" }, { id: "desc" }], phase === "n" ? id : null, n - posts.length, SEARCH_PAGE, f);
  return { posts: [...posts, ...b.posts], nextCursor: b.nextCursor ? `n.${b.nextCursor}` : null };
}

/** R1558: the batches this studio booked (Create > Batch), newest first, for the Batch filter. */
export async function loadBatches(user: U, f?: CalFilters | null): Promise<CalBatch[]> {
  const rows = await db.post.groupBy({
    by: ["batchId", "batchName"],
    where: await scoped(user, { batchId: { not: null } }, f),
    _count: { _all: true },
    _min: { scheduledAt: true },
    _max: { scheduledAt: true, createdAt: true },
    // R1558: newest batches first, bounded in the database (a name edit can split one id over rows, merged below).
    orderBy: { _max: { createdAt: "desc" } },
    take: BATCHES_MAX * 4,
  });
  const m = new Map<string, CalBatch & { made: number; top: number }>();
  for (const r of rows) {
    if (!r.batchId) continue;
    const c = r._count._all;
    const first = r._min.scheduledAt?.toISOString() ?? null;
    const last = r._max.scheduledAt?.toISOString() ?? null;
    const made = r._max.createdAt ? +r._max.createdAt : 0;
    const b = m.get(r.batchId);
    if (!b) {
      m.set(r.batchId, { id: r.batchId, name: r.batchName?.trim() || "Untitled batch", count: c, first, last, made, top: c });
      continue;
    }
    // A batch renamed on some of its posts keeps the name most of them carry.
    if (c > b.top && r.batchName?.trim()) Object.assign(b, { name: r.batchName.trim(), top: c });
    b.count += c;
    if (first && (!b.first || first < b.first)) b.first = first;
    if (last && (!b.last || last > b.last)) b.last = last;
    b.made = Math.max(b.made, made);
  }
  return [...m.values()]
    .sort((a, b) => b.made - a.made || (a.id < b.id ? -1 : 1))
    .slice(0, BATCHES_MAX)
    .map(({ id, name, count, first, last }) => ({ id, name, count, first, last }));
}

/** R1558: the summary chips, one round trip: booked from now on, out or going out today and this week (in `tz`), and needing attention. */
export async function loadSummary(user: U, tz: string, now = new Date(), f?: CalFilters | null): Promise<CalSummary> {
  const today = dayKey(now, tz);
  const d = rangeOf(visibleDays("day", today), tz);
  const w = rangeOf(visibleDays("week", today), tz);
  const booked: Prisma.PostWhereInput = { status: { not: "draft" } };
  const base = await scoped(user, {}, f);
  const count = (extra: Prisma.PostWhereInput) => db.post.count({ where: { AND: [base, extra] } });
  const [upcoming, inDay, inWeek, attention] = await Promise.all([
    count({ status: "scheduled", scheduledAt: { gte: now } }),
    count({ AND: [booked, placedIn(d.from, d.to)] }),
    count({ AND: [booked, placedIn(w.from, w.to)] }),
    count(ATTENTION_WHERE),
  ]);
  return { upcoming, today: inDay, week: inWeek, attention };
}
