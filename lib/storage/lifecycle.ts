import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { storage } from "./index";
import { cleanupDelay } from "../account-cleanup-core";
import { DRAFT_TTL_DAYS } from "../domain";
import { entitlements } from "../billing/entitlements";
import { consumedBytes, cycleFor, mediaBytes, storedBytes } from "./quota";
import { MB, TRASH_DAYS, TRASH_NOTICE_GRACE_DAYS, monthlyAllowanceMb, usesStorage } from "./quota-core";
import { purgeDate } from "./notice-core";
import { ORIGINAL_GONE_KEEP, REPEATING, postedCutoff, postedDue } from "./posted-core";

/**
 * R1209: what happens to an uploaded file after it lands. Active, then (optionally) Trash, then deleted for good.
 * Trash is only a database mark: the file stays, still counts toward storage and can be restored. A permanent
 * delete removes the object from the bucket FIRST and the row only after that succeeded ("already gone" counts as
 * success), so storage is never shown as freed while the file still exists. A failed bucket call leaves the file
 * counted, queues a StorageCleanup row the minute sweeper retries, and answers with a retryable error.
 * Free monthly upload consumption is never given back by any of this: it lives in UploadLedger.
 * R1477: every delete for good leaves an AuditLog row (action media.purge), and the daily job deletes only Trash the
 * owner was told about (lib/storage/monitor.ts notifyTrashDue) at least TRASH_NOTICE_GRACE_DAYS before.
 * R1536: a video whose posts are all live goes to Trash a week later (trashPostedOriginals), and from Trash it loses
 * only its original: the row stays for the posts that point at it, with its thumbnail and no bytes (originalGoneAt).
 */
const DAY = 864e5;

/** When the daily job may delete this file for good (lib/storage/notice-core.ts purgeDate). */
export const purgeAt = (deletedAt: Date, trashNoticeAt: Date | null = null, now = new Date(), snoozeUntil: Date | null = null) => purgeDate(deletedAt, trashNoticeAt, now, snoozeUntil);

export type PurgeNote = "user" | "backstop" | "draft" | "rerender" | "sweeper" | "posted";
type PurgedRow = { id: string; userId: string; originalFilename: string; size: number; sizeBytes?: bigint | null; storageKey: string | null; deletedAt: Date | null; trashNoticeAt?: Date | null };

/** The record of a delete for good. The object key is left out (it holds ids); a failed write never stops the delete. */
async function auditPurge(m: PurgedRow, actor: string, note: PurgeNote, now = new Date()) {
  const before = { userId: m.userId, name: m.originalFilename, bytes: mediaBytes(m), storageKey: !!m.storageKey, deletedAt: (m.deletedAt ?? now).toISOString(), trashNoticeAt: m.trashNoticeAt?.toISOString() ?? null };
  await db.auditLog
    .create({ data: { actor, action: "media.purge", targetType: "media", targetId: m.id, before: JSON.stringify(before), note } })
    .catch((e) => console.error("[storage] purge audit", m.id, e));
}

/**
 * R1477: a file back out of Trash brings its rendered clips back into the Clipper, and their jobs with them. The
 * moment a deleted clip came from goes back to what it was, the same as Undo in the Clipper (reviveClip). Moments
 * first and jobs last, so a restore cut short is finished by trying again. Returns how to put back exactly what it
 * changed, for a restore that loses to a delete for good (restoreMedia).
 */
async function restoreClips(mediaId: string): Promise<() => Promise<void>> {
  const clips = await db.generatedClip.findMany({ where: { mediaId }, select: { id: true, jobId: true, ownerId: true, candidateId: true, status: true, deletedAt: true } });
  const gone = clips.filter((c) => c.deletedAt);
  if (!gone.length) return async () => {};
  const revived: string[] = [];
  for (const c of gone)
    if (c.candidateId) {
      const r = await db.clipCandidate.updateMany({ where: { id: c.candidateId, ownerId: c.ownerId, status: "rejected" }, data: { status: c.status === "approved" ? "approved" : "suggested" } });
      if (r.count) revived.push(c.candidateId);
    }
  await db.generatedClip.updateMany({ where: { id: { in: gone.map((c) => c.id) }, deletedAt: { not: null } }, data: { deletedAt: null } });
  const jobs = await db.clipJob.findMany({ where: { id: { in: [...new Set(gone.map((c) => c.jobId))] }, deletedAt: { not: null } }, select: { id: true, deletedAt: true } });
  await db.clipJob.updateMany({ where: { id: { in: jobs.map((j) => j.id) }, deletedAt: { not: null } }, data: { deletedAt: null } });
  return async () => {
    for (const j of jobs) await db.clipJob.updateMany({ where: { id: j.id, deletedAt: null }, data: { deletedAt: j.deletedAt } });
    for (const c of gone) await db.generatedClip.updateMany({ where: { id: c.id, deletedAt: null }, data: { deletedAt: c.deletedAt } });
    if (revived.length) await db.clipCandidate.updateMany({ where: { id: { in: revived } }, data: { status: "rejected" } });
  };
}

const retry = () =>
  new HttpError(503, "We couldn't delete the file just now, so it still counts toward your storage. We'll keep trying in the background, or try again in a minute.", "delete_retry", { retryable: true });

/**
 * Removes every key from the bucket; a failure leaves a retry row tied to the media for the sweeper.
 * R1477: each key is claimed (an open StorageCleanup row) BEFORE the bucket is called, and `guard` is asked after the
 * claim. restoreMedia refuses while a claim is open and checks again after it restored, so a Keep and a delete for
 * good that meet halfway never leave an active file whose object is gone. Null = the guard said stop, nothing removed.
 * A claim tied to a media row stays open after its object is removed: the caller closes it once the row is deleted,
 * so a restore can never slip in between the bucket and the row (the sweeper finishes one left open by a crash).
 */
async function removeKeys(keys: (string | null | undefined)[], ref: { userId: string; mediaId?: string }, now = new Date(), guard?: () => Promise<boolean>): Promise<string[] | null> {
  const failed: string[] = [];
  const claims: { id: string; key: string; mine: boolean }[] = [];
  for (const key of [...new Set(keys.filter((k): k is string => !!k && !k.startsWith("/") && !k.startsWith("sample/")))]) {
    const open = await db.storageCleanup.findFirst({ where: { key, doneAt: null, purpose: "media" }, select: { id: true } });
    if (open) {
      claims.push({ id: open.id, key, mine: false });
      continue;
    }
    const row = await db.storageCleanup
      .create({ data: { key, purpose: "media", userId: ref.userId, mediaId: ref.mediaId ?? null, attempts: 0, nextAt: new Date(now.getTime() + cleanupDelay(1)) }, select: { id: true } })
      .catch((err) => (console.error("[storage] claim cleanup", err), null));
    if (row) claims.push({ id: row.id, key, mine: true });
    else failed.push(key); // not claimed, so not touched: the file stays whole and counted
  }
  if (guard && !(await guard())) {
    const mine = claims.filter((c) => c.mine).map((c) => c.id);
    if (mine.length) await db.storageCleanup.deleteMany({ where: { id: { in: mine }, doneAt: null, attempts: 0 } });
    return null;
  }
  for (const c of claims) {
    try {
      await storage.remove(c.key);
      if (!ref.mediaId) await db.storageCleanup.updateMany({ where: { id: c.id, doneAt: null }, data: { doneAt: new Date(), lastError: null } });
    } catch (e) {
      failed.push(c.key);
      const lastError = String((e as Error)?.message ?? e).slice(0, 300);
      // A row of our own counts as its first try; one the sweeper already owns keeps its count.
      await db.storageCleanup.updateMany({ where: { id: c.id, doneAt: null }, data: c.mine ? { attempts: 1, lastError } : { lastError } }).catch(() => {});
    }
  }
  return failed;
}

const unused = { posts: { none: {} }, postItems: { none: {} } } as const;

async function usedBy(mediaId: string) {
  const [posts, items] = await Promise.all([
    db.post.findMany({ where: { mediaId }, select: { id: true, title: true, status: true } }),
    db.postMedia.findMany({ where: { mediaId }, select: { post: { select: { id: true, title: true, status: true } } } }),
  ]);
  const all = new Map<string, { id: string; title: string | null; status: string }>();
  for (const p of [...posts, ...items.map((i) => i.post)]) all.set(p.id, p);
  return [...all.values()];
}

/** R1536: the posts using a file, with what the posted rule reads (lib/storage/posted-core.ts). */
const POSTED_POST = { id: true, status: true, targets: { select: { platformStatus: true, practice: true, publishedAt: true } }, recycleRules: { select: { status: true } } } as const;

async function postsOf(mediaId: string) {
  const [posts, items] = await Promise.all([
    db.post.findMany({ where: { mediaId }, select: POSTED_POST }),
    db.postMedia.findMany({ where: { mediaId }, select: { post: { select: POSTED_POST } } }),
  ]);
  return [...new Map([...posts, ...items.map((i) => i.post)].map((p) => [p.id, p])).values()];
}

/** Content Vault saves of an import keep their original, posted or not (the Library leaves them out too). */
const savedOriginal = { kind: "save_original", status: "ok", externalPostId: { not: null } } as const;

/**
 * R1536: this file may lose its original right now: a stored video with a thumbnail, every post using it live on
 * every destination for POSTED_KEEP_DAYS, never kept, its owner not keeping originals, and no Clipper job, Clipper
 * clip or Content Vault save holding it.
 */
export async function postedNow(mediaId: string, now = new Date()) {
  const m = await db.media.findFirst({ where: { id: mediaId, ...inClipper, vaultOriginals: { none: {} }, user: { keepOriginals: false } } });
  if (!m) return false;
  if (await db.contentDownload.count({ where: { mediaId, ...savedOriginal } })) return false;
  return postedDue(m, await postsOf(mediaId), now);
}

/**
 * R1536: the original of a posted video is out of the bucket. The row stays (posts point at it, and deleting it would
 * delete them), in Trash and out of every list, holding no bytes. `thumbToo`: the sweeper finished a full delete of a
 * file a post picked up meanwhile, so the thumbnail went as well and is let go here.
 */
async function markOriginalGone(m: { id: string; thumbnailKey: string | null }, now: Date, thumbToo = false) {
  const r = await db.media.updateMany({ where: { id: m.id, originalGoneAt: null }, data: { originalGoneAt: now, size: 0, sizeBytes: BigInt(0), ...(thumbToo ? { thumbnailKey: null } : {}) } });
  return r.count === 1;
}

const closeClaims = (mediaId: string, now: Date) => db.storageCleanup.updateMany({ where: { mediaId, doneAt: null }, data: { doneAt: now, lastError: null } });

async function paidStorage(userId: string) {
  return usesStorage((await entitlements(userId)).quotaPolicy);
}

async function owned(userId: string, mediaId: string) {
  const m = await db.media.findFirst({ where: { id: mediaId, userId } });
  // R1373: a file filed under a workspace is out of reach of a team member who may not enter that workspace. To
  // them it reads as a file that is not there: Trash and Restore answer 404, a permanent delete frees nothing.
  if (m?.workspaceKey && !(await (await import("../media/reach")).canReachMedia(userId, m))) return null;
  return m;
}

const inUse = (posts: { status: string }[]) =>
  new HttpError(409, `This file is used by ${posts.length === 1 ? (posts[0]!.status === "draft" ? "a draft" : "a post") : `${posts.length} posts or drafts`}. Delete the draft (and choose to delete its media) instead, so nothing is left pointing at a missing file.`, "in_use", { posts });

/** Moves a file to Trash. Storage is not freed until it is deleted for good. Repeating it changes nothing. */
export async function trashMedia(userId: string, mediaId: string, now = new Date()) {
  const m = await owned(userId, mediaId);
  if (!m) throw new HttpError(404, "We couldn't find that file.", "NOT_FOUND");
  if (m.status === "uploading") throw new HttpError(409, "That file is still uploading. Cancel the upload instead.", "uploading");
  const posts = await usedBy(m.id);
  if (posts.length) throw inUse(posts);
  if (!m.deletedAt) await db.media.updateMany({ where: { id: m.id, deletedAt: null }, data: { deletedAt: now, trashNoticeAt: null } });
  const at = await db.media.findUnique({ where: { id: m.id }, select: { deletedAt: true, trashNoticeAt: true } });
  return { ok: true as const, status: "trash" as const, purgeAt: purgeAt(at?.deletedAt ?? now, at?.trashNoticeAt ?? null, now).toISOString(), freedBytes: 0 };
}

export async function restoreMedia(userId: string, mediaId: string) {
  const m = await owned(userId, mediaId);
  if (!m) throw new HttpError(404, "We couldn't find that file.", "NOT_FOUND");
  const gone = () => new HttpError(409, ORIGINAL_GONE_KEEP, "original_gone");
  if (m.originalGoneAt) throw gone();
  if (!m.deletedAt) return { ok: true as const, status: "active" as const };
  const deleting = () => new HttpError(409, "That file is already being deleted, so it can't be restored.", "deleting");
  if (await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })) throw deleting();
  // R1536: a file a post uses comes back by the owner's choice, so the posted-originals job leaves it alone from now on.
  const keep = (await usedBy(m.id)).length ? { keptAt: new Date() } : {};
  // Clips first: a restore cut short leaves the file in Trash, so trying again finishes both.
  const undoClips = await restoreClips(m.id);
  const r = await db.media.updateMany({ where: { id: m.id, deletedAt: { not: null }, originalGoneAt: null }, data: { deletedAt: null, trashNoticeAt: null, ...keep } });
  // A delete for good that claimed the file in the meantime wins (removeKeys keeps its claim open until the row is
  // gone): the file and its clips go back to Trash.
  if (await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })) {
    if (r.count) await db.media.updateMany({ where: { id: m.id, deletedAt: null }, data: { deletedAt: m.deletedAt, trashNoticeAt: m.trashNoticeAt, keptAt: m.keptAt } });
    await undoClips();
    throw deleting();
  }
  if (!r.count) {
    const now = await db.media.findUnique({ where: { id: m.id }, select: { originalGoneAt: true } });
    if (!now || now.originalGoneAt) await undoClips();
    if (!now) throw new HttpError(404, "We couldn't find that file.", "NOT_FOUND");
    if (now.originalGoneAt) throw gone();
  }
  return { ok: true as const, status: "active" as const };
}

/**
 * Deletes a file for good: bucket first, row after. A second request for the same file finds nothing and is still
 * a success that frees nothing, so a double click never counts twice. `refunded` = paid storage went back up.
 */
const keptNow = () => new HttpError(409, "That file was kept, so it wasn't deleted.", "kept");
const stillInTrash = (id: string) => async () => (await db.media.count({ where: { id, deletedAt: { not: null } } })) === 1;

/**
 * `actor` = who asked (a team member's own id; the owner by default). `trashOnly`: the Trash card's delete, which
 * only takes a file that is still in Trash, so a file kept a moment ago in another tab stays.
 */
export async function purgeMedia(userId: string, mediaId: string, now = new Date(), opts: { note?: PurgeNote; actor?: string; trashOnly?: boolean } = {}) {
  const m = await owned(userId, mediaId);
  if (!m || m.originalGoneAt) return { ok: true as const, alreadyGone: true, freedBytes: 0, refunded: false };
  if (m.status === "uploading") throw new HttpError(409, "That file is still uploading. Cancel the upload instead.", "uploading");
  if (opts.trashOnly && !m.deletedAt) throw keptNow();
  const posts = await usedBy(m.id);
  // R1536: a posted video in Trash loses its original only; its posts, the row they point at and the thumbnail stay.
  const posted = posts.length > 0 && !!m.deletedAt && (await postedNow(m.id, now));
  if (posts.length && !posted) throw inUse(posts);
  if (!m.deletedAt) await db.media.updateMany({ where: { id: m.id, deletedAt: null }, data: { deletedAt: now } });
  const guard = posted ? async () => (await stillInTrash(m.id)()) && (await postedNow(m.id, now)) : stillInTrash(m.id);
  const failed = await removeKeys(posted ? [m.storageKey] : [m.storageKey, m.thumbnailKey], { userId, mediaId: m.id }, now, guard);
  if (failed === null) throw keptNow();
  if (failed.length) throw retry();
  if (posted) {
    const marked = await markOriginalGone(m, now);
    await closeClaims(m.id, now);
    if (marked) await auditPurge(m, opts.actor ?? userId, "posted", now);
    const freed = marked ? mediaBytes(m) : 0;
    return { ok: true as const, alreadyGone: !marked, freedBytes: freed, refunded: freed > 0 && (await paidStorage(userId)) };
  }
  const gone = await db.media.deleteMany({ where: { id: m.id, userId, deletedAt: { not: null }, ...unused } });
  // A restore caught between the bucket and this delete puts the row back in Trash: the claims stay open and the
  // sweeper deletes the row (finishMediaPurge), so it is never left active with its object gone.
  if (!gone.count && (await db.media.count({ where: { id: m.id } }))) throw retry();
  await db.storageCleanup.updateMany({ where: { mediaId: m.id, doneAt: null }, data: { doneAt: now, lastError: null } });
  if (gone.count) await auditPurge(m, opts.actor ?? userId, opts.note ?? "user", now);
  const freedBytes = gone.count ? mediaBytes(m) : 0;
  return { ok: true as const, alreadyGone: gone.count === 0, freedBytes, refunded: freedBytes > 0 && (await paidStorage(userId)) };
}

/**
 * After the sweeper removed the last pending object of a purge, the row goes too (only if nothing uses it).
 * R1536: a row posts still point at stays, marked as having lost its original (a posted video, or a file a post
 * picked up while its delete waited for the bucket), so nothing offers a file that is not there.
 */
export async function finishMediaPurge(mediaId: string, now = new Date()) {
  if (await db.storageCleanup.count({ where: { mediaId, doneAt: null } })) return false;
  const m = await db.media.findUnique({ where: { id: mediaId } });
  if (!m) return false;
  const r = await db.media.deleteMany({ where: { id: mediaId, deletedAt: { not: null }, ...unused } });
  if (r.count === 1) {
    await auditPurge(m, "system", "sweeper");
    return true;
  }
  if (!m.deletedAt || m.originalGoneAt || !(await usedBy(m.id)).length) return false;
  const removed = (key: string | null) => (key ? db.storageCleanup.count({ where: { mediaId, key, purpose: "media", doneAt: { not: null } } }) : Promise.resolve(0));
  if (!(await removed(m.storageKey))) return false;
  const marked = await markOriginalGone(m, now, (await removed(m.thumbnailKey)) > 0);
  if (marked) await auditPurge(m, "system", "posted", now);
  return marked;
}

/**
 * Start Over "Delete" (and Storage Manager "Delete draft, and its media"). Only a post that hasn't gone out:
 * published content keeps its original video here (R1536: it may leave through Trash later, trashPostedOriginals). The files go first
 * (owned by this account and not used by any other post), then the post (lib/posts/delete.ts stops anything booked),
 * then the media rows. A file the bucket refuses is queued for the cleanup sweeper and its row stays, so its bytes are
 * still counted (`pendingBytes`) until the file is really gone; the sweeper then drops the row (finishMediaPurge).
 * The draft goes either way: keeping it would leave it pointing at a video the sweeper is about to delete.
 */
export async function deleteDraftWithMedia(user: { id: string; role?: string | null }, postId: string, now = new Date()) {
  const { deletePost } = await import("../posts/delete");
  const post = await db.post.findFirst({ where: { id: postId, userId: user.id }, include: { targets: true, items: true } });
  if (!post) return { ok: true as const, local: "already_gone" as const, freedBytes: 0, refunded: false, media: { deleted: 0, kept: 0 } };
  const { assertPostScope } = await import("../profiles");
  await assertPostScope(user.id, post.targets);
  if (post.targets.some((t) => ["processing", "published"].includes(t.platformStatus)) || ["publishing", "published", "partial"].includes(post.status))
    throw new HttpError(409, "This post has already gone out, so its video is kept. Delete the post first, then remove the video in Settings, Storage.", "published");
  // R1425: a text post has no file (mediaId null), so only the cover and the post itself go.
  const ids = [...new Set([post.mediaId, ...post.items.map((i) => i.mediaId)])].filter((id): id is string => !!id);
  const media = await db.media.findMany({ where: { id: { in: ids }, userId: user.id } });
  const elsewhere = new Set(
    [
      ...(await db.post.findMany({ where: { mediaId: { in: ids }, id: { not: post.id } }, select: { mediaId: true } })).map((p) => p.mediaId),
      ...(await db.postMedia.findMany({ where: { mediaId: { in: ids }, postId: { not: post.id } }, select: { mediaId: true } })).map((p) => p.mediaId),
    ],
  );
  // R1373: a file in a workspace this person may not enter is kept (counted in `kept`), like one another post uses.
  const reach = new Set((await (await import("../media/reach")).reachableMedia(user.id, media)).map((m) => m.id));
  const doomed = media.filter((m) => reach.has(m.id) && !elsewhere.has(m.id) && m.status !== "uploading");
  const waiting = new Set<string>();
  const kept = new Set<string>();
  for (const m of doomed) {
    await db.media.updateMany({ where: { id: m.id, deletedAt: null }, data: { deletedAt: now } });
    const failed = await removeKeys([m.storageKey, m.thumbnailKey], { userId: user.id, mediaId: m.id }, now, stillInTrash(m.id));
    if (failed === null) kept.add(m.id); // restored meanwhile: it stays, counted in `kept`
    else if (failed.length) waiting.add(m.id);
  }
  await removeKeys([post.coverKey], { userId: user.id }, now); // a refused cover is queued; it holds no counted bytes
  const result = await deletePost(user, post.id, { platforms: false, appOnlyAck: false });
  const done = doomed.filter((m) => !waiting.has(m.id) && !kept.has(m.id)).map((m) => m.id);
  const gone = done.length ? await db.media.deleteMany({ where: { id: { in: done }, userId: user.id, deletedAt: { not: null }, ...unused } }) : { count: 0 };
  const left = new Set((await db.media.findMany({ where: { id: { in: done } }, select: { id: true } })).map((m) => m.id));
  const deleted = doomed.filter((m) => done.includes(m.id) && !left.has(m.id));
  // Claims of a row still here stay open for the sweeper (see purgeMedia).
  if (deleted.length) await db.storageCleanup.updateMany({ where: { mediaId: { in: deleted.map((m) => m.id) }, doneAt: null }, data: { doneAt: now, lastError: null } });
  for (const m of deleted) await auditPurge(m, user.id, "draft", now);
  const freedBytes = deleted.reduce((a, m) => a + mediaBytes(m), 0);
  const pendingBytes = doomed.filter((m) => waiting.has(m.id)).reduce((a, m) => a + mediaBytes(m), 0);
  return {
    ...result,
    freedBytes,
    pendingBytes,
    refunded: freedBytes > 0 && (await paidStorage(user.id)),
    media: { deleted: gone.count, pending: waiting.size, kept: media.length - gone.count - waiting.size },
  };
}

/**
 * Daily (retention cron): finished uploads no post or draft uses, older than DRAFT_TTL_DAYS, move to Trash.
 * Saved drafts are never deleted by this job any more; their media stays as long as the draft does.
 * R1508: the Clipper uses files too. A video a Clipper job in history is cut from, and a rendered clip still in the
 * Clipper, stay until their owner deletes the job or the clip (then this job, or Trash, takes them as before).
 * So do Content Vault originals the owner saved (R1495): the first through ExternalPost.savedMediaId, every slide of
 * a carousel through its save_original download row (the same rule the Library uses to leave them out).
 */
export const inClipper = { clipJobs: { none: { deletedAt: null } }, clipRenders: { none: { deletedAt: null, status: { not: "discarded" } } } } as const;
const ORPHAN_BATCH = 2000;
export async function trashOrphanMedia(now = new Date()) {
  const where = {
    deletedAt: null,
    status: { notIn: ["uploading", "failed"] },
    createdAt: { lt: new Date(now.getTime() - DRAFT_TTL_DAYS * DAY) },
    ...unused,
    ...inClipper,
    vaultOriginals: { none: {} },
    NOT: { storageKey: { startsWith: "sample/" } },
  };
  const ids = (await db.media.findMany({ where, select: { id: true }, orderBy: { createdAt: "asc" }, take: ORPHAN_BATCH })).map((m) => m.id);
  if (!ids.length) return 0;
  const saved = await db.contentDownload.findMany({ where: { mediaId: { in: ids }, kind: "save_original", status: "ok", externalPostId: { not: null } }, select: { mediaId: true } });
  const keep = new Set(saved.map((d) => d.mediaId));
  const go = ids.filter((id) => !keep.has(id));
  if (!go.length) return 0;
  // The same conditions again, so a file a post or a job picked up since the read stays.
  const r = await db.media.updateMany({ where: { ...where, id: { in: go } }, data: { deletedAt: now, trashNoticeAt: null } });
  return r.count;
}

/**
 * R1536, daily (retention cron): a video every post of which went live on every destination at least POSTED_KEEP_DAYS
 * ago moves to Trash. From there it is told about and kept or deleted like any file in Trash, except that only its
 * original goes (purgeTrash). Left alone: photos, videos without a thumbnail, files kept from Trash once, owners who
 * keep originals (Settings, Storage), rehearsals, repeats still running, and anything the Clipper or the Content Vault
 * holds. The rule is pure (lib/storage/posted-core.ts); the query narrows to it and each file is checked again.
 */
const POSTED_BATCH = 500;
export async function trashPostedOriginals(now = new Date()) {
  const cutoff = postedCutoff(now);
  const settled = {
    status: "published",
    targets: { some: {}, every: { platformStatus: "published", practice: false, publishedAt: { lte: cutoff } } },
    recycleRules: { none: { status: { in: REPEATING } } },
  };
  const where = {
    deletedAt: null,
    originalGoneAt: null,
    keptAt: null,
    status: { notIn: ["uploading", "failed"] },
    mimeType: { startsWith: "video/" },
    thumbnailKey: { not: null },
    NOT: { storageKey: { startsWith: "sample/" } },
    user: { keepOriginals: false },
    ...inClipper,
    vaultOriginals: { none: {} },
    OR: [{ posts: { some: {} } }, { postItems: { some: {} } }],
    posts: { every: settled },
    postItems: { every: { post: settled } },
  };
  const rows = await db.media.findMany({ where, orderBy: { createdAt: "asc" }, take: POSTED_BATCH });
  if (!rows.length) return 0;
  const saved = new Set((await db.contentDownload.findMany({ where: { mediaId: { in: rows.map((m) => m.id) }, ...savedOriginal }, select: { mediaId: true } })).map((d) => d.mediaId));
  const go: string[] = [];
  for (const m of rows) if (!saved.has(m.id) && postedDue(m, await postsOf(m.id), now)) go.push(m.id);
  if (!go.length) return 0;
  // The same conditions again, so a file a new draft or a retry picked up since the read stays.
  const r = await db.media.updateMany({ where: { ...where, id: { in: go } }, data: { deletedAt: now, trashNoticeAt: null } });
  return r.count;
}

/**
 * R1536: a copy of a post (Duplicate, a repeat) whose file sits in Trash takes the file back out, so the draft never
 * points at a file on its way out. A file already being deleted, or gone, is left as it is (the copy refuses a gone one).
 */
export async function takeBackFromTrash(ids: (string | null | undefined)[]) {
  const want = [...new Set(ids.filter((id): id is string => !!id))];
  if (!want.length) return 0;
  const busy = new Set((await db.storageCleanup.findMany({ where: { mediaId: { in: want }, doneAt: null }, select: { mediaId: true } })).map((c) => c.mediaId));
  const go = want.filter((id) => !busy.has(id));
  if (!go.length) return 0;
  const r = await db.media.updateMany({ where: { id: { in: go }, deletedAt: { not: null }, originalGoneAt: null, status: { notIn: ["uploading", "failed"] } }, data: { deletedAt: null, trashNoticeAt: null } });
  return r.count;
}

/**
 * Daily backstop: Trash older than TRASH_DAYS whose owner was told at least TRASH_NOTICE_GRACE_DAYS ago is deleted
 * for good (bucket first, audited). A file never told about waits for its notice. One a post picked up again goes
 * back to active. Bounded, and every step is conditional, so a run cut short simply continues the next day.
 * A failed upload put in Trash holds no counted bytes and is never listed, so it gets no notice: it goes at 30 days.
 */
export async function purgeTrash(now = new Date(), batch = 100) {
  const told = new Date(now.getTime() - TRASH_NOTICE_GRACE_DAYS * DAY);
  // Files the sweeper is already retrying are left to it, so they never fill the batch.
  const busy = (await db.storageCleanup.findMany({ where: { doneAt: null, purpose: "media", mediaId: { not: null } }, select: { mediaId: true }, take: 1000 })).map((r) => r.mediaId!);
  const due = await db.media.findMany({
    // Told a week ago, or a failed upload: a broken upload has no usable file, holds no counted bytes and is never
    // listed, so no notice ever goes out for it. Only status "failed"; every other file waits for its notice.
    where: { deletedAt: { lt: new Date(now.getTime() - TRASH_DAYS * DAY) }, originalGoneAt: null, OR: [{ trashNoticeAt: { lte: told } }, { status: "failed" }], ...(busy.length ? { id: { notIn: busy } } : {}) },
    orderBy: { deletedAt: "asc" },
    take: batch,
  });
  let purged = 0;
  let restored = 0;
  let queued = 0;
  let originals = 0;
  for (const m of due) {
    // R1536: a posted video loses its original only. A file a post uses for anything else goes back to active.
    const used = (await usedBy(m.id)).length > 0;
    const posted = used && (await postedNow(m.id, now));
    if (used && !posted) {
      await restoreClips(m.id);
      await db.media.updateMany({ where: { id: m.id, deletedAt: { not: null }, originalGoneAt: null }, data: { deletedAt: null, trashNoticeAt: null } });
      restored++;
      continue;
    }
    if (await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })) continue; // the sweeper is on it
    // Restored, or put off by a snooze, since the list was read (asked after the claim): not this file.
    const stillDue = async () => (await db.media.count({ where: { id: m.id, deletedAt: { not: null }, OR: [{ trashNoticeAt: { lte: told } }, { status: "failed" }] } })) === 1;
    const guard = posted ? async () => (await stillDue()) && (await postedNow(m.id, now)) : stillDue;
    const failed = await removeKeys(posted ? [m.storageKey] : [m.storageKey, m.thumbnailKey], { userId: m.userId, mediaId: m.id }, now, guard);
    if (failed === null) continue;
    if (failed.length) {
      queued++;
      continue;
    }
    if (posted) {
      const marked = await markOriginalGone(m, now);
      await closeClaims(m.id, now);
      if (marked) await auditPurge(m, "system", "posted", now);
      originals += Number(marked);
      continue;
    }
    const r = await db.media.deleteMany({ where: { id: m.id, deletedAt: { not: null }, ...unused } });
    if (!r.count && (await db.media.count({ where: { id: m.id } }))) {
      queued++; // restored or picked up meanwhile: its open claims leave it to the sweeper (see purgeMedia)
      continue;
    }
    await db.storageCleanup.updateMany({ where: { mediaId: m.id, doneAt: null }, data: { doneAt: now, lastError: null } });
    if (r.count) await auditPurge(m, "system", "backstop", now);
    purged += r.count;
  }
  const cleared = await clearGoneRows(now, batch);
  return { purged, restored, queued, originals, cleared };
}

/**
 * R1536: a row whose original went after it was posted stays while a post points at it. Once its last post is
 * deleted nothing ever reads it again, so its thumbnail and the row go too. It holds no counted bytes (size 0) and
 * was audited when the original went, so this is silent. Bounded and conditional, like the rest of purgeTrash.
 */
async function clearGoneRows(now: Date, batch: number) {
  const where = { originalGoneAt: { not: null }, ...unused, ...inClipper, vaultOriginals: { none: {} } };
  const rows = await db.media.findMany({ where, select: { id: true, userId: true, thumbnailKey: true }, orderBy: { originalGoneAt: "asc" }, take: batch });
  let cleared = 0;
  for (const m of rows) {
    if (await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })) continue; // the sweeper is on it
    const still = async () => (await db.media.count({ where: { ...where, id: m.id } })) === 1;
    const failed = await removeKeys([m.thumbnailKey], { userId: m.userId, mediaId: m.id }, now, still);
    if (failed === null || failed.length) continue;
    const r = await db.media.deleteMany({ where: { ...where, id: m.id } });
    // Picked up between the bucket and the delete (nothing should take a gone file): it keeps no thumbnail either.
    if (!r.count) await db.media.updateMany({ where: { id: m.id }, data: { thumbnailKey: null } });
    await closeClaims(m.id, now);
    cleared += r.count;
  }
  return cleared;
}

/**
 * Daily: the cycle that just ended is written to UsageCycle once per account (unique userId + cycleKey, so a
 * second run that day, or a retry, adds nothing). Nothing is deleted and nothing is reset here: a new cycle starts
 * by itself because the counter only sums uploads inside the current window.
 */
export async function closeUsageCycles(now = new Date(), opts: { limit?: number; userIds?: string[] } = {}) {
  const since = new Date(now.getTime() - 70 * DAY);
  const limit = opts.limit ?? 2000;
  const users = opts.userIds ? new Set(opts.userIds) : new Set([
    ...(await db.uploadLedger.groupBy({ by: ["userId"], where: { at: { gte: since } }, orderBy: { userId: "asc" }, take: limit })).map((r) => r.userId),
    ...(await db.media.groupBy({ by: ["userId"], where: { status: { notIn: ["uploading", "failed"] } }, orderBy: { userId: "asc" }, take: limit })).map((r) => r.userId),
  ]);
  let written = 0;
  for (const userId of users) {
    try {
      const e = await entitlements(userId);
      const current = await cycleFor(userId, e, now);
      const prev = await cycleFor(userId, e, new Date(current.start.getTime() - 1));
      const user = await db.user.findUnique({ where: { id: userId }, select: { createdAt: true } });
      if (!user || prev.end <= user.createdAt || prev.end > now) continue;
      if (await db.usageCycle.findUnique({ where: { userId_cycleKey: { userId, cycleKey: prev.key } }, select: { id: true } })) continue;
      const [{ used, extra }, kept] = await Promise.all([consumedBytes(userId, prev), storedBytes(userId)]);
      const allowance = monthlyAllowanceMb(e.uploadMonthlyMb);
      await db.usageCycle.create({
        data: {
          userId, cycleKey: prev.key, startsAt: prev.start, endsAt: prev.end, planSlug: e.planSlug, policy: e.quotaPolicy,
          uploadedBytes: BigInt(used), storedBytes: BigInt(kept.stored), allowanceBytes: BigInt(allowance > 0 ? allowance * MB + extra : 0), capacityBytes: BigInt(Math.max(0, e.storageMb) * MB), closedAt: now,
        },
      });
      written++;
    } catch (err) {
      if ((err as { code?: string } | null)?.code !== "P2002") console.error("[usage-cycle]", userId, err);
    }
  }
  return written;
}
