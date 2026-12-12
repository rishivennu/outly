import { countNote, PLATFORM_META, supportsFirstComment, type Platform } from "@/lib/domain";
import { formatIssues, MAX_SLIDES, takesCaption, TEXT_PLATFORMS, TEXT_WHERE, type PostFormat, type SlideFacts } from "@/lib/formats";
import { optionProblems, sendableOptions } from "@/lib/target-options";
import { supportsThread, threadRest } from "@/lib/thread-parts";
import { copyLimitIssues, platformLength, textLimit } from "@/lib/posts/limits";

/**
 * 1131: what stands between a Story, photo or carousel and the Post button. Pure, so the rules are tested
 * apart from the screen. Errors block; warnings are shown and left to the creator.
 * R1408: a photo or carousel can go to several places at once, so each destination's rules are checked.
 */
export interface GateSlide extends SlideFacts {
  status: "working" | "done" | "failed";
}
export const IG_CAPTION_MAX = 2200;
export const IG_HASHTAG_MAX = 30;

export const hashtagCount = (s: string) => (s.match(/(^|\s)#[^\s#]+/g) ?? []).length;

/** R1408: one place the post goes, and whether its account can post right now. */
export interface GateDestination {
  platform: Platform;
  connected: boolean;
}

/** The words as they go out: the caption, then the hashtags. X has no hashtags field, so it gets them in the text. */
export const slideCopy = (copy: { caption: string; hashtags: string }) => [copy.caption.trim(), copy.hashtags.trim()].filter(Boolean).join("\n\n");

/** The slide count the save route accepts for this format (it refuses anything else). */
export function shapeOk(format: PostFormat, done: number) {
  if (format === "text") return done === 0;
  if (format === "carousel") return done >= 2 && done <= MAX_SLIDES;
  return done === 1;
}

/** R1425: the words of a text post. `firstComment` goes out as the first reply on X and Threads (R1434), the text places that take one. */
export interface TextCopy {
  caption: string;
  hashtags: string;
  firstComment?: string;
  /** R1438: the Threads settings (topic, link card). Unset = never loaded here, so the stored ones stay. */
  threads?: Record<string, unknown> | null;
  /** R1446: the Threads thread's parts after the first reply. Unset = never loaded here, so the stored ones stay. */
  thread?: string[];
}
export const TEXT_NEEDS_MEDIA = "Instagram, YouTube and TikTok need a photo or a video.";
export const TEXT_PLACES_LINE = TEXT_WHERE;
/** `noX` is the plan name when the plan has no X (xPostLimit -1), the same lock the billing page and bulk planner show. */
export const xLocked = (p: Platform, noX: string | null | undefined) => p === "x" && !!noX;

/** R1425: what a text post saves for each place, the same shape the photo composer saves: X keeps the hashtags in its text. */
export function textTargets(copy: TextCopy, to: readonly Platform[]) {
  const words = copy.caption.trim();
  const tags = copy.hashtags.trim();
  const reply = (copy.firstComment ?? "").trim();
  return to.map((platform) => {
    const t = {
      platform,
      caption: (platform === "x" ? slideCopy({ caption: words, hashtags: tags }) : words) || null,
      hashtags: platform === "x" ? null : tags || null,
      firstComment: reply && supportsFirstComment(platform) ? reply : null,
      ...(supportsThread(platform) && copy.thread !== undefined ? { thread: threadRest(copy.thread) } : {}),
    };
    // R1438: a topic that can't go yet stays out of the save (the stored one is kept), so the words still save.
    const o = platform === "threads" ? sendableOptions("threads", copy.threads) : undefined;
    return o ? { ...t, options: o } : t;
  });
}

/** R1425: the body POST /api/posts gets for a text post: no file, so no mediaId and no items. */
export function textSaveBody(postId: string | null, copy: TextCopy, to: readonly Platform[]) {
  const words = copy.caption.trim();
  return {
    postId: postId ?? undefined,
    format: "text" as const,
    title: (words.split("\n")[0] || "Text post").slice(0, 120),
    items: [] as never[],
    targets: textTargets(copy, to),
  };
}

/** A new text draft carries one key for every save, so two saves racing (autosave, the save on leaving) make one draft. */
export const textDraftBody = (postId: string | null, clientKey: string, copy: TextCopy, to: readonly Platform[]) => ({
  ...textSaveBody(postId, copy, to),
  ...(postId ? {} : { clientKey }),
});

/**
 * R1425: the save sent as the text composer goes away on an in-app link, where beforeunload never fires. keepalive,
 * so it still goes out once the page has moved on. Null when there is nothing to save or no place to save it to.
 */
export function leaveSaveRequest(o: { postId: string | null; clientKey: string; copy: TextCopy; to: readonly Platform[]; dirty: boolean }) {
  if (!o.dirty || !o.copy.caption.trim() || !o.to.length) return null;
  return {
    url: "/api/posts",
    init: { method: "POST", keepalive: true, credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(textDraftBody(o.postId, o.clientKey, o.copy, o.to)) } satisfies RequestInit,
  };
}

export interface TextCount {
  platform: Platform;
  used: number;
  limit: number;
  left: number;
}
/** R1425: each place counted its own way: X by its weighted count (a link is 23), the others by what they count. */
export function textCounts(copy: TextCopy, to: readonly Platform[]): TextCount[] {
  return textTargets(copy, to).map((t) => {
    const sent = t.platform === "x" ? (t.caption ?? "") : slideCopy({ caption: t.caption ?? "", hashtags: t.hashtags ?? "" });
    // The same count the server check and each publisher use (X weighted, LinkedIn with its escapes, Bluesky by graphemes).
    const used = platformLength(t.platform, sent);
    const limit = textLimit(t.platform);
    return { platform: t.platform, used, limit, left: limit - used };
  });
}
/** The place with the least room left (the smaller limit on a tie): the one the composer shows first. */
export const tightestCount = (cs: TextCount[]) => cs.reduce<TextCount | null>((a, c) => (!a || c.left < a.left || (c.left === a.left && c.limit < a.limit) ? c : a), null);
/** "98 left" or "12 over", in words, so the counter never leans on colour. */
export const countLine = (c: TextCount) => (c.left >= 0 ? `${c.left} left` : `${-c.left} over`);
/** What a screen reader hears once typing pauses. */
export const countSummary = (c: TextCount) => {
  const name = PLATFORM_META[c.platform].name;
  return c.left >= 0 ? `${name}: ${c.left} of ${c.limit} characters left.` : `${name}: ${-c.left} characters over the ${c.limit} limit.`;
};

function textGate(copy: TextCopy, dests: GateDestination[]) {
  const errors: string[] = [];
  const has = !!copy.caption.trim();
  if (!has) errors.push("Write your post first.");
  if (!dests.length) errors.push("Pick at least one place to post this.");
  if (dests.some((d) => !TEXT_PLATFORMS.includes(d.platform))) errors.push(TEXT_NEEDS_MEDIA);
  const places = dests.map((d) => d.platform).filter((p) => TEXT_PLATFORMS.includes(p));
  if (has) for (const t of textTargets(copy, places)) for (const i of copyLimitIssues(t, "text")) errors.push(i.message);
  if (places.includes("threads")) errors.push(...optionProblems("threads", copy.threads));
  for (const d of dests) if (!d.connected) errors.push(`Connect your ${PLATFORM_META[d.platform].name} account to post.`);
  return { errors: [...new Set(errors)], warnings: [] as string[], ready: errors.length === 0 };
}

/** `to` is the destinations, or (1131 callers) Instagram alone with its connection state. */
export function formatGate(format: Exclude<PostFormat, "video">, slides: GateSlide[], copy: TextCopy, to: { connected: boolean } | GateDestination[]) {
  const dests: GateDestination[] = Array.isArray(to) ? to : [{ platform: "instagram", connected: to.connected }];
  if (format === "text") return textGate(copy, dests);
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!slides.length) errors.push(format === "document" ? "Add a PDF." : format === "photo" ? "Add a photo." : format === "story" ? "Add a photo or video." : "Add at least 2 photos or videos.");
  // R1445: a LinkedIn document goes up with words of its own.
  if (format === "document" && !copy.caption.trim()) errors.push("Write something to go with the document.");
  if (slides.some((s) => s.status === "working")) errors.push("Still uploading. It takes a moment.");
  const failed = slides.filter((s) => s.status === "failed").length;
  if (failed) errors.push(failed === 1 ? "One file didn't upload. Try it again or take it out." : `${failed} files didn't upload. Try them again or take them out.`);
  if (!dests.length) errors.push("Pick at least one place to post this.");
  if (slides.length) {
    for (const d of dests) for (const i of formatIssues(d.platform, format, slides)) (i.level === "error" ? errors : warnings).push(i.message);
  }
  if (takesCaption(format)) {
    const text = slideCopy(copy);
    for (const d of dests) {
      const max = d.platform === "instagram" ? IG_CAPTION_MAX : PLATFORM_META[d.platform].captionLimit;
      const n = platformLength(d.platform, text);
      // R1436: only Threads counts emoji as bytes; LinkedIn's escapes and Bluesky's graphemes also move the count.
      const emoji = d.platform === "threads" && n > text.length ? ", counting emoji the way Threads does" : "";
      if (n > max) errors.push(`The caption is ${n} characters with its hashtags${emoji}.${d.platform === "x" ? countNote("x", text) : ""} ${PLATFORM_META[d.platform].name} takes up to ${max}.`);
    }
    const tags = hashtagCount(`${copy.caption} ${copy.hashtags}`);
    if (dests.some((d) => d.platform === "instagram") && tags > IG_HASHTAG_MAX) errors.push(`That's ${tags} hashtags. Instagram takes up to ${IG_HASHTAG_MAX}.`);
  }
  for (const d of dests) if (!d.connected) errors.push(`Connect your ${PLATFORM_META[d.platform].name} account to post.`);
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)], ready: errors.length === 0 };
}
