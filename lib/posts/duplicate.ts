import "server-only";
import { db } from "../db";
import { ownedPost, postView } from "../services";
import { lineageAfterCreate } from "../intelligence/lineage";
import { assertPlatformsOpen } from "../social/switch";
import { assertDocumentsOpen } from "../release3";
import { HttpError } from "../http";
import { ORIGINAL_GONE } from "../storage/posted-core";

/**
 * "Duplicate" from the post sheet: a fresh draft of the same video, ready to edit. The copy keeps everything
 * that decides where it goes and what goes with it: the account each destination is tied to (1037, so a copy
 * never jumps to another brand's default account), the first comment, the platform options (R1438), and the approval gate (a copy of a post
 * that needed a teammate's yes still needs one). The cover image is deliberately not copied: the file belongs
 * to the post that uploaded it and is deleted with it.
 */
export async function duplicatePost(userId: string, postId: string) {
  const src = await ownedPost(userId, postId);
  await assertPlatformsOpen(userId, src.targets.map((t) => t.platform));
  // R1445: no new document drafts while LinkedIn document posts are switched off.
  if (src.format === "document") await assertDocumentsOpen();
  const copy = await copyPost(userId, src, { title: src.title ? `${src.title} (copy)` : null });
  return postView(await ownedPost(userId, copy.id));
}

type Source = Awaited<ReturnType<typeof ownedPost>>;

/**
 * The draft a duplicate (and, R1447, an automatic repeat) is made of. `only` keeps just those destinations (target
 * ids); the caller has already checked the switches. Media rows are shared, not copied: a file is never deleted while
 * any post still holds it.
 */
export async function copyPost(userId: string, src: Source, opts: { title: string | null; only?: string[] }) {
  // R1536: a video whose original was removed after it was posted can't be copied into a new draft.
  const files = [src.media, ...src.items.map((i) => i.media)];
  if (files.some((m) => m?.originalGoneAt)) throw new HttpError(409, ORIGINAL_GONE, "original_gone");
  const targets = opts.only ? src.targets.filter((t) => opts.only!.includes(t.id)) : src.targets;
  const copy = await db.post.create({
    data: {
      userId,
      mediaId: src.mediaId,
      title: opts.title,
      story: src.story,
      storyMeta: src.storyMeta,
      hook: src.hook,
      requireApproval: src.requireApproval,
      format: src.format,
      items: { create: src.items.map((i) => ({ mediaId: i.mediaId, position: i.position, altText: i.altText })) },
      targets: {
        create: targets.map((t) => ({
          platform: t.platform,
          socialAccountId: t.socialAccountId,
          title: t.title,
          caption: t.caption,
          description: t.description,
          hashtags: t.hashtags,
          firstComment: t.firstComment,
          thread: t.thread,
          options: t.options,
        })),
      },
    },
  });
  // R1536: a posted video on its way out through Trash comes back, now that a draft holds it again.
  await (await import("../storage/lifecycle")).takeBackFromTrash(files.map((m) => m?.id)).catch((e) => console.error("[duplicate] take back", e));
  // R1234: the copy is an adaptation of the source, filed under the source's Content Memory item.
  await lineageAfterCreate(userId, copy.id, src.id, { origin: "adapt" });
  return copy;
}
