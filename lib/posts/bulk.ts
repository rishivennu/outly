import { PLATFORM_META, platformCut, platformLength, type Platform } from "../domain";

/** One video in a batch, as the creator typed it. Client-safe and pure. */
export interface BulkItemCopy {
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
 */
export function bulkTargets(item: BulkItemCopy, platforms: Platform[]) {
  const title = item.title?.trim() || null;
  const caption = item.caption?.trim() || "";
  const tags = item.hashtags?.trim() || "";
  return platforms.map((platform) => {
    const meta = PLATFORM_META[platform];
    if (platform === "x") {
      const withTags = tags && platformLength(platform, `${caption} ${tags}`) <= meta.captionLimit ? `${caption} ${tags}`.trim() : caption;
      return { platform, title: null, caption: clip(withTags || title || "", meta.captionLimit, platform) || null, description: null, hashtags: null };
    }
    if (platform === "youtube")
      return { platform, title: title ? clip(title, meta.titleLimit ?? 100) : null, caption: null, description: caption ? clip(caption, meta.captionLimit) : null, hashtags: tags || null };
    return {
      platform,
      title: meta.titleLimit && title ? clip(title, meta.titleLimit) : null,
      caption: caption ? clip(caption, meta.captionLimit, platform) : null,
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

export const BULK_MAX = 10;
/** Most accounts one batch can go to (1037). 10 videos x 10 accounts is already 100 posts. */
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
