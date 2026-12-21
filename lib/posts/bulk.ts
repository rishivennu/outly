import { PLATFORM_META, platformCut, platformLength, type Platform } from "../domain";
import { copyLimitIssues } from "./limits";

export type BulkPageKind = "video" | "photo" | "text";

/** Query selection for the server-rendered batch routes. */
export const bulkKindOf = (v: string | undefined): BulkPageKind => (v === "photo" || v === "text" ? v : "video");

/** One video in a batch, as the creator typed it. Client-safe and pure. */
export interface BulkItemCopy {
  title?: string | null;
  caption?: string | null;
  hashtags?: string | null;
  /** R1557: words written for one place (a video batch's AI captions, as reviewed). They stand in for the shared ones there. */
  copy?: BulkPlatformCopy[] | null;
}

export interface BulkPlatformCopy {
  platform: Platform;
  title?: string | null;
  caption?: string | null;
  hashtags?: string | null;
}

const clip = (s: string, n: number, p = "") => (platformLength(p, s) <= n ? s : `${platformCut(p, s, Math.max(0, n - 1)).trimEnd()}…`);

/** A title from the file name: "my_trip-day 2.mp4" reads as "My trip day 2". */
export function titleFromFilename(name: string) {
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();
  if (!base) return "Untitled";
  return clip(base[0].toUpperCase() + base.slice(1), 100);
}

/**
 * The same copy shaped for each destination: titles where the platform has them, the caption within each
 * platform's limit (X gets its 280 with hashtags folded in only if they fit), YouTube's caption as its description.
 * `exact` (photo and text batches): the words go as written, never cut and never the title in their place, so a
 * caption over a limit is refused at booking with the platform's own message instead of going out shortened.
 */
export function bulkTargets(item: BulkItemCopy, platforms: Platform[], { exact = false } = {}) {
  const cut = exact ? (s: string) => s : clip;
  return platforms.map((platform) => {
    const meta = PLATFORM_META[platform];
    // R1557: a place with its own words takes them (its hashtags as given, even none); the rest share the item's.
    const own = item.copy?.find((c) => c.platform === platform);
    const title = own?.title?.trim() || item.title?.trim() || null;
    const caption = own?.caption?.trim() || item.caption?.trim() || "";
    const tags = (own ? own.hashtags : item.hashtags)?.trim() || "";
    if (platform === "x") {
      const withTags = tags && platformLength(platform, `${caption} ${tags}`) <= meta.captionLimit ? `${caption} ${tags}`.trim() : caption;
      return { platform, title: null, caption: cut(withTags || (exact ? "" : title) || "", meta.captionLimit, platform) || null, description: null, hashtags: null };
    }
    if (platform === "youtube")
      return { platform, title: title ? clip(title, meta.titleLimit ?? 100) : null, caption: null, description: caption ? clip(caption, meta.captionLimit) : null, hashtags: tags || null };
    return {
      platform,
      title: meta.titleLimit && title ? clip(title, meta.titleLimit) : null,
      caption: caption ? cut(caption, meta.captionLimit, platform) : null,
      description: null,
      hashtags: meta.hashtagStyle === "none" ? null : tags || null,
    };
  });
}

/** Platforms this video is too long for, so the planner can say so before anything is booked. */
export function tooLongFor(durationSec: number | null | undefined, platforms: Platform[]) {
  if (!durationSec) return [];
  return platforms.filter((p) => durationSec > PLATFORM_META[p].maxDurationSec + 0.5);
}

/** R1558: videos in one batch (Create > Batch). Was 10; a creator plans a month of short videos in one go. */
export const BULK_MAX = 30;
/** Photos or text posts in one batch: these are written by hand, row by row, so the batch stays short. */
export const BULK_PHOTO_MAX = 10;
/** R1558: posts one booking may make (videos x account rounds), whatever the mix. */
export const BULK_POSTS_MAX = 100;
/** R1558: a batch's id as the planner makes it (also accepted from the client, so groups of one batch share it). */
export const BATCH_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
export const newBatchId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** A text batch pasted in one go: posts are separated by a blank line, each trimmed, empty ones dropped. */
export function splitTextPosts(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * What stops one photo or text post in a batch before booking, worked out exactly as the server will (the copy
 * shaped by bulkTargets with `exact`, then the same per-platform text rules as Create). Empty = good to go.
 */
export function bulkCopyIssues(item: BulkItemCopy, platforms: Platform[], format: "photo" | "text") {
  if (format === "text" && !item.caption?.trim()) return ["Write something for this post."];
  return [...new Set(bulkTargets(item, platforms, { exact: true }).flatMap((t) => copyLimitIssues(t, format).map((i) => i.message)))];
}

/** A working title for a text post (the Content library and Calendar show it): its first line, shortened. */
export const titleFromText = (text: string) => clip(text.trim().split("\n")[0]!.trim(), 80) || "Untitled";

/** Most accounts one batch can go to (1037). Videos x rounds is also held to BULK_POSTS_MAX (R1558). */
export const BULK_ACCOUNTS_MAX = 10;

/**
 * Picked accounts grouped into rounds (1037). A post goes to each platform once, so two Instagram accounts
 * need two posts per video. Each round holds at most one account per platform; the number of rounds is the
 * most accounts picked on any one platform. Order is kept, so the first account on a platform is in round 1.
 */
export function accountRounds<A extends { id: string; platform: string }>(accounts: A[]): A[][] {
  const rounds: A[][] = [];
  const seen = new Set<string>();
  for (const a of accounts) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const r = rounds.find((x) => !x.some((y) => y.platform === a.platform));
    if (r) r.push(a);
    else rounds.push([a]);
  }
  return rounds;
}
