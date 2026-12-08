import { PLATFORM_META, type Platform } from "@/lib/domain";
import { formatIssues, MAX_SLIDES, takesCaption, type PostFormat, type SlideFacts } from "@/lib/formats";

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
  if (format === "carousel") return done >= 2 && done <= MAX_SLIDES;
  return done === 1;
}

/** `to` is the destinations, or (1131 callers) Instagram alone with its connection state. */
export function formatGate(format: Exclude<PostFormat, "video">, slides: GateSlide[], copy: { caption: string; hashtags: string }, to: { connected: boolean } | GateDestination[]) {
  const dests: GateDestination[] = Array.isArray(to) ? to : [{ platform: "instagram", connected: to.connected }];
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!slides.length) errors.push(format === "photo" ? "Add a photo." : format === "story" ? "Add a photo or video." : "Add at least 2 photos or videos.");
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
      if (text.length > max) errors.push(`The caption is ${text.length} characters with its hashtags. ${PLATFORM_META[d.platform].name} takes up to ${max}.`);
    }
    const tags = hashtagCount(`${copy.caption} ${copy.hashtags}`);
    if (dests.some((d) => d.platform === "instagram") && tags > IG_HASHTAG_MAX) errors.push(`That's ${tags} hashtags. Instagram takes up to ${IG_HASHTAG_MAX}.`);
  }
  for (const d of dests) if (!d.connected) errors.push(`Connect your ${PLATFORM_META[d.platform].name} account to post.`);
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)], ready: errors.length === 0 };
}
