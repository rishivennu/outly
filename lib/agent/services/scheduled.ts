import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "../../db";
import { isPlatform, type Platform } from "../../domain";
import { fmtHandle } from "../../handle";
import { coverPreviewBase, isPublicPath, mediaPreviewBase, previewKey, previewPath } from "../../media/preview-core";
import { ACTIVE_WHERE } from "../../posts/library";
import { postAccountWhere } from "../../profiles-core";
import { captionState, editedHere, editedKey, type EditedTexts } from "../captions/caption-state-core";
import { SCHEDULED_TARGET_STATUSES, type ContentType, type ScheduledPage, type ScheduledQuery, type ScheduledService, type TargetRow, type TargetStatus } from "../contract";

/**
 * R1595 (spec 5): scheduled retrieval by DESTINATION, never by the Post.status rollup. A post whose YouTube copy went
 * out and whose Instagram copy still waits rolls up to "publishing" (lib/domain.ts derivePostStatus); its Instagram
 * destination is still scheduled and is returned here. Inside the owner's workspace and the member's scope, on the
 * resolved ready accounts only. No range = everything from now on. Keyset paging on (post.scheduledAt, target.id),
 * so nothing is silently capped: `total` counts every match and bulk work reads until nextCursor is null.
 * Targets on other accounts in scope come back as `restricted` counts, targets with no account as `unlinked`.
 */

export const PAGE_SIZE = 30;
const MAX_PAGE = 500;

const FORMATS: Record<ContentType, string[]> = { reel: ["video"], video: ["video"], short: ["video"], post: ["photo", "carousel"], carousel: ["carousel"], story: ["story"], text: ["text"] };

export function contentTypeOf(format: string | null | undefined, platform: string): ContentType | null {
  switch (format) {
    case "video":
      return platform === "instagram" || platform === "facebook" ? "reel" : "video";
    case "photo":
      return "post";
    case "carousel":
      return "carousel";
    case "story":
      return "story";
    case "text":
      return "text";
    default:
      return null;
  }
}

/** The largest time a Date holds (ECMA-262); beyond it the cursor is junk, read as the first page (REVIEW2 N6). */
const MAX_TIME = 8.64e15;

export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify([at.getTime(), id])).toString("base64url");
}
export function decodeCursor(c: string | null | undefined): { at: Date; id: string } | null {
  if (!c) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    if (Array.isArray(v) && typeof v[0] === "number" && Number.isFinite(v[0]) && Math.abs(v[0]) <= MAX_TIME && typeof v[1] === "string" && v[1].length <= 64) return { at: new Date(v[0]), id: v[1] };
  } catch {
    /* a bad cursor reads as the first page */
  }
  return null;
}

/** The picture the Calendar shows: the creator's cover, else the file's thumbnail. A gateway path, never a storage key. */
export function thumbOf(p: { id: string; coverKey: string | null; media: { id: string; storageKey: string; thumbnailKey: string | null; mimeType: string } | null }): string | null {
  const cover = p.coverKey && !p.coverKey.startsWith("sample/") ? (isPublicPath(p.coverKey) ? p.coverKey : previewPath(coverPreviewBase(p.id), "file", p.coverKey)) : null;
  if (cover) return cover;
  const key = p.media ? previewKey(p.media, "thumb") : null;
  return key ? (isPublicPath(key) ? key : previewPath(mediaPreviewBase(p.media!.id), "thumb", key)) : null;
}

/** Destinations still waiting to go out, before the account filter. Shared by the page, the total and the side counts. */
export function scheduledBaseWhere(q: Pick<ScheduledQuery, "ownerId" | "scope" | "platforms" | "contentType" | "from" | "to">, now: Date): Prisma.PostTargetWhereInput {
  const at: Prisma.DateTimeFilter = { gte: q.from ?? now, ...(q.to ? { lt: q.to } : {}) };
  return {
    platformStatus: { in: [...SCHEDULED_TARGET_STATUSES] },
    practice: false,
    ...(q.platforms?.length ? { platform: { in: q.platforms } } : {}),
    post: {
      userId: q.ownerId,
      // A draft's destinations are "pending" too: only a booked post counts.
      status: { not: "draft" },
      scheduledAt: at,
      AND: [ACTIVE_WHERE as Prisma.PostWhereInput, postAccountWhere(null, q.scope) as Prisma.PostWhereInput],
      ...(q.contentType ? { format: { in: FORMATS[q.contentType] } } : {}),
    },
  };
}

const SELECT = {
  id: true,
  platform: true,
  socialAccountId: true,
  platformStatus: true,
  title: true,
  caption: true,
  description: true,
  socialAccount: { select: { username: true, displayName: true } },
  post: { select: { id: true, title: true, hook: true, format: true, scheduledAt: true, coverKey: true, media: { select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true, originalFilename: true } } } },
} as const;
type Raw = Prisma.PostTargetGetPayload<{ select: typeof SELECT }>;

/**
 * Words the creator edited by hand, per post (lib/ai/signals.ts finalText). Matched per destination with editedHere:
 * an edit on Instagram never vouches for the YouTube description (REVIEW2 S5).
 */
export async function editedTexts(ownerId: string, postIds: string[]): Promise<EditedTexts> {
  const out = new Map<string, string[]>();
  if (!postIds.length) return out;
  for (let i = 0; i < postIds.length; i += 500) {
    const rows = await db.captionSignal.findMany({ where: { userId: ownerId, postId: { in: postIds.slice(i, i + 500) }, kind: { in: ["edited", "replaced"] }, finalText: { not: null } }, select: { postId: true, finalText: true } });
    for (const r of rows) {
      const k = editedKey(r.finalText);
      if (r.postId && k) out.set(r.postId, [...(out.get(r.postId) ?? []), k]);
    }
  }
  return out;
}

/** Destinations an approved caption-writing operation is still saving: their words are not final yet. */
async function writingNow(ownerId: string, targetIds: string[]): Promise<Set<string>> {
  if (!targetIds.length) return new Set();
  const rows = await db.agentOperationChange.findMany({
    where: { ownerId, targetId: { in: targetIds }, status: "pending", field: { in: ["caption", "description"] }, operation: { kind: "generate_captions", status: { in: ["approved", "executing", "verifying"] } } },
    select: { targetId: true },
  });
  return new Set(rows.flatMap((r) => (r.targetId ? [r.targetId] : [])));
}

export async function rowsOf(ownerId: string, raws: Raw[]): Promise<TargetRow[]> {
  const edited = await editedTexts(ownerId, [...new Set(raws.map((r) => r.post.id))]);
  const writing = await writingNow(ownerId, raws.map((r) => r.id));
  return raws.flatMap((r) => {
    if (!isPlatform(r.platform)) return [];
    const platform = r.platform as Platform;
    const caption = captionState(
      { platform, caption: r.caption, description: r.description, title: r.title },
      { filename: r.post.media?.originalFilename ?? null, postTitle: r.post.title, hook: r.post.hook, userEdited: editedHere(edited.get(r.post.id), r), genStatus: writing.has(r.id) ? "pending" : null },
    );
    const handle = r.socialAccount ? fmtHandle(r.socialAccount.username) || r.socialAccount.displayName || null : null;
    return [
      {
        postId: r.post.id,
        targetId: r.id,
        platform,
        accountId: r.socialAccountId,
        handle,
        scheduledAt: r.post.scheduledAt!.toISOString(),
        status: r.platformStatus as TargetStatus,
        title: r.post.title || r.post.hook || null,
        thumbnailUrl: thumbOf(r.post),
        contentType: contentTypeOf(r.post.format, r.platform),
        caption,
      },
    ];
  });
}

export async function scheduledTargets(q: ScheduledQuery, opts: { now?: Date } = {}): Promise<ScheduledPage> {
  const now = opts.now ?? new Date();
  const base = scheduledBaseWhere(q, now);
  const size = Math.min(Math.max(q.pageSize ?? PAGE_SIZE, 1), MAX_PAGE);
  const mine: Prisma.PostTargetWhereInput = { ...base, socialAccountId: { in: q.accountIds } };
  const c = decodeCursor(q.cursor);
  const after: Prisma.PostTargetWhereInput | null = c ? { OR: [{ post: { scheduledAt: { gt: c.at } } }, { post: { scheduledAt: c.at }, id: { gt: c.id } }] } : null;
  const [raws, total, unlinked, held] = await Promise.all([
    q.accountIds.length
      ? db.postTarget.findMany({ where: after ? { AND: [mine, after] } : mine, select: SELECT, orderBy: [{ post: { scheduledAt: "asc" } }, { id: "asc" }], take: size + 1 })
      : Promise.resolve([] as Raw[]),
    q.accountIds.length ? db.postTarget.count({ where: mine }) : Promise.resolve(0),
    db.postTarget.count({ where: { ...base, socialAccountId: null } }),
    db.postTarget.groupBy({ by: ["socialAccountId", "platform"], where: { ...base, AND: [{ socialAccountId: { not: null } }, { socialAccountId: { notIn: q.accountIds } }, ...(q.scope === null ? [] : [{ socialAccountId: { in: q.scope } }])] }, _count: { _all: true } }),
  ]);
  const page = raws.slice(0, size);
  const last = page[page.length - 1];
  const ids = held.flatMap((g) => (g.socialAccountId ? [g.socialAccountId] : []));
  const accounts = ids.length ? await db.socialAccount.findMany({ where: { userId: q.ownerId, id: { in: ids } }, select: { id: true, username: true, displayName: true } }) : [];
  const name = new Map(accounts.map((a) => [a.id, fmtHandle(a.username) || a.displayName || ""]));
  return {
    rows: await rowsOf(q.ownerId, page),
    total,
    nextCursor: raws.length > size && last ? encodeCursor(last.post.scheduledAt!, last.id) : null,
    restricted: held.flatMap((g) => (g.socialAccountId && name.has(g.socialAccountId) ? [{ accountId: g.socialAccountId, handle: name.get(g.socialAccountId)!, count: g._count._all, platform: g.platform }] : [])).sort((a, b) => b.count - a.count),
    unlinked,
  };
}

/** Every page, for bulk work. Stops at `max` rows and says so (never a silent cap). */
export async function allScheduledTargets(q: Omit<ScheduledQuery, "cursor" | "pageSize">, opts: { now?: Date; max?: number } = {}): Promise<ScheduledPage & { truncated: boolean }> {
  const max = opts.max ?? 5000;
  const first = await scheduledTargets({ ...q, pageSize: MAX_PAGE }, opts);
  const rows = [...first.rows];
  let cursor = first.nextCursor;
  while (cursor && rows.length < max) {
    const next = await scheduledTargets({ ...q, pageSize: MAX_PAGE, cursor }, opts);
    rows.push(...next.rows);
    cursor = next.nextCursor;
  }
  return { ...first, rows: rows.slice(0, max), nextCursor: null, truncated: !!cursor || rows.length > max };
}

export const scheduledService: ScheduledService = { scheduledTargets: (q) => scheduledTargets(q) };
