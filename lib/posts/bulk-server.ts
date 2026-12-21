import { fmtHandle } from "@/lib/handle";
import "server-only";
import type { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { FORMAT_LABEL, isImageMime, isPdfMime, supportsFormat, TEXT_WHERE } from "../formats";
import { PLATFORM_META, type Platform } from "../domain";
import type { BulkFormat, bulkScheduleSchema } from "../validation";
import { accountForTarget, connectedAccounts, launchPost, ownedMedia, ownedPost, postView, type PostView } from "../services";
import { postUsage } from "../billing/entitlements";
import { getBestTimes } from "../schedule/best-time-server";
import { spreadSlots } from "../schedule/spread";
import { BULK_MAX, BULK_POSTS_MAX, accountRounds, bulkTargets, newBatchId } from "./bulk";
import { requestScope } from "../profiles";
import { inScope, pickAccount } from "../profiles-core";
import { bookingIssues, throwGuard } from "./guard-server";
import { lineageAfterCreate } from "../intelligence/lineage";
import { assertPlatformsOpen } from "../social/switch";
import { BULK_UNCERTAIN } from "./bulk-submit";

/** Suggested times for a batch: best hours, spread over the days ahead, clear of what is already booked. */
export async function planBatch(userId: string, platforms: Platform[], count: number, tz: string) {
  const n = Math.min(BULK_MAX, Math.max(1, Math.floor(count) || 1));
  const [best, booked, usage] = await Promise.all([
    getBestTimes(userId, platforms, tz),
    db.post.findMany({ where: { userId, status: "scheduled", scheduledAt: { gte: new Date() } }, select: { scheduledAt: true }, take: 300 }),
    postUsage(userId),
  ]);
  const slots = spreadSlots({ count: n, peakHours: best.peakHours, tz, taken: booked.map((b) => b.scheduledAt!) });
  return { slots, peakHours: best.peakHours, source: best.source, reason: best.reason, left: Number.isFinite(usage.left) ? usage.left : null, planName: usage.planName, period: usage.postPeriod };
}

/** How a batch names its posts in messages ("Photo 2: ..."). */
const NOUN: Record<BulkFormat, string> = { video: "Video", photo: "Photo", text: "Post" };

/**
 * Book a batch. Everything that can be checked up front is (connections, plan, ownership, times), so a batch
 * either books whole or not at all for those reasons. A post that still trips on launch stays a draft and is
 * reported by index; the rest go ahead. A batch is one kind of post: videos (the default), single photos, or
 * text posts, each held to the same format rules as one post made in Create.
 */
export async function bookBatch(userId: string, body: z.infer<typeof bulkScheduleSchema>, actor: { role?: string | null } = {}) {
  // Scheduling a batch IS publishing, so the same rule as /api/posts/[id]/launch applies (1037): editors can't.
  if (actor.role === "editor") throw new HttpError(403, "Editors can't publish. Send a review link, or ask the owner or a manager to launch it.", "ROLE");
  const accounts = await connectedAccounts(userId);
  // 1037: named accounts become rounds (one post per video per round). Without them it's the old behaviour:
  // one post per video to each platform's default account.
  let rounds: { platform: Platform; accountId: string | null }[][];
  const scope = await requestScope(userId);
  if (body.accountIds?.length) {
    const picked = body.accountIds.map((id) => accounts.all.find((a) => a.id === id));
    const bad = picked.findIndex((a) => !a || !inScope(scope, a.id));
    if (bad >= 0) throw new HttpError(403, "One of those accounts isn't one you can post to here.", "ROLE");
    const off = picked.find((a) => a!.status !== "connected");
    if (off) throw new HttpError(409, `${fmtHandle(off.username)} on ${PLATFORM_META[off.platform as Platform]?.name ?? off.platform} needs reconnecting first.`, "NOT_CONNECTED");
    rounds = accountRounds(picked.map((a) => ({ id: a!.id, platform: a!.platform as Platform }))).map((r) => r.map((a) => ({ platform: a.platform, accountId: a.id })));
  } else {
    const platforms = [...new Set(body.platforms)];
    // A member limited to some accounts is checked against theirs (launch pins the same one through pickAccount).
    const missing = platforms.find((p) => (scope ? pickAccount(p, null, accounts.all, scope) : accounts.get(p))?.status !== "connected");
    if (missing) throw new HttpError(409, `${PLATFORM_META[missing].name} needs you to connect it first.`, "NOT_CONNECTED");
    rounds = [platforms.map((platform) => ({ platform, accountId: null }))];
  }
  const format: BulkFormat = body.format ?? "video";
  const noun = NOUN[format];
  // A photo or text batch only goes where that kind of post can (no YouTube or TikTok; text not to Instagram).
  const wrongPlace = rounds.flat().find((r) => !supportsFormat(r.platform, format));
  if (wrongPlace) {
    const name = PLATFORM_META[wrongPlace.platform].name;
    throw new HttpError(400, format === "text" ? `${name} needs a photo or a video. ${TEXT_WHERE}` : `${name} can't take a ${FORMAT_LABEL[format].toLowerCase()} from Outlly yet. Switch it off for this batch.`, "FORMAT_UNSUPPORTED");
  }
  await assertPlatformsOpen(userId, rounds.flat().map((r) => r.platform));
  const total = body.items.length * rounds.length;
  if (total > BULK_POSTS_MAX) throw new HttpError(400, `That's ${total} posts in one go (${body.items.length} x ${rounds.length} accounts). A batch is up to ${BULK_POSTS_MAX}: pick fewer accounts or split the videos.`);
  // R1558: every post of the booking carries the batch, so Calendar and Content can find and manage it together.
  const batchId = body.batch?.id ?? newBatchId();
  const batchName = body.batch?.name?.trim() || null;

  const usage = await postUsage(userId);
  const per = usage.postPeriod === "week" ? "this week" : "this month";
  if (Number.isFinite(usage.left) && usage.left < total)
    throw new HttpError(
      402,
      usage.left === 0
        ? `You've used all ${usage.postLimit} posts on ${usage.planName} ${per}. Upgrade to post more, or ${usage.postPeriod === "week" ? "wait until Monday" : "wait until the 1st"}.`
        : `${usage.planName} has ${usage.left} post${usage.left === 1 ? "" : "s"} left ${per} and this batch is ${total}. Pick fewer, or upgrade to post more.`,
      "PLAN_LIMIT",
      { feature: "posts", upgrade: "/billing" },
    );

  const soon = Date.now() + 60_000;
  body.items.forEach((it, i) => {
    if (new Date(it.scheduledAt).getTime() < soon) throw new HttpError(400, `${noun} ${i + 1}: pick a time at least a minute from now.`);
  });
  const owned = await Promise.all(
    body.items.map(async (it, i) => {
      if (format === "text") return null;
      if (!it.mediaId) throw new HttpError(400, `${noun} ${i + 1}: add the ${noun.toLowerCase()} first.`);
      return ownedMedia(userId, it.mediaId).catch((e) => {
        throw e instanceof HttpError && e.status === 404 && format === "photo" ? new HttpError(404, `We couldn't find photo ${i + 1}.`) : e;
      });
    }),
  );
  owned.forEach((m, i) => {
    if (!m) return;
    // 1131: a video batch is videos. A photo here would become a video post that fails at upload.
    if (format === "video" && isImageMime(m.mimeType)) throw new HttpError(400, `Video ${i + 1} is a photo. Post photos as a photo batch, or from Create as a carousel or Story.`);
    if (format === "photo" && isPdfMime(m.mimeType)) throw new HttpError(400, `Photo ${i + 1} is a PDF. Post it from Create, as a LinkedIn document.`);
    if (format === "photo" && !isImageMime(m.mimeType)) throw new HttpError(400, `Photo ${i + 1} is a video. Videos go in a video batch.`);
  });
  const exact = format !== "video";

  // Phase 2: the same booking checks as one post (same media on the same account within 10 minutes, platform
  // rules, Instagram's publishing cap counting the rest of the batch), before anything is created.
  const batch: { accountId: string; at: Date }[] = [];
  // R1425: same words near a post already booked on that account: worth a look, never a block.
  const warnings: { index: number; message: string }[] = [];
  for (const [index, it] of body.items.entries()) {
    const at = new Date(it.scheduledAt);
    const media = owned[index];
    for (const round of rounds) {
      const copy = bulkTargets(it, round.map((r) => r.platform), { exact });
      const targets = round.map((r, i) => ({ ...copy[i], platform: r.platform, account: accountForTarget({ platform: r.platform, socialAccountId: r.accountId }, accounts.all, scope) }));
      const r = await bookingIssues({ userId, postId: null, mediaId: it.mediaId ?? null, media, format, ...(format === "photo" && media ? { slides: [media] } : {}), at, targets, alsoBooked: batch });
      throwGuard(r, `${noun} ${index + 1}: `);
      for (const w of r.warnings) if (!warnings.some((x) => x.index === index && x.message === w.message)) warnings.push({ index, message: w.message });
      for (const t of targets) if (t.account) batch.push({ accountId: t.account.id, at });
    }
  }

  const posts: PostView[] = [];
  const failed: { index: number; postId: string; message: string }[] = [];
  // From here on posts are being written: whatever goes wrong may leave part of the batch booked, so it is never
  // answered as a plain refusal (a 4xx the planner reads as "nothing was booked").
  try {
    for (const [index, it] of body.items.entries()) {
      for (const round of rounds) {
        const pin = new Map(round.map((r) => [r.platform, r.accountId]));
        const mediaId = format === "text" ? null : it.mediaId!;
        const post = await db.post.create({
          data: {
            userId,
            mediaId,
            format,
            title: it.title?.trim() || null,
            batchId,
            batchName,
            // R1557: what the assistant saw in the video, so the post opens in Create with its story, as one made there.
            ...(format === "video" && it.story?.trim() ? { story: it.story.trim() } : {}),
            targets: { create: bulkTargets(it, round.map((r) => r.platform), { exact }).map((t) => ({ ...t, socialAccountId: pin.get(t.platform) ?? null })) },
            // 1131: a photo post's one slide is its main image, as Create saves it.
            ...(format === "photo" ? { items: { create: [{ mediaId: mediaId!, position: 0 }] } } : {}),
          },
        });
        // R1234: every booked post gets its Content Memory item.
        await lineageAfterCreate(userId, post.id);
        try {
          await launchPost(userId, post.id, "schedule", new Date(it.scheduledAt), "realistic");
        } catch (e) {
          failed.push({ index, postId: post.id, message: e instanceof HttpError ? e.message : "Something got in the way. It's saved as a draft." });
        }
        posts.push(await postView(await ownedPost(userId, post.id)));
      }
    }
  } catch (e) {
    console.error("[bulk] after first write", e instanceof Error ? e.message : e);
    throw new HttpError(500, "Part of this batch may already be booked. Check the Calendar before booking any of it again.", BULK_UNCERTAIN);
  }
  return { posts, failed, warnings, batchId };
}
