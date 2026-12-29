import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { updatePostSchema } from "@/lib/validation";
import { launchPost, ownedPost, postView } from "@/lib/services";
import { rebookPost } from "@/lib/schedule/rebook";
import { supportsFirstComment } from "@/lib/domain";
import { deletePost } from "@/lib/posts/delete";
import { pinTargets } from "@/lib/profiles";
import { copyChanged } from "@/lib/collab-core";
import { recordEdit } from "@/lib/collab";
import { noticeScheduleChange } from "@/lib/notify-events";
import { DRAFT_CONFLICT_MESSAGE, draftConflict, serverDraft, StaleDraftError } from "@/lib/posts/conflicts";
import { assertPostSchedulable } from "@/lib/posts/guard-server";
import { deleteDraftWithMedia } from "@/lib/storage/lifecycle";
import { track } from "@/lib/analytics/activity";
import { realUserId } from "@/lib/auth";
import { mergeOptions } from "@/lib/target-options";
import { featureOn } from "@/lib/release3";
import { formatTakesThread, storeThread, supportsThread } from "@/lib/thread-parts";
import { withScheduleLock } from "@/lib/schedule/calendar-server";
import type { SessionUser } from "@/lib/auth";
import type { z } from "zod";

export const dynamic = "force-dynamic";

export const GET = route(async (_req, { user, params }) => json({ post: await postView(await ownedPost(user.id, params.id)) }), { limit: [600, 60_000] });

export const PATCH = route(async (req, { user, params }) => {
  const post = await ownedPost(user.id, params.id);
  const body = updatePostSchema.parse(await req.json());
  // R1589: a new time is checked and written under the workspace's scheduling lock, on the post as it is then, so a
  // batch or the Agent booking the same day at the same moment can't both pass the posting-limit check.
  return body.scheduledAt ? withScheduleLock(user.id, async () => patchPost(user, await ownedPost(user.id, params.id), body)) : patchPost(user, post, body);
});

async function patchPost(user: SessionUser, post: Awaited<ReturnType<typeof ownedPost>>, body: z.infer<typeof updatePostSchema>) {
  if (["publishing", "published"].includes(post.status)) throw new HttpError(409, "This one has already gone out.");
  // R1425: a text post is its words; clearing them would leave a place with an empty post.
  if (post.format === "text" && body.targets?.some((t) => typeof t.caption === "string" && !t.caption.trim())) throw new HttpError(400, "Write something for the post.");
  // R1438: options sent are merged onto the stored ones key by key; a target that leaves them out keeps them.
  const stored = new Map(post.targets.map((t) => [t.platform, t.options]));
  const firsts = new Map(post.targets.map((t) => [t.platform, t.firstComment]));
  // R1446: a thread is stored as its column value (Threads only; null clears it). While threads are paused a sent one is left out.
  const threadsOpen = body.targets?.some((t) => t.thread?.length) ? await featureOn("threadChains") : true;
  const threadOf = (t: { platform: string; thread?: string[] | null; firstComment?: string | null }) =>
    t.thread === undefined || !threadsOpen ? undefined : supportsThread(t.platform) && formatTakesThread(post.format) ? storeThread(t.thread, t.firstComment !== undefined ? t.firstComment : firsts.get(t.platform)) : null;
  // R1492: a PATCH changes words and options on every account of a platform; which accounts get it is the save's job (POST).
  const targets = body.targets?.map(({ accountIds: _ids, ...t }) => ({ ...t, options: t.options === undefined ? undefined : t.options === null ? null : mergeOptions(t.platform, stored.get(t.platform), t.options), thread: threadOf(t) }));
  const edit = { title: body.title, story: body.story, hook: body.hook, targets };
  // Phase 2: an edit made on an older copy than the one stored, that would overwrite a different change, changes nothing.
  const theirs = draftConflict(post, edit, body.baseUpdatedAt);
  if (theirs) throw new HttpError(409, DRAFT_CONFLICT_MESSAGE, "draft_conflict", { server: theirs });
  const at = body.scheduledAt ? new Date(body.scheduledAt) : null;
  if (at) {
    if (at.getTime() < Date.now() + 60_000) throw new HttpError(400, "Pick a time at least a minute from now.");
    // Phase 2: same media on the same account within 10 minutes (409), or a platform rule it would break (422).
    // R1589: the posting limit is for bookings. A draft keeping a time (the composer's autosave) books nothing.
    await assertPostSchedulable(user.id, post.id, at, body.targets, { allowConflicts: body.allowConflicts || post.status === "draft", tz: user.timezone });
    // A failed or partly-sent post booked again is a launch, and editors can't launch (1037): refused before anything is written.
    if (post.status !== "draft" && post.status !== "scheduled" && user.role === "editor") throw new HttpError(403, "Editors can't publish. Send a review link, or ask the owner or a manager to launch it.", "ROLE");
  }
  // R1520: approval is the owner's and managers' call. An editor switching it off would publish their own edit unapproved.
  if (body.requireApproval === false && post.requireApproval && user.role === "editor") throw new HttpError(403, "Editors can't turn approval off. Ask the owner or a manager.", "ROLE");
  const changed = copyChanged(post, edit);
  // A named account re-pins a platform's one destination; a platform going to several accounts keeps them (R1492).
  const single = (p: string) => post.targets.filter((t) => t.platform === p).length <= 1;
  const named = (body.targets ?? []).filter((t) => t.accountId && single(t.platform));
  const pins = named.length ? await pinTargets(user, named, {}) : {};
  // R1209 A1: Your Story's mode and boxes travel with the words, so an autosave keeps both captions.
  const words = body.title !== undefined || body.story !== undefined || body.storyMeta !== undefined || body.hook !== undefined;
  // Phase 2: the words go first and, with a base, only onto the copy checked above. A save from another device
  // in between makes this a conflict (nothing written) instead of a silent overwrite.
  try {
    await db.$transaction(async (tx) => {
      if (words || (body.baseUpdatedAt && body.targets?.length)) {
        const n = await tx.post.updateMany({ where: { id: post.id, ...(body.baseUpdatedAt ? { updatedAt: post.updatedAt } : {}) }, data: words ? { title: body.title, story: body.story, storyMeta: body.storyMeta, hook: body.hook } : { updatedAt: new Date() } });
        if (!n.count) throw new StaleDraftError();
        // R1601: the parts of one batch item split by place share its working title and story (each keeps its own
        // place's words), so renaming one renames the item instead of leaving the parts looking unrelated.
        if (post.splitGroup && (body.title !== undefined || body.story !== undefined))
          await tx.post.updateMany({ where: { userId: post.userId, splitGroup: post.splitGroup, id: { not: post.id }, status: { in: ["draft", "scheduled"] } }, data: { title: body.title, story: body.story } });
      }
      for (const t of targets ?? []) {
        await tx.postTarget.updateMany({
          where: { postId: post.id, platform: t.platform },
          data: {
            ...(pins[t.platform] ? { socialAccountId: pins[t.platform] } : {}),
            title: t.title ?? undefined,
            caption: t.caption ?? undefined,
            description: t.description ?? undefined,
            hashtags: t.hashtags ?? undefined,
            ...(t.firstComment !== undefined && supportsFirstComment(t.platform) ? { firstComment: t.firstComment?.trim() || null } : {}),
            ...(t.options !== undefined ? { options: t.options } : {}),
            ...(t.thread !== undefined ? { thread: t.thread } : {}),
          },
        });
      }
    }, { timeout: 15_000 });
  } catch (e) {
    if (e instanceof StaleDraftError) throw new HttpError(409, DRAFT_CONFLICT_MESSAGE, "draft_conflict", { server: serverDraft(await ownedPost(user.id, post.id)) });
    throw e;
  }
  if (body.requireApproval !== undefined) await db.post.update({ where: { id: post.id }, data: { requireApproval: body.requireApproval } });
  if (at) {
    if (post.status === "draft" || post.status === "scheduled") {
      // R1619 W10: a conditional write, so a post that started sending since it was read keeps its time.
      const moved = await rebookPost({ ownerId: post.userId, postId: post.id, status: post.status, from: post.scheduledAt, to: at });
      if (!moved && post.scheduledAt?.getTime() !== at.getTime()) throw new HttpError(409, "The time was not moved: this post changed while it was saving. Your other changes were saved. Refresh to see it.", "post_changed");
      // 1118: a team member moved the owner's scheduled post. The owner moving their own stays quiet.
      if (post.status === "scheduled" && user.actor && post.scheduledAt?.getTime() !== at.getTime()) await noticeScheduleChange(post, user.actor.name, at, user.timezone);
    } else {
      // A failed or partly-sent post is being booked again: that is a launch, so it goes through launchPost
      // (connections, approval and the plan's post slot), never a bare status write.
      await launchPost(user.id, post.id, "schedule", at, "realistic");
    }
  }
  if (changed) await recordEdit(user, post);
  const view = await postView(await ownedPost(user.id, post.id));
  return json({ post: view, updatedAt: view.updatedAt });
}

/**
 * Remove from the studio (1089: lib/posts/delete.ts). With ?platforms=1 the live copies are deleted on every
 * platform that allows it first; if any of those fails, nothing is removed from the studio. Anything not yet
 * sent is stopped before the post goes, so a scheduled job can't publish it afterwards.
 * R1209: ?media=delete (Start Over "Delete", Storage Manager) also deletes the draft's cover and the media no
 * other post uses, bucket first; ?media=keep (the default) leaves the files. Both answer freedBytes and refunded.
 */
export const DELETE = route(
  async (req, { user, params }) => {
    const q = new URL(req.url).searchParams;
    const media = q.get("media") ?? "keep";
    if (media !== "keep" && media !== "delete") throw new HttpError(400, "media must be keep or delete.", "BAD_REQUEST");
    if (media === "delete") {
      const out = await deleteDraftWithMedia(user, params.id);
      track("content_deleted", realUserId(user), { kind: "media" });
      return json(out);
    }
    try {
      const appOnly = q.get("appOnly");
      const out = await deletePost(user, params.id, { platforms: q.get("platforms") === "1", appOnlyAck: appOnly === "ack" || appOnly === "verify", verify: appOnly === "verify" });
      track("content_deleted", realUserId(user));
      return json({ ...out, freedBytes: 0, refunded: false });
    } catch (e) {
      // The sheet shows what changed (some platforms may have said yes before one said no).
      if (e instanceof HttpError && e.code === "REMOVE_FAILED") {
        const post = await db.post.findFirst({ where: { id: params.id, userId: user.id }, include: { targets: true, media: true, reviews: { orderBy: { createdAt: "desc" } } } });
        throw new HttpError(409, e.message, e.code, { ...(e.extra ?? {}), ...(post ? { post: await postView(post) } : {}) });
      }
      throw e;
    }
  },
  { limit: [30, 60_000] },
);
