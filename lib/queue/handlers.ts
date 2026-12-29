import { credentialPlatformUsable, loadKeys } from "../social/keys";
import "server-only";
import { db } from "../db";
import { accountContext, freshAccount, markAccountAuth } from "../live/account";
import { env } from "../env";
import { supportsThread } from "../thread-parts";
import { COVER_AFTER_LIVE, derivePostStatus, FIRST_COMMENT_LIMIT, firstCommentIsReply, isCredentialPlatform, isPlatform, PLATFORM_META, platformLength, supportsCover, type Platform, type TargetStatus } from "../domain";
import { storage } from "../storage";
import { makeServerThumbnail, markThumbFailed, probeStored } from "../media/thumb-server";
import { thumbRetryDelay, wantsServerThumb } from "../media/thumb-core";
import { ffmpegBusy } from "../media/ffmpeg-gate";
import { isPracticeAccount, publisherForAccount } from "../social/registry";
import { asPublisherError, notConfirmed, PublisherError, type MediaContext, type PublishContext, type RemoteState, type SimulationMode } from "../social/types";
import { DOCUMENTS_OFF, featureOn } from "../release3";
import { switchedOffFailure } from "../social/switch";
import { formatIssues, isPostFormat, supportsFormat, type PostFormat } from "../formats";
import { copyLimitIssues } from "../posts/limits";
import { isApproved } from "../review";
import { enqueue, usingRedis } from "./index";
import { movesBytes, withSendSlot } from "./send-gate";
import type { JobName, JobPayloads } from "./jobs";
import { track } from "../analytics/activity";
import { ORIGINAL_GONE } from "../storage/posted-core";
import { mediaBytes } from "../storage/quota";
import { failureClass, redactSecrets } from "../posts/failure-core";
import { reliabilityOn } from "../reliability";

/**
 * Waits between automatic retries of a transient failure (1028). It used to be 1.5 / 3 / 6 s, so a platform
 * hiccup of a minute (a Meta throttle, a YouTube 503) used up every retry and failed the post. Now about 7.5
 * minutes in all, each wait jittered so many posts throttled together don't come back in the same second, and
 * never shorter than the platform's own Retry-After.
 */
export const RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 2 * 60_000, 5 * 60_000];
const MAX_AUTO_RETRIES = RETRY_DELAYS_MS.length;
/** A platform asking for a longer pause than this (a spent daily quota) fails now, in its words, instead of hanging. */
export const MAX_RETRY_WAIT_MS = 20 * 60_000;
/** Without Redis a delayed job is a timer the function keeps alive (queue HOLD_MAX_DELAY_MS); longer waits go to the sweeper. */
const HOLD_RETRY_MS = 40_000;
/** requeueStuckTargets re-sends a "queued" target untouched this long. */
export const QUEUED_STALE_MS = 120_000;

/** The wait before retry number `attempts + 1`: the schedule above, +-15% jitter, at least what the platform asked for. */
export function retryDelay(attempts: number, err: { retryAfterMs?: number }, rand: () => number = Math.random) {
  const base = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)];
  return Math.max(Math.round(base * (0.85 + rand() * 0.3)), err.retryAfterMs ?? 0);
}
const MAX_STATUS_POLLS = 60;
/**
 * "uploading" with no progress this long means the job died mid-transfer (function timeout, recycled instance).
 * R1506: was 15 min, so a server restart in the middle of a send left YouTube and Facebook waiting a quarter of an
 * hour (12-17). A live upload beats every UPLOAD_HEARTBEAT_MS and a retry's wait is dated ahead (holdRow), so a
 * quiet row this old is dead.
 */
export const STUCK_UPLOAD_MS = 3 * 60_000;
/** "processing" with no poll this long means the status loop was lost. Live polls touch the row every <=30 s, a publish call beats. R1506: was 10 min. */
export const STUCK_PROCESSING_MS = 3 * 60_000;
/** Still not live this long after we asked the platform to publish: stop waiting, let the creator retry. */
export const PROCESSING_GIVE_UP_MS = 3 * 3600_000;
/**
 * Upload restarts by the sweeper before the target is failed. R1619: counted on their own (PostTarget.restarts).
 * They used to add to `attempts`, so a server restart spent one of the five quick retries and a destination that had
 * been restarted five times failed on its first network error.
 */
export const MAX_UPLOAD_RESTARTS = 3;
/**
 * R1619 (switch longRetry): after the quick retries, a temporary failure (network, rate limit, platform down) is tried
 * again 10, 30 and 60 minutes later before the destination fails. The row waits as "queued" with retryAt set, so the
 * creator sees "Retry scheduled" with its time and the sweeper sends it when the time comes.
 */
export const LONG_RETRY_MS = [10 * 60_000, 30 * 60_000, 60 * 60_000];
/** R1619: the longest platform-asked wait (Retry-After) a long retry still honours instead of failing. */
export const LONG_RETRY_MAX_MS = 75 * 60_000;
/**
 * R1619 (switch latePolicy): a scheduled post that could not start within this long of its time (the server was down,
 * the queue was lost) is held back with MISSED_SLOT instead of going out hours late. A post waiting for approval counts
 * from its approval.
 */
export const LATE_GRACE_MS = 2 * 3600_000;
/** R1478: a post "publishing" this long with no destination in flight lost its run between the claim and the queueing. R1506: stays 10 min. */
export const STUCK_POST_MS = 10 * 60_000;
const IN_FLIGHT = ["queued", "uploading", "processing"];
/** While bytes are moving, touch updatedAt this often so the sweeper never restarts a live upload (1027 review). R1506: 30 s (was 60), six beats to a stuck window. */
export const UPLOAD_HEARTBEAT_MS = 30_000;
/** The sweeper refreshes tokens that expire within this window (was 24 h, so 1-hour YouTube tokens refreshed every minute). */
export const REFRESH_WINDOW_MS = 30 * 60_000;
/** R1387: the platforms fetch the file on their own schedule, so publishing keeps a longer link than any preview. */
export const PUBLISH_URL_TTL_S = 6 * 3600;

export async function runJob<N extends JobName>(name: N, data: JobPayloads[N]): Promise<void> {
  await loadKeys();
  await dispatch(name, data);
}

async function dispatch<N extends JobName>(name: N, data: JobPayloads[N]) {
  switch (name) {
    case "VIDEO_PROCESS":
      return videoProcess(data as JobPayloads["VIDEO_PROCESS"]);
    case "VIDEO_THUMBNAIL":
      return videoThumbnail(data as JobPayloads["VIDEO_THUMBNAIL"]);
    case "SOCIAL_UPLOAD":
      return socialUpload(data as JobPayloads["SOCIAL_UPLOAD"]);
    case "SOCIAL_PUBLISH":
      return socialPublish(data as JobPayloads["SOCIAL_PUBLISH"]);
    case "SOCIAL_STATUS_CHECK":
      return socialStatus(data as JobPayloads["SOCIAL_STATUS_CHECK"]);
    case "SCHEDULED_POST":
      return scheduledPost(data as JobPayloads["SCHEDULED_POST"]);
    case "TOKEN_REFRESH":
      return tokenRefresh(data as JobPayloads["TOKEN_REFRESH"]);
    case "FIRST_COMMENT":
      return firstComment(data as JobPayloads["FIRST_COMMENT"]);
    case "SET_COVER":
      return setCover(data as JobPayloads["SET_COVER"]);
    case "CLIP_RENDER":
      return clipRender(data as JobPayloads["CLIP_RENDER"]);
    case "WEBHOOK_DELIVER":
      return import("../webhooks").then((m) => m.deliverWebhook((data as JobPayloads["WEBHOOK_DELIVER"]).deliveryId));
    case "THREAD_PART":
      return import("../posts/thread-chain").then((m) => m.threadPart(data as JobPayloads["THREAD_PART"]));
    case "LIBRARY_SYNC":
      return import("../vault/sync").then((m) => m.runSyncSlice((data as JobPayloads["LIBRARY_SYNC"]).accountId));
  }
}

/* ---------------- media ---------------- */

async function videoProcess({ mediaId }: { mediaId: string }) {
  const m = await db.media.findUnique({ where: { id: mediaId } });
  // R1619: settled already (a copy of this job that the stuck-media sweep queued): nothing to do. Every write below is
  // conditional for the same reason, so a late copy can never move a ready or failed file back.
  if (!m || m.status === "ready" || m.status === "failed") return;
  const settle = (data: NonNullable<Parameters<typeof db.media.updateMany>[0]>["data"]) => db.media.updateMany({ where: { id: m.id, status: { notIn: ["ready", "failed"] } }, data });
  await settle({ status: "processing" });
  try {
    // R1558: object storage has no local path, so the probe reads a short signed link (lib/media/thumb-server.ts). It is
    // skipped when the browser already sent the numbers, or when ffmpeg is busy (a clip render would hold the file in
    // "processing" for minutes).
    const known = !!m.duration && !!m.width;
    let unreadable = false;
    const p = known || ffmpegBusy()
      ? null
      : await probeStored(m.storageKey).catch((e) => {
          // R1619: ffprobe reading the file and finding it broken is the file's fault, not ours: it fails here, where the
          // creator can upload it again, instead of passing as "ready" and being refused by the platform after the upload.
          // A timeout, a missing ffmpeg or a storage hiccup still lets it through, as before.
          unreadable = unreadableProbe(e);
          console.warn(`[VIDEO_PROCESS] ${m.id} probe failed: ${(e as Error)?.name ?? "error"}${unreadable ? " (unreadable file)" : ""}`);
          return null;
        });
    if (unreadable) {
      await settle({ status: "failed" });
      return;
    }
    const done = await settle({
      status: "ready",
      ...(p?.duration ? { duration: p.duration } : {}),
      ...(p?.width ? { width: p.width, height: p.height } : {}),
    });
    if (done.count && !m.thumbnailKey) await enqueue("VIDEO_THUMBNAIL", { mediaId });
  } catch (e) {
    console.error("[VIDEO_PROCESS]", e);
    // Browser already supplied metadata; a probe failure should not block the creator.
    await settle({ status: "ready" }).catch(() => {});
  }
}

/**
 * R1619: ffprobe's own words for a file it could open but not read as a video. Never a timeout or a kill, and not
 * "end of file" or "invalid argument", which a dropped read of the signed link produces too.
 */
export function unreadableProbe(e: unknown) {
  const x = e as { killed?: boolean; signal?: string | null; stderr?: unknown; message?: unknown } | null;
  if (!x || x.killed || x.signal) return false;
  const text = `${String(x.stderr ?? "")} ${String(x.message ?? "")}`;
  return /invalid data found when processing input|moov atom not found|could not find codec parameters/i.test(text) && !/timed? ?out|ETIMEDOUT|ENOENT|ECONN/i.test(text);
}

/**
 * R1619: a video left "processing" by a job that was lost (restart, crash) blocked its post for good: nothing looked at
 * it again. Up to 2 hours old it is processed again (once per 15 minutes); older, it is let through as "ready", which is
 * what a failed probe did all along (the platform's own checks still run at send time).
 */
export const STUCK_MEDIA_MS = 15 * 60_000;
export async function sweepStuckMedia(now = Date.now()) {
  const rows = await db.media.findMany({ where: { status: "processing", createdAt: { lte: new Date(now - STUCK_MEDIA_MS) } }, select: { id: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: 25 });
  const bucket = Math.floor(now / STUCK_MEDIA_MS);
  let n = 0;
  for (const m of rows) {
    if (now - m.createdAt.getTime() > 2 * 3600_000) await db.media.updateMany({ where: { id: m.id, status: "processing" }, data: { status: "ready" } });
    else await enqueue("VIDEO_PROCESS", { mediaId: m.id }, { jobId: `vp-${m.id}-${bucket}` });
    n++;
  }
  return n;
}

/** R1558: `attempt` counts retries; jobs queued before it existed carry none. */
type ThumbJob = JobPayloads["VIDEO_THUMBNAIL"] & { attempt?: number };

/**
 * R1558: one frame of the video as its picture, on the local disk and on object storage alike. A failure waits and goes
 * again (thumbRetryDelay, three retries), then is marked so the backfill leaves it; the browser can still recover it
 * (components/shared/useThumbRecovery.ts). Nothing here throws into the creator's upload.
 */
async function videoThumbnail(data: ThumbJob) {
  const attempt = Math.max(0, Math.floor(Number(data.attempt) || 0));
  const m = await db.media.findUnique({ where: { id: data.mediaId } });
  if (!m || !wantsServerThumb(m)) return;
  const r = await makeServerThumbnail(m);
  if (r.ok) return;
  const wait = r.retry ? thumbRetryDelay(attempt) : null;
  if (wait === null) {
    console.warn(`[VIDEO_THUMBNAIL] ${m.id} gave up after ${attempt + 1} tries: ${r.why}`);
    if (r.retry) await markThumbFailed(m.id);
    return;
  }
  console.warn(`[VIDEO_THUMBNAIL] ${m.id} try ${attempt + 1} failed (${r.why}), again in ${Math.round(wait / 1000)} s`);
  const next: ThumbJob = { mediaId: m.id, attempt: attempt + 1 };
  await enqueue("VIDEO_THUMBNAIL", next, { delayMs: wait, jobId: `thumb-${m.id}-r${attempt + 1}` }).catch(() => {});
}

/** R1361: hands the clip to this process's render line (one ffmpeg at a time) and returns; the sweep re-queues lost work. */
async function clipRender({ clipId }: { clipId: string }) {
  // R1366: in job mode the web process never runs ffmpeg for a clip, whatever queued it; the worker job does.
  const worker = await import("../clipper/worker");
  if (worker.hostMode() === "job" && !worker.isWorkerProcess()) return void (await worker.requestWorker("queue"));
  const { queueRender } = await import("../clipper/render");
  const { settleClipJob } = await import("../clipper/jobs");
  await queueRender(clipId, settleClipJob);
}

/* ---------------- social ---------------- */

/** A signed URL as a platform must see it: the local driver hands back a path. */
const absolute = (u: string) => (u.startsWith("http") ? u : `${env.APP_URL}${u}`);

async function readKey(key: string) {
  const { stream } = await storage.read(key);
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** R1506: bytes [start, end) of a stored file as a stream (storage ranges are inclusive, as HTTP). */
async function openRange(key: string, start: number, end: number) {
  return (await storage.read(key, { start, end: end - 1 })).stream;
}

/**
 * R1506: touch the target while a long call runs (bytes going up, a publish, a status check), so the sweeper's
 * stuck windows only ever catch a dead job. A dead process stops beating. Returns the stop.
 */
function beatWhile(targetId: string, status: "uploading" | "processing") {
  const beat = setInterval(() => {
    // Never backwards: a beat landing after a held retry dated the row ahead must not undo the hold.
    const now = new Date();
    void db.postTarget.updateMany({ where: { id: targetId, platformStatus: status, updatedAt: { lt: now } }, data: { updatedAt: now } }).catch(() => {});
  }, UPLOAD_HEARTBEAT_MS);
  (beat as { unref?: () => void }).unref?.();
  return () => clearInterval(beat);
}

/** R1506: a retry or a poll waiting `ms` dates its row that far ahead, so the stuck windows count from the end of the wait. */
const holdRow = (ms: number) => new Date(Date.now() + ms);

/** R1513: this step carries the file through the server, so it waits for a send slot (lib/queue/send-gate.ts). Practice runs move nothing. */
const gated = (t: { platform: string; socialAccount: { platformUserId: string } | null }, step: "upload" | "publish", format: string | undefined) =>
  movesBytes(t.platform, step, format) && !(t.socialAccount && isPracticeAccount(t.socialAccount));

/** R1513 review: a send that waited for its slot may hold a token that ran out meanwhile (YouTube's last an hour, and a
 *  401 would mark a fine account "reconnect"). Take a fresh one just before the bytes move. */
async function freshen(ctx: PublishContext, accountId: string | null) {
  if (!accountId) return;
  try {
    const acct = await db.socialAccount.findUnique({ where: { id: accountId } });
    // Disconnected while it waited: say so now, rather than send with the old token and fail on the platform's 401.
    if (!acct || acct.status !== "connected") throw new PublisherError("NOT_CONNECTED", "No connected account", "The account was disconnected while this post waited its turn.", false);
    ctx.account = accountContext(await freshAccount(acct));
  } catch (e) {
    // A refused refresh is a PublisherError and says so; anything else is our own plumbing, retried like load() does.
    throw e instanceof PublisherError ? e : new PublisherError("NETWORK", "Connection problem", asPublisherError(e).technical ?? String(e));
  }
}

/** R1506 tests: the storage readers behind every MediaContext. */
export const __mediaIo = { openRange };

async function loadContext(targetId: string, simulate: SimulationMode | undefined) {
  const t = await db.postTarget.findUnique({
    where: { id: targetId },
    include: { socialAccount: true, post: { include: { media: true, items: { include: { media: true }, orderBy: { position: "asc" } } } } },
  });
  if (!t || !isPlatform(t.platform)) return null;
  const acct = t.socialAccount;
  if (!acct || acct.status !== "connected") {
    await failTarget(t.id, t.postId, new PublisherError("NOT_CONNECTED", "No connected account", `No connected ${t.platform} account for this user.`, false));
    return null;
  }
  // R1426/R1427: switched off (and not a super admin's studio): fail this destination before any call, the rest go
  // on. Once we asked the platform to publish it may be out, so then it says "check your profile", never "not sent".
  if (isCredentialPlatform(t.platform) && !(await credentialPlatformUsable(t.platform, t.post.userId))) {
    // Asked already: it may be out, so that stays UNKNOWN ("check your profile"). Never asked: PLATFORM_OFF, not sent.
    const asked = !!t.publishRequestedAt;
    const words = asked ? notConfirmed(PLATFORM_META[t.platform].name).message : switchedOffFailure(t.platform);
    await failTarget(t.id, t.postId, new PublisherError(asked ? "UNKNOWN" : "PLATFORM_OFF", words, words, false));
    return null;
  }
  // R1445: a LinkedIn document while document posts are switched off is not sent. Once we asked LinkedIn to publish
  // it may be out, so then it says "check your profile", as above.
  if (t.post.format === "document" && !(await featureOn("linkedinPdf"))) {
    const asked = !!t.publishRequestedAt;
    const words = asked ? notConfirmed(PLATFORM_META[t.platform].name).message : `${DOCUMENTS_OFF} This one wasn't sent.`;
    await failTarget(t.id, t.postId, new PublisherError(asked ? "UNKNOWN" : "PLATFORM_OFF", words, words, false));
    return null;
  }
  let publisher;
  try {
    publisher = publisherForAccount(t.platform, acct);
  } catch (e) {
    await failTarget(t.id, t.postId, new PublisherError("NOT_CONNECTED", "Platform not configured", (e as Error).message, false));
    return null;
  }
  const practice = isPracticeAccount(acct);
  if (t.practice !== practice) await db.postTarget.update({ where: { id: t.id }, data: { practice } });

  // Single-flight, race-safe refresh; a refused refresh throws AUTH_EXPIRED (and marks the account).
  const account = accountContext(await freshAccount(acct));

  const format: PostFormat = isPostFormat(t.post.format) ? t.post.format : "video";
  const slide = (m: NonNullable<typeof t.post.media>, altText?: string | null): MediaContext => ({
    id: m.id,
    mimeType: m.mimeType,
    size: mediaBytes(m), // R1591: exact past 2 GiB
    duration: m.duration,
    width: m.width,
    height: m.height,
    altText: altText ?? null,
    filename: m.originalFilename,
    pages: m.pages,
    publicUrl: async () => absolute(await storage.signedUrl(m.storageKey, PUBLISH_URL_TTL_S)),
    open: async () => storage.read(m.storageKey),
    readAll: () => readKey(m.storageKey),
    openRange: (start, end) => openRange(m.storageKey, start, end),
  });
  // 1131: photo, carousel and story posts go out from their slides; a video post is its one clip. R1425: a text post has none.
  const main = t.post.media;
  if (format !== "text" && !main && (format === "video" || !t.post.items.length)) {
    await failTarget(t.id, t.postId, new PublisherError("MEDIA_REJECTED", "The file is missing", "This post's photo or video is missing. Add it again, then send it.", false));
    return null;
  }
  // R1536: a video whose original was removed after it was posted (lib/storage/lifecycle.ts) can't go out again.
  const files = format === "text" ? [] : (format === "video" || !t.post.items.length) && main ? [main] : t.post.items.map((i) => i.media);
  if (files.some((m) => m.originalGoneAt)) {
    await failTarget(t.id, t.postId, new PublisherError("MEDIA_REJECTED", "The original file was removed", ORIGINAL_GONE, false));
    return null;
  }
  const items = format === "text" ? [] : (format === "video" || !t.post.items.length) && main ? [slide(main)] : t.post.items.map((i) => slide(i.media, i.altText));
  const coverKey = format === "video" ? t.post.coverKey : null; // a cover is a video's; slides are their own pictures
  const ctx: PublishContext = {
    targetId: t.id,
    heldElsewhere: (id: string) => heldElsewhere(t.id, t.platform, id),
    account,
    media: items[0] ?? null,
    format,
    items,
    content: { title: t.title, caption: t.caption, description: t.description, hashtags: t.hashtags },
    options: t.options,
    // 1083: Instagram and LinkedIn take the cover with the upload; YouTube and Facebook get it once live (SET_COVER).
    cover: coverKey && supportsCover(t.platform) && !COVER_AFTER_LIVE.includes(t.platform)
      ? { url: async () => absolute(await storage.signedUrl(coverKey, PUBLISH_URL_TTL_S)), bytes: () => readKey(coverKey) }
      : null,
    noteCover: async (error: string | null) => {
      await db.postTarget.update({ where: { id: t.id }, data: error ? { coverError: error, coverSetAt: null } : { coverSetAt: new Date(), coverError: null } });
    },
    simulate,
    attempt: t.attempts,
    resumeRef: t.uploadRef,
    publishRequestedAt: t.publishRequestedAt,
    // An automatic re-run after we asked to publish. A 429 is a refusal, so only another failure leaves it unknown.
    publishUnconfirmed: !!t.publishRequestedAt && t.attempts > 0 && t.errorCode !== "RATE_LIMITED",
    checkpoint: async (ref: string) => {
      await db.postTarget.update({ where: { id: t.id }, data: { uploadRef: ref } });
    },
  };
  return { t, ctx, publisher, platform: t.platform as Platform };
}

/**
 * Settle a target. Conditional (1027): a confirmed "published" is never overwritten (a late or duplicate
 * job's failure used to turn a live post into "failed"), and a failure never lands on top of a Stop.
 * Returns false when nothing changed.
 */
export async function setTarget(id: string, postId: string, status: TargetStatus, extra: Record<string, unknown> = {}) {
  const r = await db.postTarget.updateMany({
    where: { id, platformStatus: { not: "published" }, ...(status === "failed" ? { NOT: { platformStatus: "failed", errorCode: "CANCELED" } } : {}) },
    data: { platformStatus: status, retryAt: null, ...extra },
  });
  if (!r.count) return false;
  if (status === "published") await logAttempt(id, "published", { step: "publish" });
  const t = await db.postTarget.findUnique({ where: { id }, include: { post: { select: { coverKey: true, format: true, userId: true } } } });
  await syncPost(postId);
  if (!t) return true;
  // R1308: a live copy is one post_published for its owner (platform = the social network it went out on).
  if (status === "published" && t.post?.userId) track("post_published", t.post.userId, { platform: t.platform, format: t.post.format ?? "video" });
  // R1407: a post that went live proves the platform's API credit is there again.
  if (status === "published" && isPlatform(t.platform)) await import("../social/credits").then((m) => m.noteCredits(t.platform as Platform, false)).catch(() => {});
  // R1446: live with a Threads thread to send: the thread takes over the first reply (it is the thread's first reply).
  // Without one, or while threads are paused, the first reply goes on its own as before.
  const threaded = status === "published" && !!t.thread && supportsThread(t.platform) ? await import("../posts/thread-chain").then((m) => m.startThread(t)).catch((e) => (console.error("[thread] start", e), false)) : false;
  // Live with a first comment waiting: post it a few seconds later (a brand-new video can refuse comments for a moment).
  if (!threaded && status === "published" && t.firstComment?.trim() && !t.firstCommentId && isPlatform(t.platform))
    await enqueue("FIRST_COMMENT", { targetId: id, platform: t.platform }, { delayMs: 5000, jobId: `fc-${id}` });
  // 1083: live with a cover waiting on a platform that takes it afterwards (YouTube, Facebook).
  if (status === "published" && t.post?.coverKey && (t.post.format ?? "video") === "video" && !t.coverSetAt && isPlatform(t.platform) && COVER_AFTER_LIVE.includes(t.platform))
    await enqueue("SET_COVER", { targetId: id, platform: t.platform }, { delayMs: 3000, jobId: `cv-${id}` });
  return true;
}

const COVER_TRIES = 4;

/** Plain words for a platform refusing the cover. YouTube refuses custom thumbnails until the channel is verified. */
export function coverRefusal(platform: Platform) {
  if (platform === "youtube") return "YouTube only takes custom thumbnails from verified channels. Verify yours at youtube.com/verify, then set it in YouTube Studio.";
  return `${PLATFORM_META[platform].name} didn't accept the cover, so it kept a frame from the video. You can change it in the app.`;
}

/**
 * Put the creator's cover image on their already-live post (YouTube thumbnails.set, Facebook video thumbnails).
 * Best effort, like the first comment: the post is never touched, a failure is kept on the target (coverError).
 */
export async function setCover({ targetId, platform, attempt = 0 }: JobPayloads["SET_COVER"]) {
  const t = await db.postTarget.findUnique({ where: { id: targetId }, include: { socialAccount: true, post: { select: { coverKey: true } } } });
  if (!t || t.coverSetAt || !t.post.coverKey || t.platformStatus !== "published" || !t.platformPostId) return;
  const fail = (msg: string) => db.postTarget.update({ where: { id: t.id }, data: { coverError: msg } });
  const acct = t.socialAccount;
  if (!acct || acct.status !== "connected") return void (await fail("The account was disconnected before we could set the cover."));
  try {
    const publisher = publisherForAccount(platform, acct);
    if (!publisher.setCover) return void (await fail(`${PLATFORM_META[platform].name} doesn't let apps set a cover, so it kept a frame from the video.`));
    const account = accountContext(await freshAccount(acct));
    await publisher.setCover(account, t.platformPostId, await readKey(t.post.coverKey));
    await db.postTarget.updateMany({ where: { id: t.id, coverSetAt: null }, data: { coverSetAt: new Date(), coverError: null } });
  } catch (e) {
    const pe = asPublisherError(e);
    // A brand-new video can refuse changes while it processes: worth a few more tries, spaced out.
    const again = (pe.retryable || pe.code === "MEDIA_REJECTED") && attempt + 1 < COVER_TRIES;
    if (again) return void (await enqueue("SET_COVER", { targetId, platform, attempt: attempt + 1 }, { delayMs: 15_000 * 2 ** attempt, jobId: `cv-${targetId}-${attempt + 1}` }));
    await fail(pe.code === "AUTH_EXPIRED" ? "The account needs reconnecting, so the cover didn't go on." : pe.code === "FORBIDDEN" ? coverRefusal(platform) : "The cover didn't go on. You can set it on the platform.");
  }
}

const FIRST_COMMENT_TRIES = 4;

/**
 * Post the creator's first comment on their own, already-live post. Best effort by design: the post itself is
 * never touched, a failure is kept on the target (firstCommentError) so the app can say so plainly.
 */
export async function firstComment({ targetId, platform, attempt = 0 }: JobPayloads["FIRST_COMMENT"]) {
  const t = await db.postTarget.findUnique({ where: { id: targetId }, include: { socialAccount: true } });
  if (!t || t.firstCommentId || !t.firstComment?.trim() || t.platformStatus !== "published" || !t.platformPostId) return;
  const fail = (msg: string) => db.postTarget.update({ where: { id: t.id }, data: { firstCommentError: msg } });
  const what = firstCommentIsReply(platform) ? "reply" : "comment";
  const acct = t.socialAccount;
  if (!acct || acct.status !== "connected") return void (await fail(`The account was disconnected before we could add the ${what}.`));
  // A reply stored before X and Threads were measured their own way can be over the limit; the platform would only refuse it.
  const limit = FIRST_COMMENT_LIMIT[platform];
  if (limit && firstCommentIsReply(platform) && platformLength(platform, t.firstComment.trim()) > limit) return void (await fail(firstCommentFailure(platform, "TOO_LONG")));
  try {
    const publisher = publisherForAccount(platform, acct);
    if (!publisher.postComment) return void (await fail("This platform doesn't let apps add comments."));
    const account = accountContext(await freshAccount(acct));
    const { id } = await publisher.postComment(account, t.platformPostId, t.firstComment.trim());
    // Conditional, so a duplicate job that raced this one can't post twice and overwrite the id.
    await db.postTarget.updateMany({ where: { id: t.id, firstCommentId: null }, data: { firstCommentId: id, firstCommentError: null } });
  } catch (e) {
    const pe = asPublisherError(e);
    // MEDIA_REJECTED here is usually "still processing": worth a few more tries, spaced out.
    const again = (pe.retryable || pe.code === "MEDIA_REJECTED") && attempt + 1 < FIRST_COMMENT_TRIES;
    if (again) return void (await enqueue("FIRST_COMMENT", { targetId, platform, attempt: attempt + 1 }, { delayMs: 15_000 * 2 ** attempt, jobId: `fc-${targetId}-${attempt + 1}` }));
    await fail(firstCommentFailure(platform, pe.code));
  }
}

/** Plain words for a first comment that didn't go up. Threads: accounts connected before replies existed lack the permission. */
export function firstCommentFailure(platform: Platform, code: string) {
  const name = PLATFORM_META[platform].name;
  const what = firstCommentIsReply(platform) ? "reply" : "comment";
  if (code === "TOO_LONG") return `The ${what} was over ${name.endsWith("s") ? `${name}'` : `${name}'s`} limit, so it didn't go up. You can add it on ${name}.`;
  if (code === "AUTH_EXPIRED") return `The account needs reconnecting, so the ${what} didn't go up.`;
  if (code === "FORBIDDEN" && platform === "threads") return "Threads didn't allow the reply. Reconnect Threads so Outlly can reply, or check who can reply to this post.";
  if (code === "FORBIDDEN") return `The platform didn't allow the ${what} (${what === "reply" ? "replies" : "comments"} may be off for this post).`;
  if (code === "RATE_LIMITED") return `${name} asked us to slow down, so the ${what} didn't go up. You can add it on ${name}.`;
  return `The ${what} didn't go up. You can add it on the platform.`;
}

export async function syncPost(postId: string) {
  const post = await db.post.findUnique({ where: { id: postId }, include: { targets: { select: { platformStatus: true, publishedAt: true } } } });
  if (!post) return;
  const status = derivePostStatus(post.targets, !!post.scheduledAt && post.scheduledAt > new Date());
  const allDone = post.targets.length > 0 && post.targets.every((t) => t.platformStatus === "published");
  await db.post.update({
    where: { id: postId },
    data: { status, ...(allDone && !post.publishedAt ? { publishedAt: new Date() } : {}) },
  });
  // R1424 webhooks: one post.published or post.failed per outcome, when the whole post settles (never per destination
  // or per retry: a retried target stays "queued", so only its final failure lands here). Never throws.
  if (post.status !== status && (status === "published" || status === "partial" || status === "failed"))
    await import("../webhooks").then((m) => m.emitPostSettled(postId, post.updatedAt)).catch(() => {});
  // 1139: the publishing tracker's lock-screen notification for this post (started, live, failed, needs
  // action). It decides from the rows themselves and is keyed per stage, so calling it on every change is safe.
  const { publishingPush } = await import("../retention/publishing-push");
  await publishingPush(postId).catch((e) => console.error("[publishing-push]", e));
  // The send just settled with something live: one in-app notice (10-16g). Keyed per post, so a retry
  // that finishes later never adds a second one.
  if (post.status === "publishing" && (status === "published" || status === "partial")) {
    const { noticePostLive } = await import("../retention/notices");
    await noticePostLive(postId).catch((e) => console.error("[notice]", e));
  }
}

/** The creator pressed Stop. Any job still holding this target lets it go. */
async function canceled(targetId: string) {
  const t = await db.postTarget.findUnique({ where: { id: targetId }, select: { errorCode: true, platformStatus: true } });
  return t?.platformStatus === "failed" && t.errorCode === "CANCELED";
}

/** Move a target forward only if nobody stopped it in the meantime. Returns false when it was stopped. */
async function advance(targetId: string, postId: string, status: TargetStatus, extra: Record<string, unknown> = {}) {
  // Never from failed (a Stop) and never backwards from published (a stale or duplicate job).
  const r = await db.postTarget.updateMany({ where: { id: targetId, platformStatus: { notIn: ["failed", "published"] } }, data: { platformStatus: status, ...extra } });
  if (r.count) await syncPost(postId);
  return r.count > 0;
}

async function failTarget(targetId: string, postId: string, err: unknown) {
  if (await canceled(targetId)) return; // a stop is the creator's call; a late error must not overwrite it
  const pe = asPublisherError(err);
  // Already live (or stopped meanwhile): a late error changes nothing, and nobody gets a failure notice.
  if (!(await setTarget(targetId, postId, "failed", { errorCode: pe.code, errorMessage: pe.technical ?? pe.message }))) return;
  await logAttempt(targetId, pe.code === "MISSED_SLOT" ? "late" : "failed", { code: pe.code, message: pe.message, technical: pe.technical });
  // 1096: a post that never reached X doesn't use up the X allowance.
  const { releaseXPost } = await import("../billing/entitlements");
  await releaseXPost(targetId);
  if (pe.code === "AUTH_EXPIRED") {
    const t = await db.postTarget.findUnique({ where: { id: targetId }, select: { socialAccountId: true } });
    // R1433: a change from connected only, and only that change tells the webhooks (a second failed target sends nothing).
    // R1619: through the one account-state writer (lib/live/account.ts), which also logs it.
    if (t?.socialAccountId) await markAccountAuth(t.socialAccountId, null, "publish_auth_expired");
  }
  // R1407: the app behind the connection has no API credit (X pay-per-use). System Health raises it for the admins.
  if (pe.code === "OUT_OF_CREDITS") {
    const t = await db.postTarget.findUnique({ where: { id: targetId }, select: { platform: true } });
    if (t && isPlatform(t.platform)) await import("../social/credits").then((m) => m.noteCredits(t.platform as Platform, true, pe.technical)).catch(() => {});
  }
  // Tell the creator in the app (and by email once per post). A notice failure never hides the real one.
  const { noticeFailedTarget } = await import("../retention/notices");
  await noticeFailedTarget(targetId, pe.code).catch((e) => console.error("[notice]", e));
}

/** Retry transient failures with exponential backoff, otherwise surface to the creator. */
async function handleFailure(name: "SOCIAL_UPLOAD" | "SOCIAL_PUBLISH", data: JobPayloads["SOCIAL_PUBLISH"], targetId: string, postId: string, attempts: number, raw: unknown) {
  const err = asPublisherError(raw);
  if (await canceled(targetId)) return;
  const step = name === "SOCIAL_UPLOAD" ? "upload" : "publish";
  const longOn = err.retryable && (await reliabilityOn("longRetry"));
  if (err.retryable && attempts < MAX_AUTO_RETRIES) {
    const wait = retryDelay(attempts, err);
    if (wait > MAX_RETRY_WAIT_MS) {
      if (longOn && wait <= LONG_RETRY_MAX_MS) return parkLongRetry(targetId, postId, err, wait, step);
      const mins = Math.ceil(wait / 60_000);
      return failTarget(targetId, postId, new PublisherError(err.code, err.message, `${err.technical ?? err.message}\n\nThe platform asked us to wait ${mins} minutes before trying again, so we stopped here. Try again after that.`, false));
    }
    await logAttempt(targetId, "retry", { code: err.code, message: err.message, technical: err.technical, waitMs: wait, step });
    const note = { attempts: { increment: 1 }, errorCode: err.code, errorMessage: err.technical ?? err.message };
    if (wait <= HOLD_RETRY_MS || usingRedis()) {
      // R1506: the row stays "uploading"/"processing" through the wait; dated past it so the sweeper doesn't restart it meanwhile.
      await db.postTarget.update({ where: { id: targetId }, data: { ...note, updatedAt: holdRow(wait) } });
      await enqueue(name, data, { delayMs: wait });
      return;
    }
    // Serverless, long wait: no timer survives it. Park the target as "queued", dated so the sweeper's
    // "queued for QUEUED_STALE_MS" rule picks it up when the wait is over. socialUpload then skips straight to
    // publish when the platform already has the media, and a publish that may have landed is reconciled first.
    // Conditional, so a Stop (failed) or a late success (published) in the meantime always wins.
    await db.postTarget.updateMany({
      where: { id: targetId, platformStatus: { notIn: ["failed", "published"] } },
      data: { ...note, platformStatus: "queued", updatedAt: new Date(Date.now() + wait - QUEUED_STALE_MS) },
    });
    return;
  }
  // R1619: the quick retries are spent; with longRetry on a temporary failure gets three more, spaced out.
  if (longOn && attempts < MAX_AUTO_RETRIES + LONG_RETRY_MS.length) {
    const base = LONG_RETRY_MS[Math.max(0, attempts - MAX_AUTO_RETRIES)];
    const wait = Math.max(Math.round(base * (0.9 + Math.random() * 0.2)), err.retryAfterMs ?? 0);
    if (wait <= LONG_RETRY_MAX_MS) return parkLongRetry(targetId, postId, err, wait, step);
  }
  await failTarget(targetId, postId, err);
}

/**
 * R1619: a long retry. The row waits as "queued" with retryAt (what the creator sees) and is dated so the sweeper's
 * queued rule picks it up at that time; requeueStuckTargets also refuses to send it before retryAt. Conditional, so a
 * Stop or a late success meanwhile wins. Counts as an attempt, so three of them end in a failure.
 */
async function parkLongRetry(targetId: string, postId: string, err: PublisherError, wait: number, step: string) {
  const at = Date.now() + wait;
  const moved = await db.postTarget.updateMany({
    where: { id: targetId, platformStatus: { notIn: ["failed", "published"] } },
    data: { attempts: { increment: 1 }, errorCode: err.code, errorMessage: err.technical ?? err.message, platformStatus: "queued", retryAt: new Date(at), updatedAt: new Date(at - QUEUED_STALE_MS) },
  });
  if (!moved.count) return;
  await logAttempt(targetId, "retry_scheduled", { code: err.code, message: err.message, technical: err.technical, waitMs: wait, step });
  await syncPost(postId);
}

export type AttemptOutcome = "retry" | "retry_scheduled" | "failed" | "published" | "restarted" | "late";

/**
 * R1619: the destination's history, one row per thing that happened to a try (a retry and its reason, a restart, the
 * outcome). PostTarget keeps only the latest error and is wiped when the creator retries; this survives that, so
 * Details and System Health can say what happened. One JSON line per event too, keyed postId:targetId (the
 * correlation id). The technical text is redacted. Never throws: a log row must not change a send.
 */
export async function logAttempt(targetId: string, outcome: AttemptOutcome, info: { code?: string | null; message?: string | null; technical?: string | null; waitMs?: number; step?: string } = {}) {
  try {
    const t = await db.postTarget.findUnique({ where: { id: targetId }, select: { postId: true, platform: true } });
    if (!t) return;
    const n = (await db.postTargetAttempt.count({ where: { targetId } })) + 1;
    const code = info.code ?? null;
    const failClass = code ? failureClass(code) : null;
    await db.postTargetAttempt.create({
      data: { targetId, postId: t.postId, platform: t.platform, n, step: info.step ?? "send", outcome, code, failClass, message: info.message?.slice(0, 300) ?? null, technical: redactSecrets(info.technical), waitMs: info.waitMs ?? null },
    });
    const line = JSON.stringify({ evt: `publish.${outcome}`, cid: `${t.postId}:${targetId}`, platform: t.platform, step: info.step ?? "send", code, failClass, attempt: n, waitMs: info.waitMs ?? null });
    if (outcome === "failed" || outcome === "late") console.warn(line);
    else console.log(line);
  } catch (e) {
    console.error("[attempt-log]", targetId, outcome, e);
  }
}

/**
 * loadContext for every social job (1027: publish and status checks used to call it bare, so a DB hiccup or a
 * refused token refresh threw out of the job and left the target "processing" for good). A transient problem
 * is retried the way the job would retry itself; anything else fails the target so the creator can act.
 */
async function load(name: "SOCIAL_UPLOAD" | "SOCIAL_PUBLISH" | "SOCIAL_STATUS_CHECK", data: JobPayloads["SOCIAL_UPLOAD"] & { poll?: number }) {
  try {
    return await loadContext(data.targetId, data.simulate);
  } catch (e) {
    // A PublisherError says what it is (AUTH_EXPIRED, a config problem...). Anything else here is our own
    // plumbing (Prisma pool timeout, DB unreachable): treat it as transient; handleFailure still caps retries.
    const pe = e instanceof PublisherError ? e : new PublisherError("NETWORK", "Connection problem", asPublisherError(e).technical ?? String(e));
    const t = await db.postTarget.findUnique({ where: { id: data.targetId } }).catch(() => null);
    if (!t) return null;
    const poll = data.poll ?? 0;
    if (pe.retryable && name === "SOCIAL_STATUS_CHECK" && poll < MAX_STATUS_POLLS) await enqueue("SOCIAL_STATUS_CHECK", { ...data, poll: poll + 1 }, { delayMs: 5000 });
    else if (pe.retryable && name !== "SOCIAL_STATUS_CHECK") await handleFailure(name, data, t.id, t.postId, t.attempts, pe);
    else await failTarget(t.id, t.postId, pe);
    return null;
  }
}

async function socialUpload(data: JobPayloads["SOCIAL_UPLOAD"]) {
  const loaded = await load("SOCIAL_UPLOAD", data);
  if (!loaded) return;
  const { t, ctx, publisher } = loaded;
  if (t.platformStatus === "published" || (t.platformStatus === "failed" && t.errorCode === "CANCELED")) return;
  // Already handed to the platform on a previous run (and not a resumable session): don't upload twice.
  if (t.uploadRef && !t.uploadRef.startsWith("session:")) return void (await enqueue("SOCIAL_PUBLISH", data));
  // 1131: slides are checked against the format's rules (the same ones the composer shows), a video by its platform.
  // R1425: a text post has no file, only its words against the platform's limit.
  const fmt = ctx.format ?? "video";
  const issues = fmt === "text" ? textIssues(publisher.platform, t) : (fmt === "video" ? publisher.validateMedia(ctx.media!) : formatIssues(publisher.platform, fmt, ctx.items ?? [ctx.media!])).filter((i) => i.level === "error");
  if (issues.length) return failTarget(t.id, t.postId, new PublisherError("MEDIA_REJECTED", issues[0].message, issues.map((i) => i.message).join("\n"), false));

  if (!(await advance(t.id, t.postId, "uploading", { errorCode: null, errorMessage: null, retryAt: null }))) return;
  // A long, non-resumable upload never checkpoints, so without this it would look stuck after STUCK_UPLOAD_MS and
  // the sweeper would start a second one beside it (two uploads, two publishes). A dead process stops beating.
  const stopBeat = beatWhile(t.id, "uploading");
  try {
    // R1513: a send that carries the file waits for a slot first (two at a time). The beat above keeps the row fresh
    // while it waits, so the sweeper never restarts it, and a Stop pressed meanwhile wins before a byte moves.
    // The ref is saved before the slot is handed on, so a duplicate waiting behind this one sees it and sends nothing.
    const send = async () => {
      const ref = await publisher.upload(ctx);
      await db.postTarget.update({ where: { id: t.id }, data: { uploadRef: ref } });
      return ref;
    };
    const inSlot = async () => {
      // The row may have moved on during the wait: Stopped, or a revived duplicate already handed the file over.
      const now = await db.postTarget.findUnique({ where: { id: t.id }, select: { platformStatus: true, uploadRef: true } });
      if (now?.platformStatus !== "uploading" || (now.uploadRef && !now.uploadRef.startsWith("session:"))) return null;
      await freshen(ctx, t.socialAccountId);
      return send();
    };
    const ref = gated(t, "upload", fmt) ? await withSendSlot(inSlot, `${t.platform} upload`) : await send();
    if (ref === null) return;
    // Stopped while the bytes were moving: keep the upload ref (a later "Send it again" reuses it), but never publish.
    if (await canceled(t.id)) return;
    await enqueue("SOCIAL_PUBLISH", data);
  } catch (e) {
    stopBeat(); // before the failure dates the row for its retry
    await handleFailure("SOCIAL_UPLOAD", data, t.id, t.postId, t.attempts, e);
  } finally {
    stopBeat();
  }
}

function textIssues(platform: Platform, t: { caption: string | null; description: string | null; hashtags: string | null }) {
  if (!supportsFormat(platform, "text")) return [{ level: "error" as const, message: "Instagram, YouTube and TikTok need a photo or a video." }];
  return copyLimitIssues({ platform, caption: t.caption, description: t.description, hashtags: t.hashtags }, "text").map((i) => ({ level: "error" as const, message: i.message }));
}

async function applyRemote(targetId: string, postId: string, r: RemoteState, data: JobPayloads["SOCIAL_UPLOAD"], poll: number, fromRef: string | null, byWords = false) {
  if (r.state === "published") {
    // R1425: a text post's status check finds it by its words, which can be another destination's post.
    if (byWords && (await heldElsewhere(targetId, data.platform, r.platformPostId)))
      return failTarget(targetId, postId, new PublisherError("UNKNOWN", "Not confirmed", notConfirmed(PLATFORM_META[data.platform].name, data.platform === "facebook" ? "Page" : "profile").message, false));
    // The only path to "published": the platform confirmed it.
    return setTarget(targetId, postId, "published", { platformPostId: r.platformPostId, platformUrl: r.url ?? null, publishedAt: new Date(), errorCode: null, errorMessage: null });
  }
  if (r.state === "failed") return failTarget(targetId, postId, new PublisherError(r.code, r.message, r.message, false));
  // 1131: move the ref on only from the one this job read. If another job got there first (a revived duplicate
  // poll, say), this one stops: writing its older answer back could make a second carousel parent and post twice.
  const moved = await db.postTarget.updateMany({ where: { id: targetId, uploadRef: fromRef }, data: { uploadRef: r.ref } });
  if (!moved.count) return;
  if (poll >= MAX_STATUS_POLLS) return failTarget(targetId, postId, new PublisherError("PLATFORM_DOWN", "Processing timed out", `Still processing after ${poll} checks.`, false));
  await enqueue("SOCIAL_STATUS_CHECK", { ...data, poll: poll + 1 }, { delayMs: Math.min(1000 * 1.4 ** poll, 30_000) });
}

async function socialPublish(data: JobPayloads["SOCIAL_PUBLISH"]) {
  const loaded = await load("SOCIAL_PUBLISH", data);
  if (!loaded) return;
  const { t, ctx, publisher } = loaded;
  if (t.platformStatus === "failed" && t.errorCode === "CANCELED") return;
  if (t.platformStatus === "published") return; // a stale or duplicate job: it's already out, never post it twice
  if (!t.uploadRef) return failTarget(t.id, t.postId, new PublisherError("UNKNOWN", "Missing upload", "SOCIAL_PUBLISH ran without an upload reference.", false));
  // R1513 review: asked already and still processing, and this job is not the retry of its own failed ask. Then another
  // job owns the row (a copy queued twice, or one the sweeper revived while the first waited in Redis): it or its status
  // checks settle it, and a dead owner's row gets a status check from the sweeper. Asking again could post twice.
  if (t.publishRequestedAt && t.platformStatus === "processing" && !data.reask) return;
  const uploadRef = t.uploadRef;
  const go = async (waited: boolean) => {
    // Last point a Stop can win. After this the platform is asked to go public, which can't be taken back.
    if (!(await advance(t.id, t.postId, "processing", { retryAt: null }))) return;
    const asked = t.publishRequestedAt ?? new Date();
    // R1506: Telegram sends the file itself in this call (up to 2 minutes), and a slow platform can take a while.
    const stopBeat = beatWhile(t.id, "processing");
    // This job owns the ask when it is a retry of its own, was asked before it loaded, or its claim below lands.
    let owner = !!data.reask || !!t.publishRequestedAt;
    try {
      if (waited) await freshen(ctx, t.socialAccountId);
      if (await reconciled(t, ctx, publisher)) return;
      if (!t.publishRequestedAt) {
        // R1513 review: claim the ask. A duplicate job (queued twice, or revived by the sweeper) read the same empty
        // publishRequestedAt; only the one whose write lands asks the platform, the other leaves the row to it.
        const claim = await db.postTarget.updateMany({ where: { id: t.id, platformStatus: "processing", publishRequestedAt: null }, data: { publishRequestedAt: asked } });
        if (!claim.count) return;
        owner = true;
      }
      const r = await publisher.publish(ctx, uploadRef);
      await applyRemote(t.id, t.postId, r, data, 0, uploadRef, ctx.format === "text");
    } catch (e) {
      stopBeat();
      const pe = asPublisherError(e);
      if (pe.code === "DUPLICATE" && publisher.findExisting) {
        // R1425: words alone can match an older post of the creator's, so a text post only looks from its own request on.
        const since = ctx.format === "text" ? new Date(asked.getTime() - 120_000) : new Date(Date.now() - 24 * 3600_000);
        const hit = await publisher.findExisting(ctx, { since, uploadRef: t.uploadRef }).catch(() => null);
        if (hit && !(await heldElsewhere(t.id, t.platform, hit.platformPostId))) return setTarget(t.id, t.postId, "published", { platformPostId: hit.platformPostId, platformUrl: hit.url ?? null, publishedAt: new Date(), errorCode: null, errorMessage: null });
      }
      if (!owner) {
        // Failed before it claimed the ask. If another job asked meanwhile, the row is that job's: leave it alone.
        const now = await db.postTarget.findUnique({ where: { id: t.id }, select: { publishRequestedAt: true } }).catch(() => null);
        if (now?.publishRequestedAt) return;
      }
      // Only the owner's retry may ask again (after reconciling); see the copy check above.
      await handleFailure("SOCIAL_PUBLISH", owner ? { ...data, reask: true } : data, t.id, t.postId, t.attempts, pe);
    } finally {
      stopBeat();
    }
  };
  if (!gated(t, "publish", ctx.format)) return go(false);
  // R1513: Telegram's files and Bluesky's photos go up in this call, so it waits for a send slot first. Never asked, it
  // waits as "uploading": a Stop still wins and a restart sends it again. Asked before (a retry), it may be out, so it
  // stays "processing". Either way the beat keeps the row fresh, so the sweeper leaves a waiting job alone.
  const waitAs = t.publishRequestedAt ? "processing" : "uploading";
  if (waitAs === "processing") {
    if (!(await advance(t.id, t.postId, waitAs))) return;
  } else {
    // A duplicate loaded before another job claimed the ask must never move an asked (maybe live) row back to "uploading".
    const moved = await db.postTarget.updateMany({ where: { id: t.id, platformStatus: { notIn: ["failed", "published"] }, publishRequestedAt: null }, data: { platformStatus: "uploading" } });
    if (!moved.count) return;
    await syncPost(t.postId);
  }
  const stopWait = beatWhile(t.id, waitAs);
  try {
    await withSendSlot(async () => {
      stopWait();
      if (!(await canceled(t.id))) await go(true);
    }, `${t.platform} publish`);
  } finally {
    stopWait();
  }
}

/**
 * If a previous attempt may already have gone live (we asked to publish, then lost the answer), look for the
 * post on the platform before asking again. Returns true when the target was settled from what we found.
 */
async function reconciled(
  t: { id: string; postId: string; platform: string; uploadRef: string | null; publishRequestedAt: Date | null },
  ctx: PublishContext,
  publisher: { findExisting?: NonNullable<import("../social/types").SocialPublisher["findExisting"]> },
) {
  if (!t.publishRequestedAt || !publisher.findExisting) return false;
  const hit = await publisher.findExisting(ctx, { since: new Date(t.publishRequestedAt.getTime() - 120_000), uploadRef: t.uploadRef });
  if (!hit || (await heldElsewhere(t.id, t.platform, hit.platformPostId))) return false;
  await setTarget(t.id, t.postId, "published", { platformPostId: hit.platformPostId, platformUrl: hit.url ?? null, publishedAt: new Date(), errorCode: null, errorMessage: null });
  return true;
}

/**
 * R1425: a lookup by words can find a post another Outlly destination already holds (the same words sent twice to
 * one account). That post is the other one's, so it never settles this one.
 */
async function heldElsewhere(targetId: string, platform: string, platformPostId: string) {
  // Only this studio's own targets count: another studio's row with the same id says nothing about this account's post.
  const own = await db.postTarget.findUnique({ where: { id: targetId }, select: { post: { select: { userId: true } } } });
  if (!own) return false;
  return !!(await db.postTarget.findFirst({ where: { platform, platformPostId, id: { not: targetId }, post: { userId: own.post.userId } }, select: { id: true } }));
}

/** Status-check backoff: 3 s growing to 30 s, at least the platform's wait. Without Redis no timer outlives
 *  HOLD_RETRY_MS (a longer one is dropped when the function freezes), so the wait is capped there. */
export function statusDelay(poll: number, retryAfter?: number) {
  const ms = Math.max(Math.min(3000 * 1.5 ** poll, 30_000), Math.min(retryAfter ?? 0, 10 * 60_000));
  return usingRedis() ? ms : Math.min(ms, HOLD_RETRY_MS);
}

async function socialStatus(data: JobPayloads["SOCIAL_STATUS_CHECK"]) {
  const loaded = await load("SOCIAL_STATUS_CHECK", data);
  if (!loaded) return;
  const { t, ctx, publisher } = loaded;
  if (!t.uploadRef || t.platformStatus === "published") return;
  const stopBeat = beatWhile(t.id, "processing");
  try {
    const r = await publisher.getStatus(ctx, t.uploadRef);
    await applyRemote(t.id, t.postId, r, data, data.poll, t.uploadRef, ctx.format === "text");
  } catch (e) {
    stopBeat();
    if (e instanceof PublisherError && e.retryable && data.poll < MAX_STATUS_POLLS) {
      const delayMs = statusDelay(data.poll, e.retryAfterMs);
      // R1506: with Redis a platform's Retry-After can hold the next poll for minutes; date the row past it.
      await db.postTarget.updateMany({ where: { id: t.id, platformStatus: "processing" }, data: { updatedAt: holdRow(delayMs) } }).catch(() => {});
      return void (await enqueue("SOCIAL_STATUS_CHECK", { ...data, poll: data.poll + 1 }, { delayMs }));
    }
    await failTarget(t.id, t.postId, e);
  } finally {
    stopBeat();
  }
}

/* ---------------- scheduling ---------------- */

async function scheduledPost({ postId }: { postId: string }) {
  // Approval gate: skip the run and leave the post scheduled, so it goes out as soon as a reviewer approves
  // (the sweeper re-checks on every pass) instead of failing in the creator's face at midnight.
  const pending = await db.post.findUnique({ where: { id: postId }, select: { id: true, requireApproval: true, status: true } });
  if (!pending) return;
  // Maintenance no longer holds posts (10-13): members keep posting while it is on, and every account that
  // exists joined before it began (nobody can sign up during maintenance).
  if (pending.status === "scheduled" && !(await isApproved(pending))) {
    console.warn(`[SCHEDULED_POST] ${postId} skipped: waiting for approval.`);
    return;
  }
  // Atomic claim: only one worker/sweeper wins, so a post can never double-publish.
  const claimed = await db.post.updateMany({
    where: { id: postId, status: "scheduled", scheduledAt: { lte: new Date(Date.now() + 1000) } },
    data: { status: "publishing" },
  });
  if (claimed.count !== 1) return;
  const targets = await db.postTarget.findMany({ where: { postId, platformStatus: "pending" } });
  // R1478: nothing left to send (every destination removed, stopped or already live): settle it now, not "publishing" forever.
  if (!targets.length) return void (await syncPost(postId));
  // R1619 (switch latePolicy): hours past its time, it is held back instead of going out late.
  const late = (await reliabilityOn("latePolicy")) ? await lateBy(postId) : 0;
  if (late > LATE_GRACE_MS) {
    const mins = Math.round(late / 60_000);
    const when = mins >= 120 ? `${Math.round(mins / 60)} hours` : `${mins} minutes`;
    for (const t of targets)
      await failTarget(t.id, postId, new PublisherError("MISSED_SLOT", "Missed its time", `It was due ${when} ago and couldn't start in time, so Outlly held it back instead of posting it late. Nothing went out. Pick a new time or send it now.`, false));
    return void (await syncPost(postId));
  }
  for (const t of targets) {
    if (!isPlatform(t.platform)) continue;
    await db.postTarget.update({ where: { id: t.id }, data: { platformStatus: "queued" } });
    // Scheduled runs rehearse "realistically" for practice accounts; real accounts ignore simulation entirely.
    await enqueue("SOCIAL_UPLOAD", { targetId: t.id, platform: t.platform, simulate: "realistic" }, { jobId: `up-${t.id}-${Date.now()}` });
  }
}

/**
 * R1619: how late a scheduled post is starting, in ms (0 when on time or not scheduled). A post that needed approval
 * counts from the approval, since waiting for a teammate is not the server being late.
 */
export async function lateBy(postId: string, now = Date.now()) {
  const p = await db.post.findUnique({ where: { id: postId }, select: { scheduledAt: true, requireApproval: true } });
  if (!p?.scheduledAt) return 0;
  let from = p.scheduledAt.getTime();
  if (p.requireApproval) {
    const ok = await db.reviewRequest.findFirst({ where: { postId, status: "approved" }, orderBy: { decidedAt: "desc" }, select: { decidedAt: true } });
    if (ok?.decidedAt) from = Math.max(from, ok.decidedAt.getTime());
  }
  return Math.max(0, now - from);
}

/** Safety net for scheduled posts (survives restarts, lost timers, and missed delayed jobs). */
export async function sweepDuePosts(now = Date.now()) {
  // R1619: oldest first, so a backlog after downtime starts with the posts that have waited longest.
  const due = await db.post.findMany({ where: { status: "scheduled", scheduledAt: { lte: new Date(now) } }, select: { id: true }, orderBy: { scheduledAt: "asc" }, take: 50 });
  // Bucketed per minute like the other sweeps: with Redis a finished job keeps its id (removeOnComplete), so a
  // fixed id was dropped forever after the first run. A post that bowed out that run (waiting for approval)
  // would then never be handed back. The claim inside scheduledPost is what stops a double publish, not the id.
  const dueBucket = Math.floor(now / 60_000);
  for (const p of due) await enqueue("SCHEDULED_POST", { postId: p.id }, { jobId: `sched-${p.id}-${dueBucket}` });
  const expiring = await db.socialAccount.findMany({
    where: { status: "connected", tokenExpiresAt: { lte: new Date(now + REFRESH_WINDOW_MS) } },
    select: { id: true },
    take: 50,
  });
  // Bucketed per 10 minutes: one refresh attempt per window however often the sweep runs, and (with Redis,
  // which remembers finished job ids) a fixed id would have blocked every refresh after the first.
  const bucket = Math.floor(now / (10 * 60_000));
  for (const a of expiring) await enqueue("TOKEN_REFRESH", { accountId: a.id }, { jobId: `refresh-${a.id}-${bucket}` });
}

/**
 * Hand lost work back to the queue. On a serverless host without Redis a job is a timer inside one function
 * invocation; if that invocation ends early the target sits where it was. Three places it can sit:
 *  - "queued": the SOCIAL_UPLOAD job never ran. Requeue it (socialUpload refuses to upload twice).
 *  - "uploading": the job died mid-transfer. Restart it (a resumable session ref is kept and reused); after
 *    MAX_UPLOAD_RESTARTS restarts the target fails, so it can't loop forever.
 *  - "processing": the publish or status loop was lost. Before the publish call (no publishRequestedAt) the
 *    publish is re-run; after it, only the status is checked (never a second publish); after
 *    PROCESSING_GIVE_UP_MS it fails with "processing timed out" and the creator can retry.
 * Stop only works up to "uploading" and Retry only from "failed", so before this a stuck target said
 * "Sending..." forever. Each claim is a conditional update on updatedAt, so several sweepers running at once
 * act once, and job ids are bucketed by minute.
 */
export async function requeueStuckTargets(olderThanMs = QUEUED_STALE_MS, now = Date.now()) {
  const minute = Math.floor(now / 60_000);
  let requeued = 0;
  const queued = await db.postTarget.findMany({
    // R1619: a long retry waits for its retryAt even if something touched the row meanwhile (an edit moves updatedAt).
    where: { platformStatus: "queued", updatedAt: { lte: new Date(now - olderThanMs) }, OR: [{ retryAt: null }, { retryAt: { lte: new Date(now) } }] },
    select: { id: true, platform: true, updatedAt: true },
    take: 50,
  });
  for (const t of queued) {
    if (!isPlatform(t.platform)) continue;
    // Claim it (1028 review): parked retries make this branch routine, and two sweepers must not both send it.
    const won = await db.postTarget.updateMany({ where: { id: t.id, platformStatus: "queued", updatedAt: t.updatedAt }, data: { updatedAt: new Date(now) } });
    if (!won.count) continue;
    await enqueue("SOCIAL_UPLOAD", { targetId: t.id, platform: t.platform, simulate: "realistic" }, { jobId: `requeue-${t.id}-${minute}` });
    requeued++;
  }

  const uploading = await db.postTarget.findMany({
    where: { platformStatus: "uploading", updatedAt: { lte: new Date(now - STUCK_UPLOAD_MS) } },
    select: { id: true, postId: true, platform: true, restarts: true, updatedAt: true },
    take: 50,
  });
  for (const t of uploading) {
    if (!isPlatform(t.platform)) continue;
    // R1619: a restart is counted on its own, so it never spends one of the quick retries.
    const won = await db.postTarget.updateMany({ where: { id: t.id, platformStatus: "uploading", updatedAt: t.updatedAt }, data: { restarts: { increment: 1 }, updatedAt: new Date(now) } });
    if (!won.count) continue;
    if (t.restarts + 1 > MAX_UPLOAD_RESTARTS) {
      await failTarget(t.id, t.postId, new PublisherError("PLATFORM_DOWN", "Upload kept stopping", `The upload to ${t.platform} stopped ${t.restarts + 1} times before finishing.`, false));
      continue;
    }
    await logAttempt(t.id, "restarted", { step: "upload", message: "The upload stopped part way (the server restarted) and was started again." });
    await enqueue("SOCIAL_UPLOAD", { targetId: t.id, platform: t.platform, simulate: "realistic" }, { jobId: `requeue-up-${t.id}-${minute}` });
    requeued++;
  }

  const processing = await db.postTarget.findMany({
    where: { platformStatus: "processing", updatedAt: { lte: new Date(now - STUCK_PROCESSING_MS) } },
    select: { id: true, postId: true, platform: true, updatedAt: true, publishRequestedAt: true, restarts: true },
    take: 50,
  });
  for (const t of processing) {
    if (!isPlatform(t.platform)) continue;
    // R1619: a publish lost before the ask is re-run, which counts as a restart (bounded like an upload's). A lost
    // status loop after the ask only checks, never asks again, and is bounded by PROCESSING_GIVE_UP_MS instead.
    const rerun = !t.publishRequestedAt;
    const won = await db.postTarget.updateMany({ where: { id: t.id, platformStatus: "processing", updatedAt: t.updatedAt }, data: { updatedAt: new Date(now), ...(rerun ? { restarts: { increment: 1 } } : {}) } });
    if (!won.count) continue;
    if (rerun && t.restarts + 1 > MAX_UPLOAD_RESTARTS) {
      await failTarget(t.id, t.postId, new PublisherError("PLATFORM_DOWN", "Publishing kept stopping", `The publish to ${t.platform} stopped ${t.restarts + 1} times before it reached the platform. Nothing went out.`, false));
      continue;
    }
    if (rerun) await logAttempt(t.id, "restarted", { step: "publish", message: "The publish stopped before it reached the platform (the server restarted) and was started again." });
    if (t.publishRequestedAt && now - t.publishRequestedAt.getTime() > PROCESSING_GIVE_UP_MS) {
      await failTarget(t.id, t.postId, new PublisherError("PLATFORM_DOWN", "Processing timed out", `${t.platform} hadn't confirmed the post ${Math.round((now - t.publishRequestedAt.getTime()) / 60_000)} minutes after we asked it to publish.`, false));
      continue;
    }
    const data = { targetId: t.id, platform: t.platform, simulate: "realistic" as const };
    if (t.publishRequestedAt) await enqueue("SOCIAL_STATUS_CHECK", { ...data, poll: 0 }, { jobId: `requeue-st-${t.id}-${minute}` });
    else await enqueue("SOCIAL_PUBLISH", data, { jobId: `requeue-pub-${t.id}-${minute}` });
    requeued++;
  }
  // A bad post must not cost the rest of the sweep (cron cleanups, reminders, webhooks run after this).
  await recoverStuckPosts(now).catch((e) => console.error("[sweep] stuck posts", e));
  return requeued;
}

/**
 * R1478: the post itself stuck "publishing". scheduledPost and launchPost claim the post before they queue its
 * destinations, so a restart in between left it "publishing" with destinations still "pending" (or untouched), which
 * none of the target sweeps above look at. Once nothing is in flight for STUCK_POST_MS:
 *  - pending destinations of a post whose time has passed: the post goes back to "scheduled" and sweepDuePosts
 *    relaunches it. Once per booked time (a Setting row remembers it), so a post that keeps dying can't loop.
 *    Pending destinations were never sent (publishRequestedAt is cleared whenever one becomes pending), and
 *    scheduledPost only sends pending ones, so nothing already live goes out twice.
 *  - pending destinations otherwise (a send-now that died, or a relaunch that died again): they fail with a plain
 *    reason, so the creator sees it and can send again.
 *  - nothing pending: the post is settled from its destinations.
 * The claim is a conditional update on updatedAt, so parallel sweepers act once.
 */
export async function recoverStuckPosts(now = Date.now()) {
  const idle = { status: "publishing", targets: { none: { platformStatus: { in: IN_FLIGHT } } } };
  const posts = await db.post.findMany({
    where: { ...idle, updatedAt: { lte: new Date(now - STUCK_POST_MS) } },
    select: { id: true, updatedAt: true, scheduledAt: true, targets: { where: { platformStatus: "pending" }, select: { id: true, platform: true } } },
    take: 25,
  });
  let recovered = 0;
  for (const p of posts) {
    // One post that throws (a settle, a notice, the Setting write) is logged and the rest still get recovered.
    try {
      if (await recoverStuckPost(p, idle, now)) recovered++;
    } catch (e) {
      console.error(`[sweep] stuck post ${p.id}`, e);
    }
  }
  return recovered;
}

type StuckPost = { id: string; updatedAt: Date; scheduledAt: Date | null; targets: { id: string; platform: string }[] };
async function recoverStuckPost(p: StuckPost, idle: { status: string; targets: { none: { platformStatus: { in: string[] } } } }, now: number) {
  const won = await db.post.updateMany({ where: { id: p.id, ...idle, updatedAt: p.updatedAt }, data: { updatedAt: new Date(now) } });
  if (!won.count) return false;
  if (!p.targets.length) {
    await syncPost(p.id);
    return true;
  }
  const due = !!p.scheduledAt && p.scheduledAt.getTime() <= now;
  const mark = `relaunch:${p.id}`;
  const at = p.scheduledAt?.toISOString() ?? "";
  const before = due ? await db.setting.findUnique({ where: { key: mark } }) : null;
  if (due && before?.value !== at) {
    await db.setting.upsert({ where: { key: mark }, create: { key: mark, value: at }, update: { value: at } });
    await db.post.updateMany({ where: { id: p.id, ...idle }, data: { status: "scheduled" } });
    console.warn(`[SWEEP] post ${p.id} was stuck publishing; handed back to the scheduler.`);
    return true;
  }
  for (const t of p.targets) {
    const name = isPlatform(t.platform) ? PLATFORM_META[t.platform].name : "this account";
    await failTarget(t.id, p.id, new PublisherError("UNKNOWN", "It didn't start sending", `The send to ${name} stopped before it began. Nothing went out; send it again.`, false));
  }
  await syncPost(p.id);
  return true;
}

/** Sweeper-driven refresh, ahead of expiry. Shares the single-flight refresh with every other caller. */
async function tokenRefresh({ accountId }: { accountId: string }) {
  const a = await db.socialAccount.findUnique({ where: { id: accountId } });
  if (!a || a.status !== "connected" || !isPlatform(a.platform)) return;
  // R1426/R1427: a switched-off platform is left alone, so a refusal can't mark the account needs_reconnect.
  if (!(await credentialPlatformUsable(a.platform, a.userId))) return;
  // A permanent refusal marks the account needs_reconnect inside freshAccount; a transient one waits for the next window.
  await freshAccount(a, REFRESH_WINDOW_MS).catch((e) => console.warn("[TOKEN_REFRESH]", a.id, asPublisherError(e).code));
}

/** A direct upload (browser straight to the bucket) still "uploading" this long was abandoned. */
export const STALE_DIRECT_UPLOAD_MS = 24 * 3600_000;
/** Younger than this, a direct upload is left alone entirely (bytes may still be moving). */
const DIRECT_UPLOAD_GRACE_MS = 15 * 60_000;

/**
 * Cleans up direct uploads that never called /api/media/direct/complete (1031g audit). On the Supabase
 * driver the signed upload can't pin a byte size, so a client could reserve a small file, push a huge
 * one and simply never call complete, leaving it in the bucket for good. Each sweep, an "uploading" row
 * whose object is already bigger than what was reserved, or that is older than STALE_DIRECT_UPLOAD_MS (a day,
 * so even a slow resumed upload is finished), becomes "failed" and only then loses its object. Bounded to 100 rows per call so the sweeper stays fast.
 * R1193: a multipart upload's parts sit in the bucket, not at the key, until it is completed. Its UploadSession
 * holds the upload id, so the sweep aborts it too (the bucket's own 7-day lifecycle rule is the backstop).
 */
export async function sweepDirectUploads(now = Date.now()) {
  const rows = await db.media.findMany({
    where: { status: "uploading", createdAt: { lte: new Date(now - DIRECT_UPLOAD_GRACE_MS) } },
    select: { id: true, storageKey: true, size: true, sizeBytes: true, createdAt: true },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  let removed = 0;
  for (const m of rows) {
    const stale = m.createdAt.getTime() <= now - STALE_DIRECT_UPLOAD_MS;
    if (!stale) {
      const st = await storage.stat(m.storageKey).catch(() => null);
      if (!st || st.size <= mediaBytes(m)) continue;
    }
    // Claim the row first: if /complete already moved it on, the bytes are in use and must stay.
    const r = await db.media.updateMany({ where: { id: m.id, status: "uploading" }, data: { status: "failed" } });
    if (r.count !== 1) continue;
    const s = await db.uploadSession.findUnique({ where: { mediaId: m.id }, select: { id: true, uploadId: true } }).catch(() => null);
    if (s) {
      if (storage.multipart) await storage.multipart.abort(m.storageKey, s.uploadId).catch(() => {});
      await db.uploadSession.update({ where: { id: s.id }, data: { status: "aborted" } }).catch(() => {});
    }
    await storage.remove(m.storageKey).catch(() => {});
    removed++;
  }
  await sweepOrphanSessions(now);
  await pruneUploadTelemetry(now);
  return removed;
}

/** R1596: upload telemetry is kept UPLOAD_TELEMETRY_KEEP_DAYS, a bounded batch per sweep. */
export const UPLOAD_TELEMETRY_KEEP_DAYS = 90;
async function pruneUploadTelemetry(now: number) {
  const cutoff = new Date(now - UPLOAD_TELEMETRY_KEEP_DAYS * 86_400_000);
  const old = await db.uploadTelemetry.findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take: 1000 }).catch(() => []);
  if (old.length) await db.uploadTelemetry.deleteMany({ where: { id: { in: old.map((r) => r.id) } } }).catch(() => {});
}

/**
 * R1596: a session left open after its Media moved on (a cancel, or a complete that died before closing it).
 * A failed Media still has parts in the bucket, so its upload is aborted; a processing or ready one was stitched already.
 */
async function sweepOrphanSessions(now: number) {
  const open = await db.uploadSession.findMany({
    where: {
      status: { in: ["uploading", "finalizing"] },
      updatedAt: { lte: new Date(now - DIRECT_UPLOAD_GRACE_MS) },
      media: { status: { not: "uploading" } },
    },
    select: { id: true, uploadId: true, objectKey: true, media: { select: { status: true } } },
    orderBy: { updatedAt: "asc" },
    take: 100,
  }).catch(() => []);
  for (const s of open) {
    const stitched = s.media.status === "processing" || s.media.status === "ready";
    const r = await db.uploadSession.updateMany({ where: { id: s.id, status: { in: ["uploading", "finalizing"] } }, data: { status: stitched ? "completed" : "aborted" } }).catch(() => ({ count: 0 }));
    if (r.count !== 1 || stitched) continue;
    if (storage.multipart) await storage.multipart.abort(s.objectKey, s.uploadId).catch(() => {});
  }
}
