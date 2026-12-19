import { TRASH_DAYS, TRASH_NOTICE_DAYS, TRASH_NOTICE_GRACE_DAYS, fmtBytes, fmtDay, type UsageState } from "./quota-core";

/**
 * R1477: the pure half of storage notices (lib/storage/monitor.ts sends them). When a notice is due, what it says,
 * and when a file in Trash may be deleted for good. No database, so the browser shares the snooze choices.
 */
const DAY = 864e5;

/** The same level is said again at most this often; a worse level may come sooner. */
export const STORAGE_REPEAT_DAYS = 14;
/** "Remind me" on a storage notice. 3 is "Later". */
export const SNOOZE_DAYS = [7, 14, 21, 3] as const;
export type SnoozeDays = (typeof SNOOZE_DAYS)[number];

export const NOTICE_KINDS = { trash: "storage_trash", warning: "storage_warning", critical: "storage_critical" } as const;
export const STORAGE_HREF = "/settings#storage";

export interface ReminderState {
  snoozeUntil: Date | null;
  lastLevel: string | null;
  lastNoticeAt: Date | null;
}

const RANK: Record<string, number> = { normal: 0, warning: 1, critical: 2, full: 3 };

/**
 * Whether a capacity notice goes out now. Nothing while usage is normal. A level said in the last
 * STORAGE_REPEAT_DAYS is not said again; only a worse one is. A snooze holds everything, except the first move to
 * "full" (uploads refused), which may break it once.
 */
export function storageNoticeDue(level: UsageState, r: ReminderState | null, now: Date) {
  if (level === "normal") return false;
  const recent = !!r?.lastNoticeAt && now.getTime() - r.lastNoticeAt.getTime() < STORAGE_REPEAT_DAYS * DAY;
  const before = recent ? (RANK[r!.lastLevel ?? ""] ?? 0) : 0;
  if (RANK[level]! <= before) return false;
  const snoozed = !!r?.snoozeUntil && r.snoozeUntil > now;
  if (snoozed) return level === "full" && r!.lastLevel !== "full";
  return true;
}

/** Trash notices wait out a snooze too, with no exception. */
export const snoozed = (r: Pick<ReminderState, "snoozeUntil"> | null, now: Date) => !!r?.snoozeUntil && r.snoozeUntil > now;

/**
 * The earliest day the daily job may delete a file in Trash for good: TRASH_DAYS after it went to Trash, and
 * TRASH_NOTICE_GRACE_DAYS after its notice. A file not told about yet is told on its third day, or after a snooze,
 * or today if that has passed.
 */
export function purgeDate(deletedAt: Date, trashNoticeAt: Date | null = null, now = new Date(), snoozeUntil: Date | null = null) {
  const told = trashNoticeAt ?? new Date(Math.max(deletedAt.getTime() + TRASH_NOTICE_DAYS * DAY, now.getTime(), snoozeUntil?.getTime() ?? 0));
  return new Date(Math.max(deletedAt.getTime() + TRASH_DAYS * DAY, told.getTime() + TRASH_NOTICE_GRACE_DAYS * DAY));
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export interface Capacity {
  usedBytes: number;
  capacityBytes: number;
  percent: number;
}

/** `posted`: how many of them are original videos of posts that went live (R1536); the posts stay either way. */
export function trashNotice(o: { files: number; bytes: number; purgeFrom: Date; capacity: Capacity | null; posted?: number }) {
  const it = plural(o.files, "it", "them");
  const posted = o.posted ?? 0;
  const parts = [
    `${plural(o.files, "It still takes", "They still take")} up ${fmtBytes(o.bytes)}. Delete ${it} for good to free that space, or keep ${it}.`,
    ...(posted
      ? [
          posted === o.files
            ? `${plural(posted, "It is the original video of a post", "They are original videos of posts")} that went live over a week ago. Deleting only removes the original; the post, its captions, numbers and thumbnail stay.`
            : `${posted} of them are original videos of posts that went live over a week ago. Deleting those only removes the original; the posts, their captions, numbers and thumbnails stay.`,
        ]
      : []),
    o.capacity ? `You're using ${fmtBytes(o.capacity.usedBytes)} of ${fmtBytes(o.capacity.capacityBytes)}.` : "Your monthly upload allowance stays the same either way.",
    `If you do nothing, ${plural(o.files, "it is", "they are")} deleted for good from ${fmtDay(o.purgeFrom)}.`,
  ];
  return {
    kind: NOTICE_KINDS.trash,
    tone: "info" as const,
    title: `${o.files} ${plural(o.files, "file", "files")} in Trash: keep or delete for good?`,
    body: parts.join(" "),
    href: STORAGE_HREF,
    action: "Review Trash",
  };
}

export function capacityNotice(level: Exclude<UsageState, "normal">, c: Capacity, trashBytes: number) {
  const used = `${fmtBytes(c.usedBytes)} of ${fmtBytes(c.capacityBytes)} used`;
  const trash = trashBytes > 0 ? `Deleting your Trash for good frees ${fmtBytes(trashBytes)}.` : "Nothing is in Trash, so delete files you no longer need, or upgrade for more room.";
  const blocked = "new uploads are refused and the Clipper can't save new clips until you free some space.";
  if (level === "warning")
    return { kind: NOTICE_KINDS.warning, tone: "warn" as const, title: `You've used ${Math.floor(c.percent)}% of your storage`, body: `${used}. ${trash}`, href: STORAGE_HREF, action: "Manage storage" };
  if (level === "critical")
    return { kind: NOTICE_KINDS.critical, tone: "danger" as const, title: "Your storage is almost full", body: `${used} (${Math.floor(c.percent)}%). Once it is full, ${blocked} ${trash}`, href: STORAGE_HREF, action: "Free up space" };
  return { kind: NOTICE_KINDS.critical, tone: "danger" as const, title: "Your storage is full", body: `${used}. Your files are safe, but ${blocked} ${trash}`, href: STORAGE_HREF, action: "Free up space" };
}

/** One notice per owner per level per day: a second run, or two at once, finds the key taken. */
export const dayKey = (d: Date) => d.toISOString().slice(0, 10);
export const trashNoticeKey = (userId: string, oldest: Date, now: Date) => `trash:${userId}:${dayKey(oldest)}:${dayKey(now)}`;
export const storageNoticeKey = (userId: string, level: string, now: Date) => `storage:${userId}:${level}:${dayKey(now)}`;
