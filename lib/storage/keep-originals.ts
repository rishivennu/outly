import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { NOTICE_KINDS } from "./notice-core";

/**
 * R1536: Settings, Storage, "Keep original videos after posting". Off (the default): a video whose posts are all live
 * goes to Trash a week later and, unless kept, only its original is deleted 30 days on (lib/storage/lifecycle.ts).
 * On: originals stay for as long as the account does, and turning it on takes the ones waiting in Trash back out.
 * The studio owner's choice, stored on their row, for every file of the studio.
 */
export async function keepOriginalsOf(userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { keepOriginals: true } });
  return { keepOriginals: !!u?.keepOriginals };
}

export async function setKeepOriginals(user: { id: string; role?: string | null }, on: boolean, now = new Date()) {
  if (user.role && user.role !== "owner") throw new HttpError(403, "Only the studio owner can change this.", "ROLE");
  await db.user.update({ where: { id: user.id }, data: { keepOriginals: on } });
  if (!on) return { keepOriginals: false, restored: 0 };
  // Files in Trash that a post uses are there only as posted originals; one already being deleted is left to finish.
  const waiting = await db.media.findMany({
    where: { userId: user.id, deletedAt: { not: null }, originalGoneAt: null, status: { notIn: ["uploading", "failed"] }, OR: [{ posts: { some: {} } }, { postItems: { some: {} } }] },
    select: { id: true },
    take: 2000,
  });
  const ids = waiting.map((m) => m.id);
  const busy = ids.length ? new Set((await db.storageCleanup.findMany({ where: { mediaId: { in: ids }, doneAt: null }, select: { mediaId: true } })).map((c) => c.mediaId)) : new Set<string | null>();
  const go = ids.filter((id) => !busy.has(id));
  const r = go.length ? await db.media.updateMany({ where: { id: { in: go }, deletedAt: { not: null }, originalGoneAt: null }, data: { deletedAt: null, trashNoticeAt: null } }) : { count: 0 };
  if (r.count && !(await db.media.count({ where: { userId: user.id, deletedAt: { not: null }, originalGoneAt: null, status: { notIn: ["uploading", "failed"] } } })))
    await db.notice.updateMany({ where: { userId: user.id, kind: NOTICE_KINDS.trash, readAt: null }, data: { readAt: now } });
  return { keepOriginals: true, restored: r.count };
}
