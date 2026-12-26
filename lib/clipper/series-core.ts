import { addDaysKey, dayKey } from "@/lib/client/tz";
import { partName, seriesTag, withSeriesTag } from "./modes-core";

/**
 * R1590: a Clipper series on the calendar. The parts of a Sequential Split go out in the order they are watched:
 * Part 01 first, each later part strictly after the one before it. These are the rules both the scheduler screen and
 * POST /api/clipper/jobs/[id]/schedule apply, so the order can't be broken from either side.
 */

/** One booking holds up to 30 posts (the bulk booking limit); a longer series is booked 30 parts at a time. */
export const SERIES_BOOK_MAX = 30;

export type SeriesClip = { id: string; seq: number | null; start: number; title: string; caption: string | null; hashtags: string | null; mediaId: string | null; renderStatus?: string | null; post?: { id: string; status: string; scheduledAt: string | null } | null };

/** The parts in watching order: by part number, then by where they start. */
export function seriesOrder<T extends Pick<SeriesClip, "seq" | "start">>(clips: readonly T[]): T[] {
  return [...clips].sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER) || a.start - b.start);
}

/** How many parts the series has (the "of 10" in "Part 3 of 10"): the highest part number among its clips. */
export function seriesTotal(clips: readonly Pick<SeriesClip, "seq">[]): number {
  return clips.reduce((n, c) => Math.max(n, c.seq ?? 0), 0);
}

/** A part's name for the calendar and the post title when it has none of its own. */
export const seriesTitle = (c: Pick<SeriesClip, "seq" | "title">, total: number) => c.title?.trim() || (c.seq ? partName(c.seq, total) : "Clip");

/**
 * Why these times would break the series order, or null. `times` follow the parts in watching order; each must be
 * later than the one before (two parts at the same minute could go out either way round).
 */
export function orderProblem(parts: readonly { seq: number | null; title: string }[], times: readonly (string | null)[]): string | null {
  let prev: number | null = null;
  for (let i = 0; i < parts.length; i++) {
    const at = times[i] ? Date.parse(times[i]!) : NaN;
    if (!Number.isFinite(at)) return `${parts[i]!.title} needs a time.`;
    if (prev !== null && at <= prev) return `${parts[i]!.title} would go out before or with ${parts[i - 1]!.title}. Each part goes out after the one before it.`;
    prev = at;
  }
  return null;
}

/** Post states that hold a part's place in the series order (a draft or a failed post holds none). */
export const SERIES_HELD: ReadonlySet<string> = new Set(["scheduled", "publishing", "published", "partial"]);

type Placed = { seq: number | null; title: string; at: string | null };

/**
 * R1590 review #1: why these parts would break the order with the parts of the same series already on the calendar,
 * or null. A part goes out strictly after every booked part with a lower number and strictly before every booked
 * part with a higher one, whichever booking (Schedule selected, the next 30, a moved start) it comes from.
 */
export function bookedOrderProblem(parts: readonly Placed[], booked: readonly Placed[]): string | null {
  for (const p of parts) {
    const t = p.at ? Date.parse(p.at) : NaN;
    if (p.seq === null || !Number.isFinite(t)) continue;
    for (const b of booked) {
      const bt = b.at ? Date.parse(b.at) : NaN;
      if (b.seq === null || b.seq === p.seq || !Number.isFinite(bt)) continue;
      if (b.seq < p.seq && bt >= t) return `${p.title} would go out before or with ${b.title}, which is already scheduled. Pick a time after ${b.title}.`;
      if (b.seq > p.seq && bt <= t) return `${p.title} would go out after or with ${b.title}, which is already scheduled. Pick a time before ${b.title}.`;
    }
  }
  return null;
}

/** The found times, earliest first, one per part in watching order. */
export const inOrder = (slots: readonly string[], n: number) => [...slots].sort((a, b) => Date.parse(a) - Date.parse(b)).slice(0, n);

/** Already-scheduled parts of the series: the next booking starts the day after the last of them (in the creator's zone). */
export function startAfter(clips: readonly Pick<SeriesClip, "post">[], tz: string): string {
  const last = clips.reduce<number | null>((m, c) => {
    const t = c.post?.scheduledAt ? Date.parse(c.post.scheduledAt) : NaN;
    return Number.isFinite(t) && (m === null || t > m) ? t : m;
  }, null);
  return last === null ? "" : addDaysKey(dayKey(new Date(last), tz), 1);
}

/** Why a part can't be scheduled from here, or null. */
export function partProblem(c: Pick<SeriesClip, "mediaId" | "renderStatus" | "post" | "title">): string | null {
  if (c.post) return `${c.title} already has a post.`;
  if (!c.mediaId || (c.renderStatus && c.renderStatus !== "rendered")) return `${c.title} isn't made yet.`;
  return null;
}

/** The longest caption a booking takes. */
export const SERIES_CAPTION_MAX = 5000;

/**
 * The booking rows: each part's own words, with "Part 3 of 10" in front only when asked (never replacing them). A
 * caption too long to take the tag goes without it, so not one of the creator's own words is cut for it.
 */
export function seriesItems(parts: readonly SeriesClip[], times: readonly string[], o: { tag: boolean; total: number }) {
  return parts.map((c, i) => ({
    mediaId: c.mediaId!,
    title: seriesTitle(c, o.total).slice(0, 200),
    caption: (o.tag && c.seq && withSeriesTag(c.caption, c.seq, o.total).length <= SERIES_CAPTION_MAX ? withSeriesTag(c.caption, c.seq, o.total) : (c.caption ?? "")).slice(0, SERIES_CAPTION_MAX),
    hashtags: c.hashtags?.trim() ? c.hashtags.slice(0, 1000) : null,
    scheduledAt: times[i]!,
  }));
}
