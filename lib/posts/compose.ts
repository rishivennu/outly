import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { launchSchema, savePostSchema } from "../validation";
import { cancelTargets, launchPost, ownedMedia, ownedPost, postView } from "../services";
import { reachableMedia } from "../media/reach";
import { keepPlatforms } from "../../app/api/posts/targets";
import { supportsFirstComment, PLATFORM_META } from "../domain";
import { pinTargets } from "../profiles";
import { copyChanged } from "../collab-core";
import { recordEdit } from "../collab";
import { realUserId, type SessionUser } from "../auth";
import { track } from "../analytics/activity";
import { FORMAT_LABEL, isImageMime, supportsFormat, takesFirstComment, type PostFormat } from "../formats";
import { DRAFT_CONFLICT_MESSAGE, draftConflict, serverDraft, StaleDraftError } from "./conflicts";
import { lineageAfterCreate } from "../intelligence/lineage";
import { attachClipToPost } from "../clipper/publish";
import { assertPostSchedulable, assertPostSendable } from "./guard-server";
import { releaseXPost } from "../billing/entitlements";
import { releasePostSlot } from "./delete";
import { noticeScheduleChange } from "../notify-events";
import type { SimulationMode } from "../social/types";

/*
 * R1424: the composer's save, launch and unschedule, moved out of app/api/posts so the studio's routes and the public
 * API (app/api/v1) run the very same code: one set of rules for plan limits, X allowance, caption limits and reach.
 */

/** Create or update a draft. Content is saved; nothing is sent until launch. */
export async function savePost(user: SessionUser, raw: unknown) {
  const body = savePostSchema.parse(raw);
  // Phase 2: a device syncing a draft it made offline sends the same clientKey every try. The first one creates it;
  // a retry (its answer lost, maybe with words typed since) saves into that draft and says so with deduped.
  const twinOf = () => (!body.postId && body.clientKey ? db.post.findFirst({ where: { userId: user.id, clientKey: body.clientKey }, select: { id: true } }) : Promise.resolve(null));
  const save = async (postId: string | undefined, deduped: boolean) => {
    const main = await ownedMedia(user.id, body.mediaId);
    let changed = true;
    const existing = postId ? await ownedPost(user.id, postId) : null;
    // Phase 2: an edit made on an older copy than the one stored, that would overwrite a different change, waits for the creator.
    const theirs = existing ? draftConflict(existing, body, body.baseUpdatedAt, { replaceTargets: true }) : null;
    if (theirs) throw new HttpError(409, DRAFT_CONFLICT_MESSAGE, "draft_conflict", { server: theirs });
    // 1131: what the post is. Not sent keeps the saved format (older clients only ever send video).
    const format: PostFormat = body.format ?? ((existing?.format as PostFormat | undefined) ?? "video");
    const items = format === "video" ? [] : (body.items ?? existing?.items?.map((i) => ({ mediaId: i.mediaId, altText: i.altText })) ?? []);
    if (format !== "video") {
      // R1373: and within this person's reach, the same lock as the main file (ownedMedia above).
      const owned = await reachableMedia(user.id, await db.media.findMany({ where: { userId: user.id, id: { in: items.map((i) => i.mediaId) } }, select: { id: true, mimeType: true, workspaceKey: true, uploadedById: true } }));
      if (owned.length !== items.length) throw new HttpError(404, "We couldn't find one of those photos or videos.");
      if (!items.length || items[0].mediaId !== body.mediaId) throw new HttpError(400, "The first slide has to be the post's main photo or video.");
      if (format === "photo" && !isImageMime(main.mimeType)) throw new HttpError(400, "A photo post needs an image.");
      const off = body.targets.find((t) => !supportsFormat(t.platform, format));
      if (off) throw new HttpError(400, `${PLATFORM_META[off.platform].name} can't take a ${FORMAT_LABEL[format].toLowerCase()} from Outlly yet. Switch it off for this post.`, "FORMAT_UNSUPPORTED");
    } else if (isImageMime(main.mimeType)) throw new HttpError(400, "That's a photo. Post it as a photo, carousel or Story.");
    const itemsBefore = JSON.stringify((existing?.items ?? []).map((i) => [i.mediaId, i.altText ?? ""]));
    const itemsAfter = JSON.stringify(items.map((i) => [i.mediaId, i.altText ?? ""]));
    // 1037: each destination is tied to the account it goes out on (active profile, or a member's own accounts)
    const pins = await pinTargets(user, body.targets, Object.fromEntries((existing?.targets ?? []).map((t) => [t.platform, t.socialAccountId])));
    if (existing) {
      if (["publishing", "published"].includes(existing.status)) throw new HttpError(409, "This one has already gone out.");
      changed = copyChanged(existing, body, { replaceTargets: true }) || existing.format !== format || itemsBefore !== itemsAfter;
    } else {
      postId = (await db.post.create({ data: { userId: user.id, mediaId: body.mediaId, title: body.title, story: body.story, storyMeta: body.storyMeta, hook: body.hook, format, clientKey: body.clientKey ?? null } })).id;
    }
    const id = postId!;
    try {
      await db.$transaction(async (tx) => {
        if (existing) {
          // With a base, the write only lands on the copy that was checked above: a save from another device in
          // between makes it a conflict instead of a silent overwrite.
          const n = await tx.post.updateMany({ where: { id, ...(body.baseUpdatedAt ? { updatedAt: existing.updatedAt } : {}) }, data: { mediaId: body.mediaId, title: body.title, story: body.story, storyMeta: body.storyMeta, hook: body.hook, format } });
          if (!n.count) throw new StaleDraftError();
        }
        if (!existing || itemsBefore !== itemsAfter) {
          await tx.postMedia.deleteMany({ where: { postId: id } });
          for (const [position, it] of items.entries()) await tx.postMedia.create({ data: { postId: id, mediaId: it.mediaId, position, altText: it.altText?.trim() || null } });
        }
        await tx.postTarget.deleteMany({ where: { postId: id, platform: { notIn: keepPlatforms(body.targets) } } });
        for (const t of body.targets) {
          const data = { title: t.title ?? null, caption: t.caption ?? null, description: t.description ?? null, hashtags: t.hashtags ?? null, firstComment: supportsFirstComment(t.platform) && takesFirstComment(format) ? (t.firstComment?.trim() || null) : null };
          const pin = pins[t.platform] ? { socialAccountId: pins[t.platform] } : {};
          await tx.postTarget.upsert({ where: { postId_platform: { postId: id, platform: t.platform } }, create: { postId: id, platform: t.platform, ...data, ...pin }, update: { ...data, ...pin } });
        }
      }, { timeout: 15_000 });
    } catch (e) {
      if (e instanceof StaleDraftError) throw new HttpError(409, DRAFT_CONFLICT_MESSAGE, "draft_conflict", { server: serverDraft(await ownedPost(user.id, id)) });
      throw e;
    }
    // R1323: a post started from a Shorts Clipper clip is linked back to it first (quiet: a bad, foreign, unrendered or
    // swapped-video clip is a no-op), and only a real link makes the item's origin "clipper".
    const fromClip = !existing && !!body.clipId && (await attachClipToPost(user.id, body.clipId, id).then((r) => r.ok).catch((e) => (console.warn("[clipper] attach_failed", e instanceof Error ? e.message : e), false)));
    // R1234: only a draft this call created gets its Content Memory item (a clientKey twin or an update already has one).
    if (!existing) await lineageAfterCreate(user.id, id, { adaptedFromPostId: body.adaptedFromPostId, recommendationId: body.recommendationId }, fromClip ? { origin: "clipper" } : {});
    if (changed) await recordEdit(user, { id });
    if (!existing) track("content_created", realUserId(user), { format });
    else if (changed) track("draft_created", realUserId(user), { format });
    return { post: await postView(await ownedPost(user.id, id)), ...(deduped ? { deduped: true } : {}) };
  };
  const twin = await twinOf();
  try {
    return await save(twin?.id ?? body.postId, !!twin);
  } catch (e) {
    // Two tries of the same sync raced: the unique (userId, clientKey) let one in, the other saves into it.
    const again = !twin && (e as { code?: string }).code === "P2002" ? await twinOf() : null;
    if (again) return save(again.id, true);
    throw e;
  }
}

/** Send now or book a time. The plan's post slot is taken inside launchPost, before the atomic claim (see holdPostSlot). */
export async function schedulePost(user: SessionUser, postId: string, raw: unknown, simulate: SimulationMode) {
  const body = launchSchema.parse(raw);
  // Phase 2: booking a time is refused up front for a double booking (409) or a platform rule (422).
  // A failed or partly-sent post sent again goes through here too: launchPost only resends what isn't live.
  if (body.mode === "schedule" && body.scheduledAt) await assertPostSchedulable(user.id, postId, new Date(body.scheduledAt));
  // R1408: sending now gets the format and text rules for photo, carousel and Story too.
  else if (body.mode === "now") await assertPostSendable(user.id, postId);
  await launchPost(user.id, postId, body.mode, body.scheduledAt ? new Date(body.scheduledAt) : null, simulate);
  track("post_scheduled", realUserId(user), { kind: body.mode });
  return { post: await postView(await ownedPost(user.id, postId)) };
}

/**
 * Sending now: stop every destination that hasn't reached its platform yet; the rest keep going.
 * Booked for later (Phase 2): take it off the schedule. It goes back to a draft (or stays "partial" when part of
 * it is already live), the waiting job bows out because the post is no longer "scheduled", and the plan's slot
 * and X allowance held for it are given back when nothing of it went out.
 */
export async function unschedulePost(user: SessionUser, postId: string) {
  const post = await ownedPost(user.id, postId);
  if (post.status === "scheduled") {
    const live = post.targets.some((t) => t.platformStatus === "published");
    // Conditional, so a worker that claimed it a moment ago wins and the creator gets the Stop path instead.
    const off = await db.post.updateMany({ where: { id: post.id, userId: user.id, status: "scheduled" }, data: { status: live ? "partial" : "draft", scheduledAt: null } });
    if (off.count === 1) {
      for (const t of post.targets) if (t.platform === "x" && t.platformStatus !== "published") await releaseXPost(t.id);
      if (!live) await releasePostSlot(user.id, post.id, new Date(), { booked: true }).catch((e) => console.error("[unschedule] slot", e));
      if (user.actor) await noticeScheduleChange(post, user.actor.name, null, user.timezone);
      return { post: await postView(await ownedPost(user.id, post.id)), stopped: 0, unscheduled: true };
    }
  }
  const stopped = await cancelTargets(user.id, postId);
  return { post: await postView(await ownedPost(user.id, postId)), stopped };
}
