import "server-only";
import { db } from "../db";
import { entitlements } from "../billing/entitlements";
import { mediaBytes, storedBytes } from "./quota";
import { MB, TRASH_NOTICE_DAYS, storageFiguresOf, usageState, usesStorage } from "./quota-core";
import { NOTICE_KINDS, capacityNotice, purgeDate, storageNoticeDue, storageNoticeKey, trashNotice, trashNoticeKey, type Capacity } from "./notice-core";

/**
 * R1477: the daily storage notices (retention cron). In-app only, written straight to Notice: they are about the
 * owner's own files being deleted or uploads being refused, so a notification setting never hides them.
 *
 *   notifyTrashDue     one notice per owner for Trash that sat TRASH_NOTICE_DAYS, then trashNoticeAt on the files it
 *                      covered, in one transaction. The 30-day backstop (lifecycle.ts purgeTrash) only takes told files.
 *   runStorageMonitor  plans measured by stored bytes: a gentle notice at warning, a clear one at critical or full.
 *
 * Duplicates are impossible: every notice has a unique key, and a run that loses the race on a key writes nothing.
 * Both are bounded and resume where they stopped, so a run cut short costs nothing.
 */
const DAY = 864e5;
const CURSOR_KEY = "storage:monitor-cursor";
const COVER_LIMIT = 500;

const isTaken = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

async function capacityOf(userId: string) {
  const e = await entitlements(userId);
  if (!usesStorage(e.quotaPolicy)) return { paid: false as const, e };
  const { stored, reserved, trash } = await storedBytes(userId);
  const s = storageFiguresOf(stored, reserved, Math.max(0, e.storageMb) * MB, trash);
  return { paid: true as const, e, s, state: usageState(null, s) };
}

const capacityLine = (s: { usedBytes: number; capacityBytes: number; percent: number; unlimited: boolean }): Capacity | null =>
  s.unlimited ? null : { usedBytes: s.usedBytes, capacityBytes: s.capacityBytes, percent: s.percent };

/** One notice per owner whose Trash has a file waiting TRASH_NOTICE_DAYS that nobody was told about. */
export async function notifyTrashDue(now = new Date(), opts: { owners?: number } = {}) {
  const due = new Date(now.getTime() - TRASH_NOTICE_DAYS * DAY);
  const owners = await db.media.groupBy({
    by: ["userId"],
    where: {
      deletedAt: { lt: due },
      trashNoticeAt: null,
      originalGoneAt: null,
      status: { notIn: ["uploading", "failed"] },
      user: {
        // A snoozed owner hears nothing until the date they chose; one told in the last few days waits as well.
        OR: [{ storageReminder: { is: null } }, { storageReminder: { is: { OR: [{ snoozeUntil: null }, { snoozeUntil: { lte: now } }] } } }],
        notices: { none: { kind: NOTICE_KINDS.trash, createdAt: { gt: due } } },
      },
    },
    orderBy: { userId: "asc" },
    take: opts.owners ?? 200,
  });
  let sent = 0;
  let files = 0;
  for (const { userId } of owners) {
    try {
      // Everything in Trash not told about yet goes in this one notice, the newer files too, so the next notice is days away.
      const rows = await db.media.findMany({
        where: { userId, deletedAt: { not: null }, trashNoticeAt: null, originalGoneAt: null, status: { notIn: ["uploading", "failed"] } },
        // R1536: files a post still uses are posted videos (nothing else that a post uses sits in Trash).
        select: { id: true, deletedAt: true, size: true, sizeBytes: true, _count: { select: { posts: true, postItems: true } } },
        orderBy: { deletedAt: "asc" },
        take: COVER_LIMIT,
      });
      if (!rows.length) continue;
      const c = await capacityOf(userId);
      const purgeFrom = new Date(Math.min(...rows.map((m) => purgeDate(m.deletedAt!, now, now).getTime())));
      const posted = rows.filter((m) => m._count.posts + m._count.postItems > 0).length;
      const n = trashNotice({ files: rows.length, bytes: rows.reduce((a, m) => a + mediaBytes(m), 0), purgeFrom, capacity: c.paid ? capacityLine(c.s) : null, posted });
      const key = trashNoticeKey(userId, rows[0]!.deletedAt!, now);
      // R1619 W9: look first, so the usual "already told today" case never reaches a unique-key error in the log.
      if (await db.notice.findUnique({ where: { key }, select: { id: true } })) continue;
      const told = await db
        .$transaction(async (tx) => {
          await tx.notice.create({ data: { userId, ...n, key } });
          return tx.media.updateMany({ where: { id: { in: rows.map((m) => m.id) }, userId, deletedAt: { not: null }, trashNoticeAt: null, originalGoneAt: null }, data: { trashNoticeAt: now } });
        })
        .catch((e) => {
          if (isTaken(e)) return null; // another run told them today
          throw e;
        });
      if (!told) continue;
      sent++;
      files += told.count;
    } catch (e) {
      console.error("[storage] trash notice", userId, e);
    }
  }
  return { owners: owners.length, sent, files };
}

/**
 * Storage capacity notices for plans measured by stored bytes. Free plans counted by the monthly upload allowance
 * get only the Trash notice. Walks the owners with files in id order from where the last run stopped.
 */
export async function runStorageMonitor(now = new Date(), opts: { batch?: number; budgetMs?: number } = {}) {
  const started = Date.now();
  const batch = opts.batch ?? 500;
  const after = (await db.setting.findUnique({ where: { key: CURSOR_KEY } }).catch(() => null))?.value ?? "";
  const owners = await db.media.groupBy({
    by: ["userId"],
    where: { status: { notIn: ["uploading", "failed"] }, ...(after ? { userId: { gt: after } } : {}) },
    orderBy: { userId: "asc" },
    take: batch,
  });
  let checked = 0;
  let sent = 0;
  let last = after;
  let stopped = false;
  for (const { userId } of owners) {
    if (opts.budgetMs && Date.now() - started > opts.budgetMs) {
      stopped = true;
      break;
    }
    last = userId;
    checked++;
    try {
      if (await checkOwner(userId, now)) sent++;
    } catch (e) {
      console.error("[storage] monitor", userId, e);
    }
  }
  // At the end of the list the next run starts from the top again.
  const next = !stopped && owners.length < batch ? "" : last;
  await db.setting.upsert({ where: { key: CURSOR_KEY }, update: { value: next }, create: { key: CURSOR_KEY, value: next } }).catch((e) => console.error("[storage] monitor cursor", e));
  return { checked, sent, wrapped: next === "" };
}

/** One owner: true when a notice went out. */
export async function checkOwner(userId: string, now = new Date()) {
  const c = await capacityOf(userId);
  if (!c.paid || c.state === "normal") return false;
  const line = capacityLine(c.s);
  if (!line) return false;
  const r = await db.storageReminder.findUnique({ where: { userId } });
  if (!storageNoticeDue(c.state, r, now)) return false;
  const n = capacityNotice(c.state, line, c.s.trashBytes);
  const key = storageNoticeKey(userId, c.state, now);
  const level = c.state;
  if (await db.notice.findUnique({ where: { key }, select: { id: true } })) return false;
  const ok = await db
    .$transaction(async (tx) => {
      await tx.notice.create({ data: { userId, ...n, key } });
      await tx.storageReminder.upsert({ where: { userId }, update: { lastLevel: level, lastNoticeAt: now }, create: { userId, lastLevel: level, lastNoticeAt: now } });
      return true;
    })
    .catch((e) => {
      if (isTaken(e)) return false;
      throw e;
    });
  return ok;
}
