import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { reachableMedia } from "../media/reach";
import { purgeMedia, restoreMedia } from "./lifecycle";
import { NOTICE_KINDS, type SnoozeDays } from "./notice-core";

/**
 * R1477: the Trash card in Settings, Storage. Keep (restore) or delete for good, all at once or a few by id, and
 * "Remind me" for storage notices. Only the caller's own files, and only those this person may reach (R1373).
 */
const DAY = 864e5;
/** Files one request handles; the card asks again for the rest. */
export const TRASH_BATCH = 100;
/** Rows read before the reach filter, so files a limited member can't reach never fill the batch. */
const TRASH_SCAN = 2000;

export type TrashAction = "keep" | "purge";
export interface TrashFailure {
  id: string;
  name: string;
  error: string;
  retryable: boolean;
}

export interface TrashOpts {
  /** Only files already in Trash at this time: the moment the card listed them, so nothing trashed later is touched. */
  before?: Date;
  /** Who chose it (a team member's own id), for the audit row. */
  actor?: string;
  now?: Date;
}

export async function decideTrash(userId: string, action: TrashAction, ids: string[] | "all", opts: TrashOpts = {}) {
  const now = opts.now ?? new Date();
  // R1536: a posted video whose original already went stays in Trash as a row only, and is nothing to decide.
  const inTrash = { userId, deletedAt: { not: null, ...(opts.before ? { lte: opts.before } : {}) }, originalGoneAt: null, status: { notIn: ["uploading", "failed"] } };
  const rows = await db.media.findMany({
    where: { ...inTrash, ...(ids === "all" ? {} : { id: { in: ids } }) },
    select: { id: true, originalFilename: true, workspaceKey: true, uploadedById: true },
    orderBy: { deletedAt: "asc" },
    take: ids === "all" ? TRASH_SCAN : TRASH_BATCH,
  });
  const files = (await reachableMedia(userId, rows)).slice(0, TRASH_BATCH);
  let done = 0;
  let freedBytes = 0;
  let refunded = false;
  const failed: TrashFailure[] = [];
  for (const f of files) {
    try {
      if (action === "keep") await restoreMedia(userId, f.id);
      else {
        const r = await purgeMedia(userId, f.id, now, { note: "user", actor: opts.actor, trashOnly: true });
        freedBytes += r.freedBytes;
        refunded ||= r.refunded;
      }
      done++;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      // A 503 leaves the file in Trash, still counted, and the sweeper keeps trying it.
      failed.push({ id: f.id, name: f.originalFilename, error: e.message, retryable: e.status === 503 });
    }
  }
  // Ids that are not in this Trash (already deleted, restored, or not yours) change nothing, so a retry is safe.
  const skipped = ids === "all" ? 0 : ids.length - files.length;
  const rest = await db.media.findMany({
    where: { userId, deletedAt: { not: null }, originalGoneAt: null, status: { notIn: ["uploading", "failed"] } },
    select: { workspaceKey: true, uploadedById: true },
    take: TRASH_SCAN,
  });
  // Only what this person can act on: a limited member is never told to "choose it again" for files they can't reach.
  const left = (await reachableMedia(userId, rest)).length;
  if (!rest.length) await db.notice.updateMany({ where: { userId, kind: NOTICE_KINDS.trash, readAt: null }, data: { readAt: now } });
  return { ok: true as const, action, done, failed, skipped, left, freedBytes, refunded };
}

/**
 * "Remind me in N days": no storage notice before then (only the first "storage full" may come sooner). Files in
 * Trash are told about again after it, so nothing is deleted for good sooner than a week after that reminder.
 */
export async function snoozeStorage(userId: string, days: SnoozeDays, now = new Date()) {
  const snoozeUntil = new Date(now.getTime() + days * DAY);
  await db.$transaction([
    db.storageReminder.upsert({ where: { userId }, update: { snoozeUntil }, create: { userId, snoozeUntil } }),
    db.media.updateMany({ where: { userId, deletedAt: { not: null }, originalGoneAt: null, trashNoticeAt: { not: null } }, data: { trashNoticeAt: null } }),
    db.notice.updateMany({ where: { userId, kind: { in: Object.values(NOTICE_KINDS) }, readAt: null }, data: { readAt: now } }),
  ]);
  return { ok: true as const, snoozeUntil: snoozeUntil.toISOString() };
}

export async function storageReminderOf(userId: string, now = new Date()) {
  const r = await db.storageReminder.findUnique({ where: { userId }, select: { snoozeUntil: true } });
  return { snoozeUntil: r?.snoozeUntil && r.snoozeUntil > now ? r.snoozeUntil.toISOString() : null };
}
