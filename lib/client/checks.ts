import { charactersOver, countNote, FIRST_COMMENT_LIMIT, firstCommentLabel, PLATFORM_META, platformLength, supportsFirstComment, type Platform } from "@/lib/domain";
import { TG_CAPTION_MAX } from "@/lib/social/telegram-text";
import { hasAngleBrackets } from "@/lib/social/youtube-text";
import { optionProblems } from "@/lib/target-options";
import { supportsThread, threadIssues, threadRest } from "@/lib/thread-parts";

export interface Draft {
  enabled: boolean;
  title: string;
  caption: string;
  description: string;
  hashtags: string;
  /** Posted as the first comment (a reply on X and Threads) a few seconds after the post goes live. */
  firstComment: string;
  note: string;
  /** Caption engine line for the card, e.g. "Myth Buster · Curiosity hook · optimised for saves". */
  why?: string;
  reviewed: boolean;
  /** Client only, never saved: this platform has its own caption instead of following the main caption. */
  custom?: boolean;
  /** R1209, client only: typed in since Pip wrote it and not approved yet (the Edited state). */
  edited?: boolean;
  /** R1209, client only: typed in after it was approved, so it needs review again. */
  reopened?: boolean;
  /** 1162: the account this place goes to when the creator has more than one there. Unset = the pinned or default one. */
  accountId?: string | null;
  /**
   * R1492: every account this place goes to, picked on Launch (3 Instagram accounts = 3 destinations, each its own
   * job and result). Unset or empty = the one account above (the pick, the pinned one or the default).
   */
  accountIds?: string[];
  /** R1438: this place's platform choices (lib/target-options.ts). Unset = never loaded here, so a save leaves the stored ones. */
  options?: Record<string, unknown> | null;
  /** R1446: Threads: the thread's parts after the first reply. Unset = never loaded here, so a save leaves the stored ones. */
  thread?: string[];
}

/** Which field a check is about, so the deck can show it right under that field. */
export type CheckField = "title" | "body" | "hashtags" | "firstComment" | "thread" | "media" | "account" | "options";

export interface Check {
  level: "ok" | "warning" | "error";
  text: string;
  field?: CheckField;
}

/** Real platform rules on hashtags: Instagram refuses more than 30; YouTube ignores all of them past 15. */
export const HASHTAG_CAP: Partial<Record<Platform, { max: number; level: Check["level"]; text: string }>> = {
  instagram: { max: 30, level: "error", text: "Instagram takes up to 30 hashtags." },
  youtube: { max: 15, level: "warning", text: "YouTube ignores every hashtag when there are more than 15." },
};

export const countHashtags = (s: string) => (s.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;

/**
 * The text the platform will actually receive: every publisher except X appends the hashtags field to the
 * body (YouTube to the description), so the limit has to count both. Counting the caption alone let a
 * creator past the gate and the publisher then clipped the end of their caption, or the platform refused it.
 */
export function composedCopy(p: Platform, d: Pick<Draft, "caption" | "description" | "hashtags">) {
  if (p === "x") return d.caption; // no hashtags field on X
  const body = p === "youtube" ? d.description : d.caption || d.description;
  return [body, d.hashtags].filter(Boolean).join("\n\n");
}

// R1436: one counter, lib/domain.ts platformLength (X R1435, Threads R1434, Bluesky graphemes, LinkedIn escapes R1425).
export { platformLength };
/** The longest caption under a photo or video. Telegram takes 4096 in a text post but only 1024 under a file. */
export const mediaCaptionLimit = (p: Platform) => (p === "telegram" ? TG_CAPTION_MAX : PLATFORM_META[p].captionLimit);
/** The number the body counter shows and the limit checks: the composed post, counted the way the platform counts. */
export const bodyCount = (p: Platform, d: Pick<Draft, "caption" | "description" | "hashtags">) => platformLength(p, composedCopy(p, d));

export function checksFor(p: Platform, d: Draft, media: { duration?: number | null; width?: number | null; height?: number | null } | null): Check[] {
  const meta = PLATFORM_META[p];
  const out: Check[] = [];
  for (const text of optionProblems(p, d.options)) out.push({ level: "error", text, field: "options" });
  if (p === "youtube" && !d.title.trim()) out.push({ level: "error", text: "Add a title. Shorts need one to be found.", field: "title" });
  // LinkedIn also sends the title (up to 200), so its limit is checked the same way.
  if (meta.titleLimit && d.title.length > meta.titleLimit) out.push({ level: "error", text: `Title is ${charactersOver(d.title.length - meta.titleLimit)}.`, field: "title" });
  // R1496: YouTube refuses < and >; the publisher swaps them, so this only says what will change.
  if (p === "youtube" && hasAngleBrackets(d.title)) out.push({ level: "warning", text: "YouTube doesn't take < or > in a title, so Outlly sends them as ‹ ›.", field: "title" });
  if (p !== "youtube" && !d.caption.trim()) out.push({ level: "error", text: p === "x" ? "Write something for the post." : "Add a caption.", field: "body" });
  // R1425: X counts the way it bills the 280 (links 23, emoji and CJK 2), so the gate matches what X accepts.
  const full = composedCopy(p, d);
  const used = platformLength(p, full);
  const lim = mediaCaptionLimit(p);
  if (used > lim) out.push({ level: "error", text: `${charactersOver(used - lim)} ${meta.name}'s limit.${countNote(p, full)}`, field: "body" });
  if (p === "youtube" && hasAngleBrackets(full)) out.push({ level: "warning", text: "YouTube doesn't take < or > in a description, so Outlly sends them as ‹ ›.", field: "body" });
  const cap = HASHTAG_CAP[p];
  const tags = cap && meta.hashtagStyle !== "none" ? countHashtags(d.hashtags) + countHashtags(p === "youtube" ? d.description : d.caption) : 0;
  if (cap && tags > cap.max) out.push({ level: cap.level, text: `${cap.text} This has ${tags}.`, field: "hashtags" });
  const fc = (d.firstComment ?? "").trim();
  if (fc && supportsFirstComment(p)) {
    const lim = FIRST_COMMENT_LIMIT[p] ?? Infinity;
    const n = platformLength(p, fc);
    if (n > lim) out.push({ level: "error", text: `${firstCommentLabel(p)} is ${charactersOver(n - lim)} ${meta.name}'s limit.${countNote(p, fc)}`, field: "firstComment" });
  }
  // R1446: every part of a Threads thread is held to Threads' 500, as the server holds it.
  if (supportsThread(p) && d.thread?.length) for (const i of threadIssues(p, threadRest(d.thread), fc ? 3 : 2)) out.push({ level: "error", text: i.message, field: "thread" });
  if (media?.duration && media.duration > meta.maxDurationSec) out.push({ level: "error", text: `${meta.name} takes up to ${meta.maxDurationSec}s. This video is ${Math.round(media.duration)}s.`, field: "media" });
  if (p !== "x" && media?.width && media?.height && media.width >= media.height) out.push({ level: "warning", text: "Horizontal video. It will show with bars on a vertical screen.", field: "media" });
  if (!out.length) out.push({ level: "ok", text: `${meta.format} looks good` });
  return out;
}

export function blocking(checks: Check[]) {
  return checks.some((c) => c.level === "error");
}
