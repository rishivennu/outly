/**
 * R1558: Quick Edit, shared by the Calendar and Content (inside PostSheet). The words of a post that isn't out yet,
 * per platform, without leaving the page: the title, each place's caption (YouTube: its description) and hashtags.
 * Pure helpers here; the panel is components/posts/QuickEdit.tsx.
 */
import { PLATFORM_META, platformLength, type Platform } from "@/lib/domain";

export interface QuickTarget {
  platform: Platform;
  title?: string | null;
  caption?: string | null;
  description?: string | null;
  hashtags?: string | null;
}

/** What one place lets you edit here, the way the publisher reads it (lib/posts/bulk.ts bulkTargets). */
export interface QuickFields {
  title: boolean;
  /** YouTube's words are its description. */
  body: "caption" | "description";
  hashtags: boolean;
}

export function quickFields(p: Platform): QuickFields {
  const meta = PLATFORM_META[p];
  if (p === "youtube") return { title: true, body: "description", hashtags: true };
  // X keeps its hashtags inside the 280 characters.
  if (p === "x") return { title: false, body: "caption", hashtags: false };
  return { title: !!meta.titleLimit, body: "caption", hashtags: meta.hashtagStyle !== "none" };
}

export interface QuickRow {
  platform: Platform;
  title: string;
  body: string;
  hashtags: string;
}

/** One row per platform (several accounts on one platform share their words, as the PATCH does). */
export function quickRows(targets: readonly QuickTarget[]): QuickRow[] {
  const seen = new Set<Platform>();
  const out: QuickRow[] = [];
  for (const t of targets) {
    if (seen.has(t.platform)) continue;
    seen.add(t.platform);
    const f = quickFields(t.platform);
    const body = f.body === "description" ? t.description ?? t.caption ?? "" : t.caption ?? t.description ?? "";
    out.push({ platform: t.platform, title: f.title ? t.title ?? "" : "", body, hashtags: f.hashtags ? t.hashtags ?? "" : "" });
  }
  return out;
}

/** The characters the platform counts for this row (body + hashtags where they're joined), and its limit. */
export function quickCount(r: QuickRow, limit = PLATFORM_META[r.platform].captionLimit) {
  const f = quickFields(r.platform);
  const text = [r.body, f.hashtags ? r.hashtags : ""].filter((s) => s.trim()).join("\n\n");
  const n = platformLength(r.platform, text);
  return { n, max: limit, over: Math.max(0, n - limit) };
}

export function titleOver(r: QuickRow) {
  const max = PLATFORM_META[r.platform].titleLimit;
  return max && r.title.length > max ? r.title.length - max : 0;
}

const same = (a: QuickRow, b: QuickRow | undefined) => !!b && a.title === b.title && a.body === b.body && a.hashtags === b.hashtags;

/** The PATCH body targets: only the places that changed, each with the fields that place takes. */
export function quickPatch(rows: readonly QuickRow[], before: readonly QuickRow[]) {
  return rows
    .filter((r) => !same(r, before.find((b) => b.platform === r.platform)))
    .map((r) => {
      const f = quickFields(r.platform);
      return {
        platform: r.platform,
        ...(f.title ? { title: r.title.trim() } : {}),
        ...(f.body === "description" ? { description: r.body.trim() } : { caption: r.body.trim() }),
        ...(f.hashtags ? { hashtags: r.hashtags.trim() } : {}),
      };
    });
}

/** Anything to save, and anything stopping it (a place over its limit, a text post with an empty place). */
export function quickIssues(rows: readonly QuickRow[], opts: { text: boolean; limit?: (p: Platform) => number }) {
  const out: { platform: Platform; message: string }[] = [];
  for (const r of rows) {
    const name = PLATFORM_META[r.platform].name;
    const c = quickCount(r, opts.limit?.(r.platform));
    if (c.over) out.push({ platform: r.platform, message: `${name} is ${c.over} character${c.over === 1 ? "" : "s"} over.` });
    const t = titleOver(r);
    if (t) out.push({ platform: r.platform, message: `The ${name} title is ${t} character${t === 1 ? "" : "s"} over.` });
    if (opts.text && !r.body.trim()) out.push({ platform: r.platform, message: `Write something for ${name}.` });
  }
  return out;
}

/**
 * R1559: what Regenerate writes one place from. This place's words, then another place's, then the story saved on
 * the post; a video with no words at all is watched instead. A bare title is never the source for a video: it is
 * often only the file name ("Clip 17 day 17"), and the writer then fills the gap from the creator's other posts.
 */
export type RegenSource = { from: "words"; text: string } | { from: "video" } | null;
export function regenSource(rows: readonly QuickRow[], p: Platform, post: { title?: string | null; story?: string | null; hook?: string | null; video: boolean }): RegenSource {
  const cut = (s: string) => s.slice(0, 4000);
  const own = rows.find((r) => r.platform === p)?.body.trim();
  if (own) return { from: "words", text: cut(own) };
  const other = rows
    .filter((r) => r.platform !== p)
    .map((r) => r.body.trim())
    .sort((a, b) => b.length - a.length)[0];
  if (other) return { from: "words", text: cut(other) };
  const saved = post.story?.trim() || post.hook?.trim();
  if (saved) return { from: "words", text: cut(saved) };
  if (post.video) return { from: "video" };
  const title = post.title?.trim();
  return title ? { from: "words", text: cut(title) } : null;
}
