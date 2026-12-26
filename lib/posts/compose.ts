import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { launchSchema, savePostSchema } from "../validation";
import { cancelTargets, launchPost, ownedMedia, ownedPost, postView } from "../services";
import { reachableMedia } from "../media/reach";
import { appSendsCredentialPlatforms, CREDENTIAL_PLATFORMS_APP_VERSION, isCredentialPlatform, supportsFirstComment, PLATFORM_META } from "../domain";
import { checkNamedAccounts, pinTargets } from "../profiles";
import { matchRows, namedAccounts, planDestinations } from "./destinations-core";
import { copyChanged } from "../collab-core";
import { recordEdit } from "../collab";
import { realUserId, type SessionUser } from "../auth";
import { track } from "../analytics/activity";
import { DOC_WHERE, FORMAT_LABEL, isImageMime, isPdfMime, supportsFormat, takesFirstComment, TEXT_WHERE, type PostFormat } from "../formats";
import { DRAFT_CONFLICT_MESSAGE, draftConflict, serverDraft, StaleDraftError } from "./conflicts";
import { lineageAfterCreate } from "../intelligence/lineage";
import { attachClipToPost } from "../clipper/publish";
import { assertPostSchedulable, assertPostSendable } from "./guard-server";
import { withScheduleLock } from "../schedule/calendar-server";
import { assertReady, assertRevision } from "./readiness-server";
import { releaseXPost } from "../billing/entitlements";
import { releasePostSlot } from "./delete";
import { noticeScheduleChange } from "../notify-events";
import { assertPlatformsOpen } from "../social/switch";
import { bookNextSlot } from "../slots-server";
import { mergeOptions, storeOptions } from "../target-options";
import { formatTakesThread, storeThread, supportsThread } from "../thread-parts";
import { assertDocumentsOpen, featureOn } from "../release3";
import type { SimulationMode } from "../social/types";
import { ORIGINAL_GONE } from "../storage/posted-core";

/*
 * R1424: the composer's save, launch and unschedule, moved out of app/api/posts so the studio's routes and the public
 * API (app/api/v1) run the very same code: one set of rules for plan limits, X allowance, caption limits and reach.
 */

export type SaveOptions = {
  /** The Outlly app making the save (lib/native-client.ts). Only the studio route passes it; v1 and MCP send whole lists. */
  native?: { version: string } | null;
  /** Tests only: stands in for CREDENTIAL_PLATFORMS_APP_VERSION. */
  credentialSince?: string | null;
};

/** Create or update a draft. Content is saved; nothing is sent until launch. */
export async function savePost(user: SessionUser, raw: unknown, opts: SaveOptions = {}) {
  const body = savePostSchema.parse(raw);
  // An app older than Bluesky and Telegram sends only the destinations it knows: its save of an existing post leaves
  // those targets (row, words, account) as they are instead of reading their absence as "removed".
  const since = opts.credentialSince === undefined ? CREDENTIAL_PLATFORMS_APP_VERSION : opts.credentialSince;
  const keepsCredential = !!opts.native && !appSendsCredentialPlatforms(opts.native.version, since);
  await assertPlatformsOpen(user.id, body.targets.map((t) => t.platform));
  const threadsOpen = body.targets.some((t) => t.thread?.length) ? await featureOn("threadChains") : true;
  // Phase 2: a device syncing a draft it made offline sends the same clientKey every try. The first one creates it;
  // a retry (its answer lost, maybe with words typed since) saves into that draft and says so with deduped.
  const twinOf = () => (!body.postId && body.clientKey ? db.post.findFirst({ where: { userId: user.id, clientKey: body.clientKey }, select: { id: true } }) : Promise.resolve(null));
  const save = async (postId: string | undefined, deduped: boolean) => {
    let changed = true;
    const existing = postId ? await ownedPost(user.id, postId) : null;
    const sent = new Set(body.targets.map((t) => t.platform));
    const kept = existing && keepsCredential ? existing.targets.filter((t) => isCredentialPlatform(t.platform) && !sent.has(t.platform)).map((t) => t.platform) : [];
    // What the save is compared with: the stored post without the targets it can't see, so they are never an edit or a conflict.
    const seen = existing && kept.length ? { ...existing, targets: existing.targets.filter((t) => !kept.includes(t.platform)) } : existing;
    // Phase 2: an edit made on an older copy than the one stored, that would overwrite a different change, waits for the creator.
    // R1446: while Threads threads are paused, a sent thread is left out (the stored one stays as it is).
    const edit = withStoredOptions(body, threadsOpen);
    const theirs = existing ? draftConflict(seen!, edit, body.baseUpdatedAt, { replaceTargets: true }) : null;
    if (theirs) throw new HttpError(409, DRAFT_CONFLICT_MESSAGE, "draft_conflict", { server: theirs });
    // 1131: what the post is. Not sent keeps the saved format (older clients only ever send video).
    const format: PostFormat = body.format ?? ((existing?.format as PostFormat | undefined) ?? "video");
    // R1425: a text post is words only. savePostSchema already holds an explicit "text" to that; this covers a save
    // that leaves the format out on a post saved as text.
    if (format === "text" && (body.mediaId || body.items?.length)) throw new HttpError(400, "A text post has no files. Make it a photo or video post to add one.");
    if (format !== "text" && !body.mediaId) throw new HttpError(400, format === "document" ? "Add a PDF first." : "Add a photo or video first.");
    // R1445: LinkedIn documents are behind the Release 3 switch, and made on the web only (the app can't show a PDF yet).
    if (format === "document") {
      await assertDocumentsOpen();
      if (opts.native) throw new HttpError(409, "Document posts are made on outlly.com for now.", "WEB_ONLY");
    }
    const mediaId = format === "text" ? null : body.mediaId!;
    const main = mediaId ? await ownedMedia(user.id, mediaId) : null;
    // R1536: a video whose original was removed after it was posted is a thumbnail only; a draft can't take it.
    const goneBefore = new Set([existing?.mediaId, ...(existing?.items ?? []).map((i) => i.mediaId)]);
    if (main?.originalGoneAt && (!existing || existing.status === "draft" || !goneBefore.has(main.id))) throw new HttpError(409, ORIGINAL_GONE, "original_gone");
    const items =
      format === "video" || format === "text"
        ? []
        : format === "document"
          ? [{ mediaId: mediaId!, altText: null }]
          : (body.items ?? existing?.items?.map((i) => ({ mediaId: i.mediaId, altText: i.altText })) ?? []);
    if (format === "text") {
      const off = body.targets.find((t) => !supportsFormat(t.platform, format));
      if (off) throw new HttpError(400, `${PLATFORM_META[off.platform].name} needs a photo or a video. ${TEXT_WHERE}`, "FORMAT_UNSUPPORTED");
    } else if (format !== "video") {
      // R1373: and within this person's reach, the same lock as the main file (ownedMedia above).
      const owned = await reachableMedia(user.id, await db.media.findMany({ where: { userId: user.id, id: { in: items.map((i) => i.mediaId) } }, select: { id: true, mimeType: true, workspaceKey: true, uploadedById: true, originalGoneAt: true } }));
      if (owned.length !== items.length) throw new HttpError(404, "We couldn't find one of those photos or videos.");
      if (owned.some((m) => m.originalGoneAt && (!existing || existing.status === "draft" || !goneBefore.has(m.id)))) throw new HttpError(409, ORIGINAL_GONE, "original_gone");
      if (!items.length || items[0].mediaId !== body.mediaId) throw new HttpError(400, "The first slide has to be the post's main photo or video.");
      if (format === "photo" && !isImageMime(main!.mimeType)) throw new HttpError(400, "A photo post needs an image.");
      if (format === "document" && !isPdfMime(main!.mimeType)) throw new HttpError(400, "A document post needs a PDF.");
      if (format !== "document" && owned.some((m) => isPdfMime(m.mimeType))) throw new HttpError(400, "That's a PDF. Post it as a document.");
      const off = body.targets.find((t) => !supportsFormat(t.platform, format));
      if (off && format === "document") throw new HttpError(400, `${PLATFORM_META[off.platform].name} can't take a document. ${DOC_WHERE} Switch it off for this post.`, "FORMAT_UNSUPPORTED");
      if (off) throw new HttpError(400, `${PLATFORM_META[off.platform].name} can't take a ${FORMAT_LABEL[format].toLowerCase()} from Outlly yet. Switch it off for this post.`, "FORMAT_UNSUPPORTED");
    } else if (isImageMime(main!.mimeType)) throw new HttpError(400, "That's a photo. Post it as a photo, carousel or Story.");
    else if (isPdfMime(main!.mimeType)) throw new HttpError(400, "That's a PDF. Post it as a document.");
    const itemsBefore = JSON.stringify((existing?.items ?? []).map((i) => [i.mediaId, i.altText ?? ""]));
    const itemsAfter = JSON.stringify(items.map((i) => [i.mediaId, i.altText ?? ""]));
    // 1037: each destination is tied to the account it goes out on (active profile, or a member's own accounts).
    // R1492: a platform that names its accounts gets one destination per account, each checked as this person's own;
    // a one-account save (older clients, the Android app) goes through pinTargets exactly as before.
    const stored = seen?.targets ?? [];
    const legacy = edit.targets.filter((t) => !namedAccounts(edit.targets.filter((x) => x.platform === t.platform)));
    const pins = await pinTargets(user, legacy, Object.fromEntries(stored.map((t) => [t.platform, t.socialAccountId])));
    const plan = planDestinations(edit.targets, stored, pins, (p) => PLATFORM_META[p as keyof typeof PLATFORM_META]?.name ?? p);
    if ("error" in plan) throw new HttpError(400, plan.error);
    await checkNamedAccounts(user, plan.wants.filter((w) => !w.legacy && !w.rowId && w.accountId).map((w) => ({ platform: w.platform, accountId: w.accountId! })), new Set(stored.flatMap((t) => (t.socialAccountId ? [t.socialAccountId] : []))));
    const rows = matchRows(plan.wants, stored, pins);
    if (existing) {
      if (["publishing", "published"].includes(existing.status)) throw new HttpError(409, "This one has already gone out.");
      changed = copyChanged(seen!, edit, { replaceTargets: true }) || existing.format !== format || itemsBefore !== itemsAfter;
    } else {
      postId = (await db.post.create({ data: { userId: user.id, mediaId, title: body.title, story: body.story, storyMeta: body.storyMeta, hook: body.hook, format, clientKey: body.clientKey ?? null } })).id;
    }
    const id = postId!;
    try {
      await db.$transaction(async (tx) => {
        if (existing) {
          // With a base, the write only lands on the copy that was checked above: a save from another device in
          // between makes it a conflict instead of a silent overwrite.
          const n = await tx.post.updateMany({ where: { id, ...(body.baseUpdatedAt ? { updatedAt: existing.updatedAt } : {}) }, data: { mediaId, title: body.title, story: body.story, storyMeta: body.storyMeta, hook: body.hook, format } });
          if (!n.count) throw new StaleDraftError();
        }
        if (!existing || itemsBefore !== itemsAfter) {
          await tx.postMedia.deleteMany({ where: { postId: id } });
          for (const [position, it] of items.entries()) await tx.postMedia.create({ data: { postId: id, mediaId: it.mediaId, position, altText: it.altText?.trim() || null } });
        }
        // R1492: a destination no longer wanted goes first (switched off, or an account taken off this post), so an
        // account moving between rows never meets itself. Rows of the platforms an older app can't see are never touched,
        // and neither is one already live or being finished by its platform: it keeps its link, numbers and take-down.
        if (rows.deletes.length) await tx.postTarget.deleteMany({ where: { postId: id, id: { in: rows.deletes }, platform: { notIn: kept }, platformStatus: { notIn: ["published", "processing"] } } });
        // R1438: options left out (older apps, bulk, CSV, the public API) keep what is stored.
        // The entries are edit.targets (the sent copy, options and thread already as their column values).
        const dataOf = (t: { platform: string; title?: string | null; caption?: string | null; description?: string | null; hashtags?: string | null; firstComment?: string | null; options?: string | null; thread?: string | null }) => ({ title: t.title ?? null, caption: t.caption ?? null, description: t.description ?? null, hashtags: t.hashtags ?? null, firstComment: supportsFirstComment(t.platform) && takesFirstComment(format) ? (t.firstComment?.trim() || null) : null, ...(t.options !== undefined ? { options: t.options } : {}), ...(t.thread !== undefined ? { thread: formatTakesThread(format) ? t.thread : null } : {}) });
        for (const u of rows.updates) await tx.postTarget.update({ where: { id: u.rowId }, data: { ...dataOf(u.entry), ...(u.socialAccountId ? { socialAccountId: u.socialAccountId } : {}) } });
        for (const c of rows.creates) await tx.postTarget.create({ data: { postId: id, platform: c.platform, ...dataOf(c.entry), ...(c.socialAccountId ? { socialAccountId: c.socialAccountId } : {}) } });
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
    const clash = (e as { code?: string }).code === "P2002";
    // Two tries of the same sync raced: the unique (userId, clientKey) let one in, the other saves into it.
    const again = !twin && clash ? await twinOf() : null;
    if (again) return save(again.id, true);
    // R1492: two saves of one post added the same account at once; the unique (postId, socialAccountId) let one in.
    // Saving again finds its row and writes onto it, so nothing is lost and the account is still there once.
    if (clash && (twin?.id ?? body.postId)) return save(twin?.id ?? body.postId, !!twin);
    throw e;
  }
}

/** R1438: each sent options object as its column value, so a compare and a write see the same thing. */
function withStoredOptions<B extends { targets: { platform: string; options?: Record<string, unknown> | null; thread?: string[] | null; firstComment?: string | null }[] }>(body: B, threads = true) {
  return {
    ...body,
    targets: body.targets.map((t) => ({
      ...t,
      options: t.options === undefined ? undefined : storeOptions(t.platform, t.options),
      // R1446: and the thread as its column value (Threads only; null clears it), or left out to keep the stored one.
      thread: t.thread === undefined || !threads ? undefined : supportsThread(t.platform) ? storeThread(t.thread, t.firstComment) : null,
    })),
  };
}

/**
 * R1438 (public API): change destinations' options only, merged key by key onto the stored ones; null resets them,
 * left out keeps them. The post's updatedAt moves, so a device holding an older copy sees a conflict, not an overwrite.
 */
export async function setTargetOptions(user: SessionUser, postId: string, sent: { platform: string; options?: Record<string, unknown> | null }[]) {
  const post = await ownedPost(user.id, postId);
  if (["publishing", "published"].includes(post.status)) throw new HttpError(409, "This one has already gone out.");
  const writes: { id: string; options: string | null }[] = [];
  for (const t of sent) {
    if (t.options === undefined) continue;
    // R1492: every account the platform goes to takes the same options.
    const rows = post.targets.filter((r) => r.platform === t.platform);
    if (!rows.length) throw new HttpError(400, `This post doesn't go to ${PLATFORM_META[t.platform as keyof typeof PLATFORM_META]?.name ?? t.platform}.`);
    for (const row of rows) writes.push({ id: row.id, options: t.options === null ? null : mergeOptions(t.platform, row.options, t.options) });
  }
  if (!writes.length) return;
  await db.$transaction([...writes.map((w) => db.postTarget.update({ where: { id: w.id }, data: { options: w.options } })), db.post.update({ where: { id: post.id }, data: { updatedAt: new Date() } })]);
  await recordEdit(user, post); // R1520: changed options are a new version; an earlier approval no longer clears it
}

/** Send now or book a time. The plan's post slot is taken inside launchPost, before the atomic claim (see holdPostSlot). */
export async function schedulePost(user: SessionUser, postId: string, raw: unknown, simulate: SimulationMode) {
  const body = launchSchema.parse(raw);
  // R1571: a launch from the app's fix flow names the version it checked. It goes only on that version, and only when
  // the full readiness check (accounts, tokens, permissions, words, media, time) still finds nothing in the way. When
  // the app couldn't reach that check first it asks for it here instead (check), so Publish never skips it.
  // Every launch, named or not, still gets launchPost's own approval, platform and connection checks.
  if (body.revision) await assertRevision(user.id, postId, body.revision);
  if (body.revision || body.check) await assertReady(user.id, postId, body.mode, body.mode === "schedule" && body.scheduledAt && !body.queue ? new Date(body.scheduledAt) : null);
  // R1431: a queued booking picks (or re-picks) its slot on the server, so two at once never share one.
  if (body.mode === "schedule" && body.queue) {
    const queue = await bookNextSlot(user, postId, { prefer: body.scheduledAt ? new Date(body.scheduledAt) : null, simulate });
    track("post_scheduled", realUserId(user), { kind: "queue" });
    return { post: await postView(await ownedPost(user.id, postId)), queue };
  }
  // Phase 2: booking a time is refused up front for a double booking (409) or a platform rule (422).
  // A failed or partly-sent post sent again goes through here too: launchPost only resends what isn't live.
  // R1589: a booked time is checked (the creator's posting limit too) and written under the workspace's scheduling lock.
  if (body.mode === "schedule" && body.scheduledAt) {
    const at = new Date(body.scheduledAt);
    await withScheduleLock(user.id, async () => {
      await assertPostSchedulable(user.id, postId, at, undefined, { allowConflicts: body.allowConflicts, tz: user.timezone });
      await launchPost(user.id, postId, "schedule", at, simulate);
    });
    track("post_scheduled", realUserId(user), { kind: body.mode });
    return { post: await postView(await ownedPost(user.id, postId)) };
  }
  // R1408: sending now gets the format and text rules for photo, carousel and Story too.
  if (body.mode === "now") await assertPostSendable(user.id, postId);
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
