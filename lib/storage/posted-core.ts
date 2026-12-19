/**
 * R1536: when an original video may leave storage after it was posted. Pure, so the rule is tested on its own and
 * the settings copy quotes the same number.
 *
 * A video goes to Trash POSTED_KEEP_DAYS after the last post using it went live on its last destination. From there it
 * follows every other file in Trash: a notice, at least a week to press Keep, and it goes for good after TRASH_DAYS.
 * Only the original goes: the posts, their captions, links and numbers, and the thumbnail stay. A photo is left alone
 * (it is its own thumbnail), and so is a video with no thumbnail, so a post never loses its picture.
 */
export const POSTED_KEEP_DAYS = 7;
const DAY = 864e5;

/** What a new draft, a copy or a send hears about a video whose original is gone. */
export const ORIGINAL_GONE = "This video's original file was removed from Outlly after it was posted. Upload the video again to use it.";
/** Keep on a file whose original already went. */
export const ORIGINAL_GONE_KEEP = "This video's original file was already deleted after it was posted, so it can't be kept. Its posts and thumbnail are still here.";

export type PostedTarget = { platformStatus: string; practice: boolean; publishedAt: Date | null };
export type PostedPost = { status: string; targets: PostedTarget[]; recycleRules: { status: string }[] };
export type PostedFile = { mimeType: string; thumbnailKey: string | null; storageKey: string; status: string; keptAt: Date | null; originalGoneAt: Date | null };

/** Repeats still running need the file again. */
export const REPEATING = ["active", "paused"];

/**
 * When the last post using the file went live on its last destination. Null while any of them is not settled: a
 * draft, a scheduled or partial post, a destination still pending or failed, a rehearsal, or a repeat still running.
 */
export function postedSince(posts: PostedPost[]): Date | null {
  if (!posts.length) return null;
  let last = 0;
  for (const p of posts) {
    if (p.status !== "published" || !p.targets.length) return null;
    if (p.recycleRules.some((r) => REPEATING.includes(r.status))) return null;
    for (const t of p.targets) {
      if (t.practice || t.platformStatus !== "published" || !t.publishedAt) return null;
      last = Math.max(last, t.publishedAt.getTime());
    }
  }
  return new Date(last);
}

/** A file the rule may take at all: a stored video with a thumbnail, never kept, still here. */
export const postedCandidate = (m: PostedFile) =>
  m.mimeType.startsWith("video/") && !!m.thumbnailKey && !m.keptAt && !m.originalGoneAt && !m.storageKey.startsWith("sample/") && m.status !== "uploading" && m.status !== "failed";

/** The newest live time that still lets a file go today. */
export const postedCutoff = (now = new Date()) => new Date(now.getTime() - POSTED_KEEP_DAYS * DAY);

export function postedDue(m: PostedFile, posts: PostedPost[], now = new Date()) {
  if (!postedCandidate(m)) return false;
  const since = postedSince(posts);
  return !!since && since <= postedCutoff(now);
}
