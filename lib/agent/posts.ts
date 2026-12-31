import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { fmtHandle } from "../handle";
import { PLATFORMS, type Platform } from "../domain";
import { needsCaption } from "../calendar/where";
import { ACTIVE_WHERE, searchWhere } from "../posts/library";
import { postAccountWhere } from "../profiles-core";
import type { Entities, StatusFilter } from "./intent-core";
import { agentMayUse } from "./policy-core";
import { agentMayDo, type OnceGrant, type OpPerm } from "./operations-core";
import { SCHEDULED_TARGET_STATUSES } from "./contract";
import { editedHere, type EditedTexts } from "./captions/caption-state-core";
import { editedTexts } from "./services/scheduled";
import { statusesFor } from "./task-core";
import type { AgentSettingsView } from "./types";
import type { PostLine } from "./views";

/**
 * R1565 Outlly Agent 2.0: how the agent finds existing posts. One query builder for every "which posts" question
 * (scheduled, drafts, published, failed, a batch, a search), always inside the workspace, the member's accounts and
 * the creator's agent settings. Posts come from here and nowhere else: a model never names one.
 * The date range is on the SCHEDULED time (a published post is found by when it went out, a failed one by when it
 * was due). Archived and deleted posts, and posts that are going out right now, are never returned.
 */

/** Who the agent is working for on this turn. R1628: `op` is the kind of work being done and `once` this task's one-time yes; both decide which accounts are open to it. */
/** `reachesAll`: the owner or a manager with every account (lib/agent/task.ts reachOf). Left out, only the person's own tasks. */
/** `pick` (R1574): the accounts this chat is scoped to (lib/agent/settings.ts conversationScope). It narrows which posts are looked at and never grants anything. */
export type Who = { ownerId: string; actorId: string; scope: string[] | null; settings: AgentSettingsView; tz: string; now: Date; reachesAll?: boolean; pick?: string[] | null; op?: OpPerm; once?: OnceGrant | null };

export type PostQuery = {
  statuses: StatusFilter[];
  from?: Date | null;
  to?: Date | null;
  platforms?: Platform[] | null;
  accountIds?: string[] | null;
  batch?: string | null;
  format?: string | null;
  query?: string | null;
  missingCaption?: boolean;
  /** Only these posts (the posts of an earlier operation). */
  postIds?: string[] | null;
  /** Destinations and whole posts an earlier operation already covered. */
  excludeTargetIds?: string[] | null;
  excludePostIds?: string[] | null;
  limit?: number | null;
  /** R1575: "desc" reads the latest first, so a capped read (diagnose) keeps the newest posts, not the oldest. */
  order?: "asc" | "desc";
  /** R1598: posts of a series by their part ("Part 2" = title "Part 02", caption "Part 2 of 10"); "any" = every part. */
  parts?: number[] | "any" | null;
  partsInTitle?: boolean;
  /** R1598: accountIds is the chat's pick (not accounts the creator named), so posts outside it are counted and said. */
  picked?: boolean;
};

/** R1598: the parts a search names, as intent-core partsQuery writes them ("Part", "Part 2", "Part 1, 2"). */
export function partsOf(query: string | null | undefined): number[] | "any" | null {
  const m = /^\s*parts?(?:\s+(\d{1,3}(?:\s*(?:,|and|&)\s*\d{1,3})*))?(?:\s+in the title)?\s*$/i.exec(query ?? "");
  if (!m) return null;
  return m[1] ? [...new Set(m[1].match(/\d{1,3}/g)!.map(Number))] : "any";
}

/** True when the post's title, hook or a destination's words name one of the parts. */
/** `titleOnly` (R1598, "part 1 in the title"): a caption that mentions another part ("Part 1 was yesterday") never counts. */
export function hasPart(p: Pick<FoundPost, "title" | "hook" | "targets">, parts: number[] | "any", titleOnly = false): boolean {
  const texts = titleOnly ? [p.title, ...p.targets.map((t) => t.title)] : [p.title, p.hook, ...p.targets.flatMap((t) => [t.title, t.caption, t.description])];
  const re = parts === "any" ? /\bpart\s*0*\d{1,3}\b/i : new RegExp(`\\bpart\\s*0*(?:${parts.join("|")})\\b`, "i");
  return texts.some((t) => !!t && re.test(t));
}

const TARGET = { id: true, platform: true, socialAccountId: true, title: true, caption: true, description: true, hashtags: true, firstComment: true, thread: true, platformStatus: true } as const;
const POST = {
  id: true,
  status: true,
  format: true,
  title: true,
  hook: true,
  scheduledAt: true,
  publishedAt: true,
  updatedAt: true,
  batchId: true,
  batchName: true,
  mediaId: true,
  media: { select: { originalFilename: true } },
  targets: { select: TARGET, orderBy: { createdAt: "asc" as const } },
} as const;
export type FoundPost = Prisma.PostGetPayload<{ select: typeof POST }>;
export type FoundTarget = FoundPost["targets"][number];

/** One operation takes at most this many posts; more than that is said, never silently dropped. */
export const MAX_POSTS = 2000;
const PAGE = 200;
/** R1595: a destination still waiting to go out (lib/agent/contract.ts SCHEDULED_TARGET_STATUSES). */
export const SCHEDULED_TARGET: Prisma.PostTargetWhereInput = { platformStatus: { in: [...SCHEDULED_TARGET_STATUSES] }, practice: false };
const ci = (process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};

function statusClause(s: StatusFilter, from: Date | null, to: Date | null, dest: Prisma.PostTargetWhereInput = {}): Prisma.PostWhereInput {
  const span = from && to ? { gte: from, lt: to } : from ? { gte: from } : to ? { lt: to } : null;
  switch (s) {
    case "scheduled":
      // R1595 (spec 5): scheduled by destination, not by the rollup. YouTube published + Instagram pending rolls up to
      // "publishing" and is still scheduled on Instagram. A draft's destinations are pending too, so drafts stay out.
      // The asked platform and account are held on the SAME destination: IG published + YT pending is not "scheduled on IG".
      return { status: { not: "draft" }, scheduledAt: span ?? { not: null }, targets: { some: { ...SCHEDULED_TARGET, ...dest } } };
    case "draft":
      return { status: "draft", ...(span ? { scheduledAt: span } : {}) };
    case "published":
      return { status: "published", ...(span ? { OR: [{ publishedAt: span }, { publishedAt: null, scheduledAt: span }] } : {}) };
    case "failed":
      return { status: { in: ["failed", "partial"] }, ...(span ? { OR: [{ scheduledAt: span }, { scheduledAt: null, updatedAt: span }] } : {}) };
  }
}

export function whereOf(who: Pick<Who, "ownerId" | "scope">, q: PostQuery): Prisma.PostWhereInput {
  const dest: Prisma.PostTargetWhereInput = { ...(q.platforms?.length ? { platform: { in: q.platforms } } : {}), ...(q.accountIds?.length ? { socialAccountId: { in: q.accountIds } } : {}) };
  const AND: Prisma.PostWhereInput[] = [ACTIVE_WHERE as Prisma.PostWhereInput, postAccountWhere(null, who.scope) as Prisma.PostWhereInput, { OR: q.statuses.map((s) => statusClause(s, q.from ?? null, q.to ?? null, dest)) }, ...(searchWhere(q.query) as Prisma.PostWhereInput[])];
  if (q.platforms?.length) AND.push({ targets: { some: { platform: { in: q.platforms } } } });
  if (q.accountIds?.length) AND.push({ targets: { some: { socialAccountId: { in: q.accountIds } } } });
  if (q.batch) AND.push({ OR: [{ batchId: q.batch }, { batchName: { contains: q.batch.slice(0, 100), ...ci } }] });
  if (q.format) AND.push({ format: q.format });
  // R1595: missingCaption is decided per destination in JS (findPosts, captionMissing), never by "no text at all" in SQL.
  if (q.postIds) AND.push({ id: { in: q.postIds } });
  if (q.excludePostIds?.length) AND.push({ id: { notIn: q.excludePostIds } });
  // The exact part is checked in JS (hasPart): "part 1" in SQL would also match "Part 10".
  if (q.parts) AND.push(...(searchWhere("part") as Prisma.PostWhereInput[]));
  return { userId: who.ownerId, AND };
}

/** R1628: the one check every tool uses for an account: the settings, a grant for this kind of change, or this task's yes.
 *  Without an `op` only the settings' own account list counts, so a caller that forgot to say what it does gets less, never more. */
export const mayDo = (who: Pick<Who, "scope" | "settings" | "op" | "once">, a: { id: string | null | undefined; platform: string }): boolean => (who.op ? agentMayDo(who.scope, who.settings.permissions, a, who.op, who.once) : agentMayUse(who.scope, who.settings.permissions, a));

/** The destinations of a post this turn may touch: the asked platforms and accounts, and only accounts the agent may use. */
export function targetsInScope(who: Pick<Who, "scope" | "settings" | "op" | "once">, post: FoundPost, q: Pick<PostQuery, "platforms" | "accountIds" | "excludeTargetIds">): FoundTarget[] {
  const skip = q.excludeTargetIds?.length ? new Set(q.excludeTargetIds) : null;
  return post.targets.filter((t) => {
    if (q.platforms?.length && !(q.platforms as string[]).includes(t.platform)) return false;
    if (q.accountIds?.length && !(t.socialAccountId && q.accountIds.includes(t.socialAccountId))) return false;
    if (skip?.has(t.id)) return false;
    return mayDo(who, { id: t.socialAccountId, platform: t.platform });
  });
}

/**
 * R1574: the destinations of a post the creator may work on but the agent settings keep the agent away from. They are
 * shown as blocked (with Review permissions), never silently left out.
 */
export function blockedTargets(who: Pick<Who, "scope" | "settings" | "op" | "once">, post: FoundPost, q: Pick<PostQuery, "platforms" | "accountIds" | "excludeTargetIds">): FoundTarget[] {
  const skip = q.excludeTargetIds?.length ? new Set(q.excludeTargetIds) : null;
  return post.targets.filter((t) => {
    if (q.platforms?.length && !(q.platforms as string[]).includes(t.platform)) return false;
    if (q.accountIds?.length && !(t.socialAccountId && q.accountIds.includes(t.socialAccountId))) return false;
    if (skip?.has(t.id)) return false;
    const a = { id: t.socialAccountId, platform: t.platform };
    return agentMayUse(who.scope, null, a) && !mayDo(who, a);
  });
}

/** Most posts kept aside as blocked in one change; more than that are only counted. */
const MAX_BLOCKED = 500;

/** `blocked` (R1574): posts the query matched whose every asked destination is outside what the agent may use. */
export type Found = { posts: FoundPost[]; total: number; truncated: boolean; notAllowed: number; blocked: FoundPost[]; outside?: Found };

/**
 * Every post the query matches, read page by page (never just the first page), soonest first (latest first with `order: "desc"`). `limit` keeps the
 * first N. Posts whose every destination is outside what the agent may use are counted in `notAllowed` and left out.
 */
const SOONEST_FIRST: Prisma.PostOrderByWithRelationInput[] = [{ scheduledAt: { sort: "asc", nulls: "last" } }, { id: "asc" }];
// R1575: a post published right away has no scheduledAt, so the latest-first read goes by publishedAt first.
const NEWEST_FIRST: Prisma.PostOrderByWithRelationInput[] = [{ publishedAt: { sort: "desc", nulls: "last" } }, { scheduledAt: { sort: "desc", nulls: "last" } }, { id: "desc" }];

/**
 * R1595 (spec 6): a post needs a caption when a destination this turn may touch has no real one: null, empty,
 * whitespace, a file name, a bare "Part N of M", the title again, a stub, or the field the publisher reads is empty.
 * A destination still holding words the creator edited by hand (`edited`, per destination) counts as theirs.
 */
export function captionMissing(p: FoundPost, targets: FoundTarget[], edited: EditedTexts): boolean {
  const ctx = { filename: p.media?.originalFilename ?? null, postTitle: p.title, hook: p.hook };
  return targets.some((t) => needsCaption(t, { ...ctx, userEdited: editedHere(edited.get(p.id), t) }));
}

export async function findPosts(who: Who, q: PostQuery): Promise<Found> {
  const where = whereOf(who, q);
  const want = Math.min(q.limit && q.limit > 0 ? q.limit : MAX_POSTS, MAX_POSTS);
  const posts: FoundPost[] = [];
  const blocked: FoundPost[] = [];
  let notAllowed = 0;
  let more = false;
  for (let skip = 0; ; skip += PAGE) {
    const page = await db.post.findMany({ where, select: POST, orderBy: q.order === "desc" ? NEWEST_FIRST : SOONEST_FIRST, skip, take: PAGE });
    const edited = q.missingCaption ? await editedTexts(who.ownerId, page.map((p) => p.id)) : null;
    for (const p of page) {
      if (q.parts && !hasPart(p, q.parts, q.partsInTitle)) continue;
      if (edited && p.targets.length) {
        // Judged on the destinations the agent may write; a post the agent can't reach at all is judged as a whole, so it is still counted below.
        const mine = targetsInScope(who, p, { platforms: q.platforms, accountIds: q.accountIds });
        if (!captionMissing(p, mine.length ? mine : p.targets, edited)) continue;
      }
      // A post with no destinations yet (a bare draft) has nothing the agent could be kept away from.
      if (p.targets.length && !targetsInScope(who, p, q).length) {
        // Left out because an earlier operation already covered it is not the same as not allowed.
        if (!targetsInScope(who, p, { platforms: q.platforms, accountIds: q.accountIds }).length) {
          notAllowed++;
          if (blocked.length < MAX_BLOCKED && blockedTargets(who, p, q).length) blocked.push(p);
        }
        continue;
      }
      if (posts.length >= want) {
        more = true;
        break;
      }
      posts.push(p);
    }
    if (more || page.length < PAGE) break;
  }
  // R1598: nothing on the chat's accounts is never "none" while the same ask matches posts elsewhere.
  const outside = q.picked && q.accountIds?.length && !posts.length && !notAllowed ? await findPosts(who, { ...q, accountIds: null, picked: false }) : null;
  return { posts, total: posts.length, truncated: more && !q.limit, notAllowed, blocked, ...(outside && (outside.posts.length || outside.notAllowed) ? { outside } : {}) };
}

/**
 * With missingCaption, "no caption" is judged per destination (captionMissing), the same way findPosts judges it, and
 * the read stops at MAX_POSTS matches (REVIEW2 N7): a count of MAX_POSTS means "MAX_POSTS or more".
 */
export async function countPosts(who: Who, q: PostQuery): Promise<number> {
  if (!q.missingCaption) return db.post.count({ where: whereOf(who, q) });
  const where = whereOf(who, q);
  let n = 0;
  for (let skip = 0; n < MAX_POSTS && skip < MAX_POSTS * 5; skip += PAGE) {
    const page = await db.post.findMany({ where, select: POST, orderBy: SOONEST_FIRST, skip, take: PAGE });
    const edited = await editedTexts(who.ownerId, page.map((p) => p.id));
    for (const p of page) {
      if (!p.targets.length || (q.parts && !hasPart(p, q.parts, q.partsInTitle))) continue;
      const mine = targetsInScope(who, p, { platforms: q.platforms, accountIds: q.accountIds });
      if (captionMissing(p, mine.length ? mine : p.targets, edited)) n++;
    }
    if (page.length < PAGE) break;
  }
  return Math.min(n, MAX_POSTS);
}

export async function getPost(who: Who, id: string): Promise<FoundPost | null> {
  // Archived and deleted posts are never returned, by id either (the same rule whereOf applies to every search).
  const p = await db.post.findFirst({ where: { id, userId: who.ownerId, AND: [ACTIVE_WHERE as Prisma.PostWhereInput, postAccountWhere(null, who.scope) as Prisma.PostWhereInput] }, select: POST });
  return p ?? null;
}

/** Connected accounts by the names the creator typed (a handle or a display name). Unknown names come back as they were. */
export async function resolveAccounts(who: Pick<Who, "ownerId" | "scope" | "settings" | "op" | "once">, names: string[]): Promise<{ ids: string[]; unknown: string[]; all: { id: string; platform: string; name: string }[] }> {
  const rows = await db.socialAccount.findMany({ where: { userId: who.ownerId, status: { not: "disconnected" } }, select: { id: true, platform: true, username: true, displayName: true }, orderBy: { createdAt: "asc" } });
  const usable = rows.filter((a) => mayDo(who, a));
  // R1574: a named account the agent settings leave out is still found, so the change can show it as blocked.
  const reachable = rows.filter((a) => agentMayUse(who.scope, null, a));
  const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/^@/, "").toLowerCase();
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const n of names) {
    const k = norm(n);
    const hit = reachable.filter((a) => norm(a.username) === k || norm(a.displayName) === k);
    const near = hit.length ? hit : reachable.filter((a) => k.length >= 3 && (norm(a.username).includes(k) || norm(a.displayName).includes(k)));
    if (near.length) for (const a of near) ids.push(a.id);
    else unknown.push(n);
  }
  return { ids: [...new Set(ids)], unknown, all: usable.map((a) => ({ id: a.id, platform: a.platform, name: a.username || a.displayName || a.platform })) };
}

export async function accountNames(ownerId: string, ids: (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (!want.length) return out;
  for (const a of await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: want } }, select: { id: true, username: true, displayName: true } })) out.set(a.id, fmtHandle(a.username) || (a.displayName ?? ""));
  return out;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const firstWords = (t: FoundTarget | undefined) => (t?.caption || t?.description || t?.title || "").trim().split(/\n/)[0] ?? "";

/** What a post is called in a list: its working title, its hook, the start of its caption, else its file. */
export function titleOf(p: FoundPost): string {
  return clip((p.title || p.hook || p.targets.map(firstWords).find(Boolean) || p.media?.originalFilename || "Untitled post").trim().replace(/\s+/g, " "), 80);
}

export const whenOf = (p: Pick<FoundPost, "status" | "scheduledAt" | "publishedAt">): Date | null => (p.status === "published" ? (p.publishedAt ?? p.scheduledAt) : p.scheduledAt);

const NONE: EditedTexts = new Map();
/** R1595: `hasCaption` = every destination holds real words (a placeholder is not a caption). */
export function lineOf(p: FoundPost): PostLine {
  const platforms = PLATFORMS.filter((x) => p.targets.some((t) => t.platform === x));
  return { id: p.id, title: titleOf(p), status: p.status === "partial" ? "failed" : p.status, at: whenOf(p)?.toISOString() ?? null, platforms, hasCaption: p.targets.length > 0 && !captionMissing(p, p.targets, NONE) };
}

/**
 * Entities (words and rule output) as a query. References to an earlier operation are read from its stored rows:
 * "those posts" = the posts it covered, "the remaining ones" = everything it did not.
 */
export async function queryOf(who: Who, e: Entities): Promise<{ query: PostQuery; unknownAccounts: string[]; accounts: { id: string; platform: string; name: string }[] }> {
  const statuses = statusesFor(e);
  const q: PostQuery = {
    statuses,
    from: e.range ? new Date(e.range.from) : null,
    to: e.range ? new Date(e.range.to) : null,
    platforms: e.platforms?.length ? e.platforms : null,
    batch: e.batch,
    format: e.format,
    query: partsOf(e.query) ? null : e.query,
    parts: partsOf(e.query),
    partsInTitle: / in the title$/i.test(e.query ?? ""),
    missingCaption: e.missingCaption,
    limit: e.limit,
  };
  // "The next five scheduled posts": from now on, soonest first.
  if (e.limit && !e.range && statuses.length === 1 && statuses[0] === "scheduled") q.from = who.now;
  // R1588: spreading posts out, and questions about the calendar, are about what is still to come.
  if (!e.range && (e.action === "redistribute" || e.action === "check_schedule")) q.from = who.now;
  let unknownAccounts: string[] = [];
  let accounts: { id: string; platform: string; name: string }[] = [];
  if (e.accountNames?.length) {
    const r = await resolveAccounts(who, e.accountNames);
    unknownAccounts = r.unknown;
    accounts = r.all;
    // Nothing matched: an id no account has, so the query finds nothing instead of everything.
    q.accountIds = r.ids.length ? r.ids : ["none"];
  } else if (who.pick?.length) {
    // R1574: the accounts this chat is scoped to. Accounts named in the message win over the chat's scope.
    q.accountIds = who.pick;
    q.picked = true;
  }
  if (e.fromOperationId) {
    const rows = await db.agentOperationChange.findMany({ where: { operationId: e.fromOperationId, ownerId: who.ownerId }, select: { postId: true }, distinct: ["postId"] });
    q.postIds = rows.map((r) => r.postId);
  }
  if (e.excludeOperationId) {
    const rows = await db.agentOperationChange.findMany({ where: { operationId: e.excludeOperationId, ownerId: who.ownerId, status: { in: ["applied", "already"] } }, select: { postId: true, targetId: true } });
    q.excludeTargetIds = rows.flatMap((r) => (r.targetId ? [r.targetId] : []));
    q.excludePostIds = [...new Set(rows.filter((r) => !r.targetId).map((r) => r.postId))];
  }
  return { query: q, unknownAccounts, accounts };
}
