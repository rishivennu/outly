import "server-only";
import type { Media, SocialAccount } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { isPlatform, type Platform } from "../domain";
import { formatIssues, isPostFormat, type PostFormat } from "../formats";
import { accountForTarget, connectedAccounts, destinationName, ownedPost } from "../services";
import { requestScope } from "../profiles";
import { publisherForAccount } from "../social/registry";
import { assertPlatformsOpen } from "../social/switch";
import { assertDocumentsOpen } from "../release3";
import { CONFLICT_WINDOW_MS, SAME_TEXT_WINDOW_MS, conflictMessage, sameTextClashes, sameTextMessage, scheduleConflicts, type ScheduleConflict } from "./conflicts";
import { PUBLISH_CAPS, capIssue, copyLimitIssues, mediaLimitIssues, overMovingCap, type LimitIssue, type TargetCopy } from "./limits";
import { assertPostRoom } from "../schedule/calendar-server";
import { safeZone } from "../agent/dates-core";

export type GuardCode = "schedule_conflict" | "platform_limit" | "too_soon" | "already_sent" | "no_targets" | "not_connected" | "same_text";
export interface GuardIssue {
  code: GuardCode;
  message: string;
  platform?: Platform;
}
export interface GuardResult {
  issues: GuardIssue[];
  conflicts: ScheduleConflict[];
  /** R1425: worth a look, never a block (same_text). */
  warnings: GuardIssue[];
}

type MediaFacts = Pick<Media, "mimeType" | "size" | "duration" | "width" | "height" | "pages">;
export interface BookingTarget extends TargetCopy {
  account: SocialAccount | null;
}

/** Booked or already out on these accounts between `lo` and `hi` (not counting `postId`). */
const busyNear = (accountIds: string[], postId: string | null, lo: Date, hi: Date) => ({
  socialAccountId: { in: accountIds },
  ...(postId ? { postId: { not: postId } } : {}),
  OR: [{ platformStatus: "published", publishedAt: { gte: lo, lte: hi } }, { platformStatus: { not: "published" }, post: { status: "scheduled", scheduledAt: { gte: lo, lte: hi } } }],
});

/**
 * One booking of `mediaId` at `at`, checked against what is already booked: same media on the same account
 * within 10 minutes, the platform's own media and text rules, and publishing caps. `alsoBooked` = times on each
 * account that are not in the database yet (the rest of a batch being booked in the same request).
 * R1425: a text post has no media (null): no double-booking check, a same-words warning instead.
 */
export async function bookingIssues(input: {
  userId: string;
  postId: string | null;
  mediaId: string | null;
  media: MediaFacts | null;
  format: PostFormat;
  slides?: MediaFacts[];
  at: Date;
  targets: BookingTarget[];
  alsoBooked?: { accountId: string; at: Date }[];
}): Promise<GuardResult> {
  const { userId, postId, at } = input;
  const want = input.targets.filter((t) => t.account).map((t) => ({ accountId: t.account!.id, platform: t.platform }));
  const from = new Date(at.getTime() - CONFLICT_WINDOW_MS);
  const to = new Date(at.getTime() + CONFLICT_WINDOW_MS);
  const near = want.length && input.mediaId
    ? await db.postTarget.findMany({
        where: { socialAccountId: { in: want.map((w) => w.accountId) }, post: { userId, status: "scheduled", mediaId: input.mediaId, scheduledAt: { gte: from, lte: to }, ...(postId ? { id: { not: postId } } : {}) } },
        select: { platform: true, socialAccountId: true, post: { select: { id: true, title: true, hook: true, mediaId: true, scheduledAt: true } } },
        take: 50,
      })
    : [];
  const conflicts = scheduleConflicts({
    postId,
    mediaId: input.mediaId,
    at,
    want,
    booked: near.map((b) => ({ postId: b.post.id, title: b.post.title || b.post.hook, mediaId: b.post.mediaId, accountId: b.socialAccountId!, platform: b.platform, scheduledAt: b.post.scheduledAt! })),
  });

  const limits: LimitIssue[] = [];
  for (const t of input.targets) {
    limits.push(...copyLimitIssues(t, input.format));
    if (!t.account) continue;
    let publisher: ReturnType<typeof publisherForAccount> | null = null;
    try {
      publisher = publisherForAccount(t.platform, t.account);
    } catch {
      publisher = null; // a real account without app keys: launch reports that itself
    }
    if (publisher) {
      const slides = input.slides?.length ? input.slides : input.media ? [input.media] : [];
      const checks = input.format === "video" ? (input.media ? publisher.validateMedia(input.media) : []) : formatIssues(t.platform, input.format, slides);
      limits.push(...mediaLimitIssues(t.platform, checks));
    }
    const cap = PUBLISH_CAPS[t.platform];
    if (cap) {
      const lo = new Date(at.getTime() - cap.windowMs);
      const hi = new Date(at.getTime() + cap.windowMs);
      const rows = await db.postTarget.findMany({
        where: busyNear([t.account.id], postId, lo, hi),
        select: { platformStatus: true, publishedAt: true, post: { select: { scheduledAt: true } } },
      });
      const times = rows.map((r) => (r.platformStatus === "published" ? r.publishedAt! : r.post.scheduledAt!));
      for (const b of input.alsoBooked ?? []) if (b.accountId === t.account.id) times.push(b.at);
      if (overMovingCap(times, at, cap.max, cap.windowMs)) limits.push(capIssue(t.platform)!);
    }
  }
  const issues: GuardIssue[] = [];
  if (conflicts.length) issues.push({ code: "schedule_conflict", message: conflictMessage(conflicts.length) });
  for (const l of limits) issues.push({ code: l.code, message: l.message, platform: l.platform });
  return { issues, conflicts, warnings: input.format === "text" ? await sameTextWarnings(input.userId, postId, at, input.targets) : [] };
}

async function sameTextWarnings(userId: string, postId: string | null, at: Date, targets: BookingTarget[]): Promise<GuardIssue[]> {
  const want = targets.filter((t) => t.account && (t.caption ?? "").trim()).map((t) => ({ accountId: t.account!.id, platform: t.platform, text: t.caption }));
  if (!want.length) return [];
  const lo = new Date(at.getTime() - SAME_TEXT_WINDOW_MS);
  const hi = new Date(at.getTime() + SAME_TEXT_WINDOW_MS);
  const rows = await db.postTarget.findMany({
    where: { ...busyNear(want.map((w) => w.accountId), postId, lo, hi), post: { userId }, caption: { in: [...new Set(want.map((w) => w.text!))] } },
    select: { postId: true, socialAccountId: true, caption: true },
    take: 50,
  });
  return sameTextClashes(postId, want, rows.map((r) => ({ postId: r.postId, accountId: r.socialAccountId!, text: r.caption }))).map((p) => ({ code: "same_text", message: sameTextMessage(p), platform: p as Platform }));
}

/** Throws the contract's 409 schedule_conflict or 422 platform_limit for the first problem found. */
export function throwGuard(r: GuardResult, prefix = "") {
  const conflict = r.issues.find((i) => i.code === "schedule_conflict");
  if (conflict) throw new HttpError(409, prefix + conflict.message, "schedule_conflict", { conflicts: r.conflicts });
  const limit = r.issues.find((i) => i.code === "platform_limit");
  if (limit) throw new HttpError(422, prefix + limit.message, "platform_limit", { platform: limit.platform });
}

/**
 * Every check for booking an existing post at `at`. `copy` overlays edits sent in the same request, so a PATCH
 * that fixes a caption and sets the time is judged on the fixed caption.
 */
export async function checkPostSchedule(userId: string, postId: string, at: Date, copy: Partial<TargetCopy & { platform: string }>[] = []): Promise<GuardResult> {
  const post = await ownedPost(userId, postId);
  const early: GuardIssue[] = [];
  if (["publishing", "published"].includes(post.status)) early.push({ code: "already_sent", message: "This one has already gone out." });
  if (at.getTime() < Date.now() + 60_000) early.push({ code: "too_soon", message: "Pick a time at least a minute from now." });
  const toSend = post.targets.filter((t) => t.platformStatus !== "published" && isPlatform(t.platform));
  if (!toSend.length) early.push({ code: "no_targets", message: post.targets.length ? "It's already live everywhere you picked." : "Pick at least one place to send it." });
  const [accounts, scope] = await Promise.all([connectedAccounts(userId), requestScope(userId)]);
  const targets: BookingTarget[] = toSend.map((t) => {
    const edit = copy.find((c) => c.platform === t.platform) ?? {};
    const pick = <K extends keyof TargetCopy>(k: K) => (edit[k] !== undefined ? edit[k] : (t as unknown as TargetCopy)[k]);
    // R1492: each account of a platform on its own (several Instagram accounts: each is checked and named).
    const account = accountForTarget(t, accounts.all, scope, post.targets);
    if (!account || account.status !== "connected") early.push({ code: "not_connected", message: `${destinationName(t.platform, t.socialAccountId, accounts.all)} needs you to reconnect first.`, platform: t.platform as Platform });
    return { platform: t.platform as Platform, title: pick("title"), caption: pick("caption"), description: pick("description"), hashtags: pick("hashtags"), firstComment: pick("firstComment"), thread: pick("thread"), account };
  });
  const format: PostFormat = isPostFormat(post.format) ? post.format : "video";
  const r = await bookingIssues({ userId, postId: post.id, mediaId: post.mediaId, media: post.media, format, slides: post.items.map((i) => i.media), at, targets });
  return { issues: [...early, ...r.issues], conflicts: r.conflicts, warnings: r.warnings };
}

/**
 * R1408: "send it now" for a photo, carousel or Story is held to the same format and text rules as booking a
 * time (no clock, clash or cap checks: those are about a time), so a post the composer would refuse is refused
 * here too instead of failing later in the worker. A video keeps its own path: the worker checks the file.
 */
export async function assertPostSendable(userId: string, postId: string) {
  const post = await ownedPost(userId, postId);
  const format: PostFormat = isPostFormat(post.format) ? post.format : "video";
  if (format === "video") return;
  if (format === "document") await assertDocumentsOpen(); // R1445
  const slides = post.items.length ? post.items.map((i) => i.media) : post.media ? [post.media] : [];
  for (const t of post.targets) {
    if (t.platformStatus === "published" || !isPlatform(t.platform)) continue;
    const copy = t as unknown as TargetCopy;
    const limits = [...copyLimitIssues({ platform: t.platform, title: copy.title, caption: copy.caption, description: copy.description, hashtags: copy.hashtags, firstComment: copy.firstComment, thread: copy.thread }, format), ...mediaLimitIssues(t.platform, formatIssues(t.platform, format, slides))];
    if (limits[0]) throw new HttpError(422, limits[0].message, "platform_limit", { platform: limits[0].platform });
  }
}

/**
 * Every check before an existing post is booked at `at`, as a thrown 4xx. R1589: then the creator's own posting
 * limit (Settings > Scheduling) through the shared calendar service: a day already at the limit is a 409
 * calendar_conflict naming the next free day, unless `allowConflicts` (the creator confirmed it, or the flow
 * placed it with the same rules itself).
 */
export async function assertPostSchedulable(userId: string, postId: string, at: Date, copy?: Partial<TargetCopy & { platform: string }>[], opts: { allowConflicts?: boolean; tz?: string | null } = {}) {
  const r = await checkPostSchedule(userId, postId, at, copy);
  // R1426/R1427: after the ownership check inside checkPostSchedule, before the PATCH writes a new time.
  const open = await db.postTarget.findMany({ where: { postId, platformStatus: { not: "published" } }, select: { platform: true } });
  await assertPlatformsOpen(userId, open.map((t) => t.platform));
  // R1445: a LinkedIn document is booked only while document posts are open.
  if ((await db.post.findUnique({ where: { id: postId }, select: { format: true } }))?.format === "document") await assertDocumentsOpen();
  throwGuard(r);
  if (opts.allowConflicts) return;
  const tz = safeZone(opts.tz ?? (await db.user.findUnique({ where: { id: userId }, select: { timezone: true } }))?.timezone ?? "UTC");
  await assertPostRoom(userId, postId, at, { tz, scope: await requestScope(userId) });
}
