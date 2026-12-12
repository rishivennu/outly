import { charactersOver, countNote, FIRST_COMMENT_LIMIT, firstCommentLabel, PLATFORM_META, platformLength, supportsFirstComment, type Platform } from "../domain";
import { supportsThread, threadIssues, threadRest } from "../thread-parts";
import { composedCopy, mediaCaptionLimit } from "../client/checks";
import { BSKY_MAX_BYTES, utf8Length } from "../social/bluesky-text";
import { takesCaption, type PostFormat } from "../formats";
export { platformLength };
/** R1436: the X count is lib/domain.ts (R1435, never under X's own count); wave 2's own X counter file is no longer imported. */
export const xWeightedLength = (s: string) => platformLength("x", s);

/**
 * Phase 2: hard platform rules checked when a time is set, so a post is refused at booking instead of failing at
 * midnight. Pure. Only caps that already drive the composer or the publishers are used:
 * - text: PLATFORM_META captionLimit / titleLimit and FIRST_COMMENT_LIMIT (lib/domain.ts), counted the way the
 *   publishers send it (composedCopy, lib/client/checks.ts);
 * - media: each publisher's validateMedia / formatIssues (lib/social, lib/formats.ts), the same checks the upload
 *   worker runs (lib/queue/handlers.ts socialUpload);
 * - Instagram's publishing rate limit, below.
 */

/**
 * Meta, Instagram Platform > Content Publishing > Rate limit: "Instagram accounts are limited to 100 API-published
 * posts within a 24-hour moving period. Carousels count as a single post." Meta asks apps that schedule posts to
 * enforce it themselves. https://developers.facebook.com/docs/instagram-platform/content-publishing/
 */
export const PUBLISH_CAPS: Partial<Record<Platform, { max: number; windowMs: number }>> = {
  instagram: { max: 100, windowMs: 24 * 3600_000 },
};

export interface LimitIssue {
  code: "platform_limit";
  platform: Platform;
  message: string;
}

export interface TargetCopy {
  platform: Platform;
  title?: string | null;
  caption?: string | null;
  description?: string | null;
  hashtags?: string | null;
  firstComment?: string | null;
  /** R1446: Threads: the parts after the first reply, as stored (JSON text) or as a client holds them. */
  thread?: string | string[] | null;
}

const issue = (platform: Platform, message: string): LimitIssue => ({ code: "platform_limit", platform, message });

/** R1425: the most a post's words can be on this platform (a text post's whole body: X 280, Bluesky 300, Threads 500, LinkedIn 3000, Telegram 4096, Facebook 5000). */
export const textLimit = (p: Platform) => PLATFORM_META[p].captionLimit;

/** Text over a platform's cap: the platform refuses it, or the publisher has to cut the end off. */
export function copyLimitIssues(t: TargetCopy, format: PostFormat = "video"): LimitIssue[] {
  const meta = PLATFORM_META[t.platform];
  const out: LimitIssue[] = [];
  if (meta.titleLimit && (t.title ?? "").length > meta.titleLimit)
    out.push(issue(t.platform, `The ${meta.name} title is ${charactersOver((t.title ?? "").length - meta.titleLimit)} its ${meta.titleLimit} character limit.`));
  // R1425: a text post is its words, so a place with none would get an empty post (the platforms refuse those).
  if (format === "text" && !(t.caption ?? "").trim()) out.push(issue(t.platform, `The ${meta.name} post has no words yet. Write something for it.`));
  // R1445: a LinkedIn document goes up with words of its own (the post above the pages).
  if (format === "document" && !(t.caption ?? "").trim()) out.push(issue(t.platform, `The ${meta.name} post has no words yet. Write something to go with the document.`));
  if (takesCaption(format)) {
    const words = composedCopy(t.platform, { caption: t.caption ?? "", description: t.description ?? "", hashtags: t.hashtags ?? "" });
    const full = platformLength(t.platform, words);
    // R1427: Telegram takes 4096 in a text post but only 1024 under a photo or video.
    const lim = format === "text" ? textLimit(t.platform) : mediaCaptionLimit(t.platform);
    const what = format === "text" ? "post" : t.platform === "youtube" ? "description" : "caption";
    if (full > lim) out.push(issue(t.platform, `The ${meta.name} ${what} is ${charactersOver(full - lim)} its ${lim} character limit.${countNote(t.platform, words)}`));
    // R1426: Bluesky also caps the bytes, so a post heavy in emoji can be under 300 characters and still too long.
    else if (t.platform === "bluesky" && utf8Length(words) > BSKY_MAX_BYTES) out.push(issue(t.platform, `The ${meta.name} ${what} is too long once its emoji and symbols are counted. Shorten it.`));
  }
  const fc = (t.firstComment ?? "").trim();
  if (fc && supportsFirstComment(t.platform)) {
    const lim = FIRST_COMMENT_LIMIT[t.platform] ?? Infinity;
    const n = platformLength(t.platform, fc);
    if (n > lim) out.push(issue(t.platform, `The ${firstCommentLabel(t.platform).toLowerCase()} on ${meta.name} is ${charactersOver(n - lim)} its ${lim} character limit.${countNote(t.platform, fc)}`));
  }
  // R1446: each part of a Threads thread is its own post, held to Threads' 500.
  if (supportsThread(t.platform)) for (const i of threadIssues(t.platform, threadRest(t.thread), fc ? 3 : 2)) out.push(issue(t.platform, i.message));
  return out;
}

/** Errors from the publisher's own media checks become limit issues; warnings never block a booking. */
export function mediaLimitIssues(platform: Platform, checks: { level: "error" | "warning"; message: string }[]): LimitIssue[] {
  return checks.filter((c) => c.level === "error").map((c) => issue(platform, c.message));
}

/**
 * Would one more post at `at` put any moving window of `windowMs` over `max`? `times` are the account's other
 * posts (booked or already out). Every window that contains `at` starts somewhere in [at - windowMs, at].
 */
export function overMovingCap(times: (Date | string | number)[], at: Date | number, max: number, windowMs: number) {
  const t0 = +new Date(at);
  const near = times.map((t) => +new Date(t)).filter((t) => Number.isFinite(t) && Math.abs(t - t0) < windowMs).sort((a, b) => a - b);
  for (const start of [t0 - windowMs + 1, ...near.filter((t) => t <= t0)]) {
    const end = start + windowMs;
    if (start > t0) continue;
    const inside = near.filter((t) => t >= start && t < end).length + 1;
    if (inside > max) return true;
  }
  return false;
}

export function capIssue(platform: Platform): LimitIssue | null {
  const cap = PUBLISH_CAPS[platform];
  if (!cap) return null;
  return issue(platform, `${PLATFORM_META[platform].name} allows ${cap.max} posts from apps in any ${Math.round(cap.windowMs / 3600_000)} hours, and this account would go over. Pick a later time.`);
}
