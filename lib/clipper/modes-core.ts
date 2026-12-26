/**
 * R1590: the Clipper's three ways to cut a video, the switches for every AI extra, and the sequential split's maths.
 * Pure and client-safe: the studio, the server's checks and the device runner read the same rules from here.
 *
 *  - AI Viral Clips: the moments worth their own short (the R1508 detector, 45 to 55 seconds each).
 *  - Sequential Split: the whole video in order, part after part, nothing skipped, moved or repeated.
 *  - Manual Clipping: the ranges the creator sets on the timeline, in the order they choose.
 */

export const CLIP_MODES = ["ai", "split", "manual"] as const;
export type ClipMode = (typeof CLIP_MODES)[number];
export const isClipMode = (v: unknown): v is ClipMode => typeof v === "string" && (CLIP_MODES as readonly string[]).includes(v);

export const MODE_INFO: Record<ClipMode, { name: string; line: string }> = {
  ai: { name: "AI Viral Clips", line: "Finds the moments worth their own short, 45 to 55 seconds each, with a title and a score." },
  split: { name: "Sequential Split", line: "Cuts the whole video into parts, in order. Nothing is skipped, moved or repeated." },
  manual: { name: "Manual Clipping", line: "You set each start and end on the timeline, then trim, merge or reorder them." },
};

/* ------------------------------------------------------------------ enhancements */

export const ENHANCEMENTS = ["subtitles", "animatedCaptions", "socialCaptions", "hashtags", "viralScore", "reframe", "silenceRemoval", "hookDetection", "branding", "music"] as const;
export type EnhancementKey = (typeof ENHANCEMENTS)[number];
export type Enhancements = Record<EnhancementKey, boolean>;

/** `where`: in the picture, with the post when it is published, or only in the analysis. `removes`: cuts content. */
export const ENHANCEMENT_INFO: Record<EnhancementKey, { name: string; line: string; where: "video" | "post" | "analysis"; ai: boolean; removes?: boolean }> = {
  subtitles: { name: "Subtitles in the video", line: "The spoken words, burned into the picture.", where: "video", ai: true },
  animatedCaptions: { name: "Animated subtitles", line: "Big, bold lines that pop in as each is said. Off: plain white lines.", where: "video", ai: false },
  socialCaptions: { name: "Post captions", line: "Words written for the post when you publish it. Never shown in the video.", where: "post", ai: true },
  hashtags: { name: "Hashtags", line: "Suggested tags for each post.", where: "post", ai: true },
  viralScore: { name: "Viral score", line: "How likely each moment is to hold viewers, from 0 to 100.", where: "analysis", ai: true },
  reframe: { name: "Smart reframing", line: "Keeps the subject in a vertical frame. Off: the whole picture over a soft blur.", where: "video", ai: false },
  silenceRemoval: { name: "Remove silences", line: "Cuts long pauses, so the clip runs shorter than the original.", where: "video", ai: false, removes: true },
  hookDetection: { name: "Hook detection", line: "Finds the line that opens each clip best.", where: "analysis", ai: true, removes: true },
  branding: { name: "Your branding", line: "Your name or handle in a corner of every clip.", where: "video", ai: false },
  music: { name: "Background music", line: "A track from your Media Library under the voice. Use music you own or have a licence for.", where: "video", ai: false },
};

const OFF: Enhancements = { subtitles: false, animatedCaptions: false, socialCaptions: false, hashtags: false, viralScore: false, reframe: false, silenceRemoval: false, hookDetection: false, branding: false, music: false };

/** What each mode starts with. Split keeps everything the video has: nothing that cuts content is on. */
export function defaultEnhancements(mode: ClipMode): Enhancements {
  if (mode === "ai") return { ...OFF, subtitles: true, animatedCaptions: true, socialCaptions: true, hashtags: true, viralScore: true, reframe: true, hookDetection: true };
  if (mode === "manual") return { ...OFF, subtitles: true, animatedCaptions: true, reframe: true };
  return { ...OFF };
}

/** Whether a switch means anything in a mode (a score or a hook only exist for detected moments). */
export function enhancementAvailable(mode: ClipMode, key: EnhancementKey): boolean {
  if (key === "viralScore" || key === "hookDetection") return mode === "ai";
  return true;
}

/** The switches that actually apply: unavailable ones off, animated subtitles only with subtitles, Raw Split all off. */
export function effectiveEnhancements(mode: ClipMode, e: Enhancements, raw = false): Enhancements {
  if (raw && mode === "split") return { ...OFF };
  const out = { ...e };
  for (const k of ENHANCEMENTS) if (!enhancementAvailable(mode, k)) out[k] = false;
  if (!out.subtitles) out.animatedCaptions = false;
  return out;
}

export function enhancementsOf(input: unknown, mode: ClipMode): Enhancements {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const base = defaultEnhancements(mode);
  for (const k of ENHANCEMENTS) if (typeof o[k] === "boolean") base[k] = o[k] as boolean;
  return base;
}

/* ------------------------------------------------------------------ split settings */

export const PART_MIN_SEC = 5;
export const PART_MAX_SEC = 600;
export const PARTS_MIN = 2;
export const PARTS_MAX = 120;
export const TARGET_SEC_MIN = 10;
export const TARGET_SEC_MAX = PART_MAX_SEC;
/** How far a smart boundary may move from the even split point, at most (seconds). */
export const SMART_SHIFT_MAX = 6;
/** A boundary this close to a key frame moves onto it, so the part can be cut without re-encoding. */
export const KEYFRAME_SNAP_SEC = 1.0;
/** A cut within this of a key frame counts as on it (a frame at 50 fps). */
export const ON_KEYFRAME_SEC = 0.02;

export type SplitBy = "parts" | "duration";
export interface SplitSettings {
  by: SplitBy;
  parts: number;
  targetSec: number;
  /** Move each split to the nearest pause or sentence end (and key frame), within a few seconds. */
  smart: boolean;
}
export const DEFAULT_SPLIT: SplitSettings = { by: "parts", parts: 10, targetSec: 60, smart: true };

export const OUTPUT_ASPECTS = ["original", "9:16"] as const;
export type OutputAspect = (typeof OUTPUT_ASPECTS)[number];

const int = (v: unknown, lo: number, hi: number, d: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

export function splitOf(input: unknown): SplitSettings {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    by: o.by === "duration" ? "duration" : "parts",
    parts: int(o.parts, PARTS_MIN, PARTS_MAX, DEFAULT_SPLIT.parts),
    targetSec: int(o.targetSec, TARGET_SEC_MIN, TARGET_SEC_MAX, DEFAULT_SPLIT.targetSec),
    smart: typeof o.smart === "boolean" ? o.smart : true,
  };
}

/** The most parts a video of this length can have (each at least PART_MIN_SEC). */
export const maxPartsFor = (duration: number) => Math.max(1, Math.min(PARTS_MAX, Math.floor(duration / PART_MIN_SEC)));
/** The fewest parts so none runs over PART_MAX_SEC. */
export const minPartsFor = (duration: number) => Math.max(1, Math.ceil(duration / PART_MAX_SEC - 1e-9));

/** How many parts the settings make of this video: 8 min in 10 parts is 10; 10 min at 60 s is 10. */
export function partCountFor(duration: number, s: SplitSettings): number {
  if (!(duration > 0)) return 0;
  const want = s.by === "parts" ? s.parts : Math.round(duration / s.targetSec) || 1;
  return Math.min(maxPartsFor(duration), Math.max(minPartsFor(duration), want));
}

/** Seconds per part when split evenly. */
export const perPartSec = (duration: number, parts: number) => (parts > 0 ? duration / parts : 0);

/** The even split points (inside the video, not 0 or the end). */
export function evenCuts(duration: number, parts: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < parts; i++) out.push(round3((duration * i) / parts));
  return out;
}

/** A place a split may move to: a sentence end or a pause. `score` 0..1 (1 = a clear sentence end or long pause). */
export type Boundary = { at: number; score: number };

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The nearest key frame to `t`, or null when there is none within `tol`. `kf` is sorted. */
export function nearestKeyframe(kf: readonly number[], t: number, tol = KEYFRAME_SNAP_SEC): number | null {
  if (!kf.length) return null;
  let lo = 0;
  let hi = kf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (kf[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  let best: number | null = null;
  for (const i of [lo - 1, lo]) {
    const k = kf[i];
    if (k === undefined) continue;
    if (Math.abs(k - t) <= tol && (best === null || Math.abs(k - t) < Math.abs(best - t))) best = k;
  }
  return best;
}

/**
 * Smart split points: each even point moves to the best pause or sentence end within a few seconds (never so far a
 * part falls under PART_MIN_SEC or runs out of order), then onto a nearby key frame when there is one, so the part can
 * be copied without re-encoding. With no boundary near, the even point stays.
 */
export function smartCuts(duration: number, wanted: number, o: { boundaries?: readonly Boundary[]; keyframes?: readonly number[]; smart?: boolean } = {}): number[] {
  // Never more parts than the length holds at PART_MIN_SEC each.
  const parts = Math.max(1, Math.min(Math.round(wanted), maxPartsFor(duration)));
  const even = evenCuts(duration, parts);
  const per = perPartSec(duration, parts);
  const w = Math.min(SMART_SHIFT_MAX, per * 0.15);
  const kf = [...(o.keyframes ?? [])].filter((k) => Number.isFinite(k)).sort((a, b) => a - b);
  const bounds = [...(o.boundaries ?? [])].filter((b) => Number.isFinite(b.at)).sort((a, b) => a.at - b.at);
  const out: number[] = [];
  for (let i = 0; i < even.length; i++) {
    const ideal = even[i]!;
    const lo = (i ? out[i - 1]! : 0) + PART_MIN_SEC;
    const hi = duration - (even.length - i) * PART_MIN_SEC;
    let at = ideal;
    if (o.smart !== false && w > 0) {
      let best = -Infinity;
      for (const b of bounds) {
        if (b.at < ideal - w) continue;
        if (b.at > ideal + w) break;
        if (b.at < lo || b.at > hi) continue;
        const v = Math.max(0, Math.min(1, b.score)) - 0.5 * (Math.abs(b.at - ideal) / w);
        if (v > best) (best = v), (at = b.at);
      }
    }
    if (o.smart !== false) {
      const k = nearestKeyframe(kf, at, Math.min(KEYFRAME_SNAP_SEC, w || KEYFRAME_SNAP_SEC));
      if (k !== null && k >= lo && k <= hi) at = k;
    }
    out.push(round3(Math.min(hi, Math.max(lo, at))));
  }
  return out;
}

export type Part = { seq: number; start: number; end: number };

/** Split points -> parts that cover the whole video, end to end. */
export function partsFromCuts(duration: number, cuts: readonly number[]): Part[] {
  const pts = [0, ...cuts, round3(duration)];
  const out: Part[] = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push({ seq: i + 1, start: pts[i]!, end: pts[i + 1]! });
  return out;
}

export const cutsOf = (parts: readonly Part[]) => parts.slice(1).map((p) => p.start);

/** One split point moved by hand, kept between its neighbours with room for the shortest part. */
export function moveCut(cuts: readonly number[], i: number, at: number, duration: number): number[] {
  if (i < 0 || i >= cuts.length) return [...cuts];
  const lo = (i ? cuts[i - 1]! : 0) + PART_MIN_SEC;
  const hi = (i + 1 < cuts.length ? cuts[i + 1]! : duration) - PART_MIN_SEC;
  if (lo > hi) return [...cuts];
  const out = [...cuts];
  out[i] = round3(Math.min(hi, Math.max(lo, at)));
  return out;
}

/** A new split point, when it leaves room for the shortest part on both sides. */
export function addCut(cuts: readonly number[], at: number, duration: number): number[] {
  if (cuts.length + 1 >= PARTS_MAX) return [...cuts];
  const pts = [0, ...cuts, duration];
  const t = round3(at);
  for (let i = 0; i + 1 < pts.length; i++) {
    if (t > pts[i]! && t < pts[i + 1]!) {
      if (t - pts[i]! < PART_MIN_SEC || pts[i + 1]! - t < PART_MIN_SEC) return [...cuts];
      return [...cuts.slice(0, i), t, ...cuts.slice(i)];
    }
  }
  return [...cuts];
}

/** A split point taken out: the parts on both sides become one (refused when that part would run too long). */
export function removeCut(cuts: readonly number[], i: number, duration: number): number[] {
  if (i < 0 || i >= cuts.length) return [...cuts];
  const before = i ? cuts[i - 1]! : 0;
  const after = i + 1 < cuts.length ? cuts[i + 1]! : duration;
  if (after - before > PART_MAX_SEC) return [...cuts];
  return [...cuts.slice(0, i), ...cuts.slice(i + 1)];
}

/** Why these parts are not one continuous cover of the video, or null. Never reordered, skipped or repeated. */
export function splitProblem(parts: readonly { start: number; end: number }[], duration: number): string | null {
  if (!parts.length) return "Add at least one part.";
  if (parts.length > PARTS_MAX) return `A video splits into ${PARTS_MAX} parts at most.`;
  if (Math.abs(parts[0]!.start) > 0.05) return "Part 1 has to start at the beginning of the video.";
  if (Math.abs(parts[parts.length - 1]!.end - duration) > 0.5) return "The last part has to run to the end of the video.";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const len = p.end - p.start;
    if (!(len >= PART_MIN_SEC - 0.01)) return `Part ${i + 1} is shorter than ${PART_MIN_SEC} seconds.`;
    if (len > PART_MAX_SEC + 0.01) return `Part ${i + 1} is longer than ${PART_MAX_SEC / 60} minutes.`;
    if (i && Math.abs(p.start - parts[i - 1]!.end) > 0.001) return `Part ${i + 1} doesn't start where part ${i} ends.`;
  }
  return null;
}

/* ------------------------------------------------------------------ boundaries found on the device (no AI) */

/** A pause shorter than this is a breath inside a sentence, not a place to cut. */
export const PAUSE_MIN_SEC = 0.35;
/** A pause this long or longer scores 1. */
export const PAUSE_FULL_SEC = 1.2;

/**
 * Pauses in the soundtrack, from its loudness sampled `hz` times a second (0..1 peaks, read on the device): each run
 * of quiet (under a quarter of the median level, and under `floor`) at least PAUSE_MIN_SEC long. The cut goes in the
 * middle of the pause; a longer pause scores higher. No sound at all gives no pauses.
 */
export function pausesOf(levels: ArrayLike<number>, hz: number, o: { floor?: number } = {}): Boundary[] {
  return quietRuns(levels, hz, o.floor)
    .filter((r) => r.to - r.from >= PAUSE_MIN_SEC - 1e-9)
    .map((r) => ({ at: round3((r.from + r.to) / 2), score: round3(Math.min(1, 0.4 + (0.6 * (r.to - r.from - PAUSE_MIN_SEC)) / (PAUSE_FULL_SEC - PAUSE_MIN_SEC))) }));
}

/** Runs of quiet in the levels (under a quarter of the median, and under `floor`), in seconds. No sound: none. */
function quietRuns(levels: ArrayLike<number>, hz: number, floor = 0.02): Span[] {
  const n = levels.length;
  if (!n || !(hz > 0)) return [];
  const sorted = Array.from(levels).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  if (!(median > 0)) return [];
  const quiet = Math.min(floor, median * 0.25);
  const out: Span[] = [];
  let from = -1;
  for (let i = 0; i <= n; i++) {
    const q = i < n && levels[i]! <= quiet;
    if (q && from < 0) from = i;
    if (!q && from >= 0) {
      out.push({ from: from / hz, to: i / hz });
      from = -1;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ silence removal (on the device, no AI) */

/** Only a pause at least this long is cut out; a shorter one is the rhythm of speech. */
export const SILENCE_CUT_MIN_SEC = 0.8;
/** Quiet left on each side of a cut, so no word loses its first or last sound. */
export const SILENCE_PAD_SEC = 0.2;
/** Seconds, from..to. */
export type Span = { from: number; to: number };

/** The long pauses to cut, in source seconds, each with SILENCE_PAD_SEC of quiet left on both sides. */
export function silencesOf(levels: ArrayLike<number>, hz: number, o: { floor?: number; minSec?: number; pad?: number } = {}): Span[] {
  const min = o.minSec ?? SILENCE_CUT_MIN_SEC;
  const pad = o.pad ?? SILENCE_PAD_SEC;
  return quietRuns(levels, hz, o.floor)
    .filter((r) => r.to - r.from >= min - 1e-9)
    .map((r) => ({ from: round3(r.from + pad), to: round3(r.to - pad) }))
    .filter((r) => r.to - r.from > 0.05);
}

/**
 * What a clip keeps once its long pauses are cut: spans in clip time (0 is the clip's start), in order. With no pause
 * inside, the whole clip; a clip that is all pause keeps all of it rather than vanish.
 */
export function keepSpans(start: number, end: number, silences: readonly Span[]): Span[] {
  const out: Span[] = [];
  let cur = start;
  for (const s of [...silences].sort((a, b) => a.from - b.from)) {
    if (s.to <= cur || s.from >= end) continue;
    const a = Math.max(cur, s.from);
    if (a - cur > 0.05) out.push({ from: round3(cur - start), to: round3(a - start) });
    cur = Math.min(end, Math.max(cur, s.to));
  }
  if (end - cur > 0.05) out.push({ from: round3(cur - start), to: round3(end - start) });
  return out.length ? out : [{ from: 0, to: round3(end - start) }];
}

export const keptLength = (spans: readonly Span[]) => round3(spans.reduce((n, s) => n + (s.to - s.from), 0));

/** A clip-time moment in the shorter clip: where it lands, or null when it falls inside a cut. */
export function throughCuts(spans: readonly Span[], t: number): number | null {
  let out = 0;
  for (const s of spans) {
    if (t < s.from - 1e-6) return null;
    if (t <= s.to + 1e-6) return round3(out + Math.min(t, s.to) - s.from);
    out += s.to - s.from;
  }
  return null;
}

/** A subtitle line in the shorter clip: a start inside a cut moves to the next kept moment, an end to the last one. */
export function lineThroughCuts(spans: readonly Span[], start: number, end: number): { start: number; end: number } | null {
  let a: number | null = null;
  let b: number | null = null;
  let out = 0;
  for (const s of spans) {
    const lo = Math.max(start, s.from);
    const hi = Math.min(end, s.to);
    if (hi > lo) {
      if (a === null) a = out + lo - s.from;
      b = out + hi - s.from;
    }
    out += s.to - s.from;
  }
  return a !== null && b !== null && b - a > 0.05 ? { start: round3(a), end: round3(b) } : null;
}

/**
 * Scene changes from the key frames alone: encoders put key frames on a steady beat and add one where the picture
 * cuts. A key frame off that beat (more than a quarter of the usual gap from the next beat) reads as a scene change.
 */
export function sceneCutsOf(keyframes: readonly number[]): Boundary[] {
  const kf = [...keyframes].filter((k) => Number.isFinite(k)).sort((a, b) => a - b);
  if (kf.length < 4) return [];
  const gaps = kf.slice(1).map((k, i) => k - kf[i]!).sort((a, b) => a - b);
  const beat = gaps[Math.floor(gaps.length / 2)]!;
  if (!(beat > 0.2)) return [];
  const out: Boundary[] = [];
  for (let i = 1; i < kf.length; i++) {
    const gap = kf[i]! - kf[i - 1]!;
    if (gap < beat * 0.75) out.push({ at: kf[i]!, score: 0.6 });
  }
  return out;
}

/** Sentence ends from a transcript (words with times): the gap after a word ending in . ! or ?, scored like a pause. */
export function sentenceEndsOf(words: readonly { w?: string; text?: string; s?: number; e?: number; start?: number; end?: number }[]): Boundary[] {
  const out: Boundary[] = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i]!;
    const b = words[i + 1]!;
    const text = (a.w ?? a.text ?? "").trim();
    const end = a.e ?? a.end;
    const next = b.s ?? b.start;
    if (!/[.!?]["')\]]*$/.test(text) || typeof end !== "number" || typeof next !== "number") continue;
    const gap = Math.max(0, next - end);
    out.push({ at: round3(end + gap / 2), score: round3(Math.min(1, 0.7 + gap)) });
  }
  return out;
}

/** Every kind of boundary together; where two land within 0.3 s the stronger one stays. */
export function mergeBoundaries(...lists: readonly (readonly Boundary[])[]): Boundary[] {
  const all = lists.flat().filter((b) => Number.isFinite(b.at)).sort((a, b) => a.at - b.at);
  const out: Boundary[] = [];
  for (const b of all) {
    const last = out[out.length - 1];
    if (last && b.at - last.at < 0.3) {
      if (b.score > last.score) out[out.length - 1] = b;
    } else out.push(b);
  }
  return out;
}

/** The nearest clip shape to the source's own frame (for the parts that keep it, if a server has to make one). */
export function nearestAspect(width: number, height: number): "9:16" | "1:1" | "16:9" {
  const r = width > 0 && height > 0 ? width / height : 9 / 16;
  if (r > 1.25) return "16:9";
  if (r < 0.8) return "9:16";
  return "1:1";
}

/* ------------------------------------------------------------------ manual ranges */

export type Range = { id: string; start: number; end: number };

/** Why a hand-set range can't be a clip, or null. */
export function rangeProblem(r: { start: number; end: number }, duration: number): string | null {
  if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end <= r.start) return "A clip needs a start before its end.";
  if (r.end > duration + 0.5) return "The clip runs past the end of the video.";
  const len = r.end - r.start;
  if (len < PART_MIN_SEC - 0.01) return `A clip is at least ${PART_MIN_SEC} seconds.`;
  if (len > PART_MAX_SEC + 0.01) return `A clip is at most ${PART_MAX_SEC / 60} minutes.`;
  return null;
}

export function trimRange(list: readonly Range[], id: string, start: number, end: number, duration: number): Range[] {
  return list.map((r) => (r.id === id ? { ...r, start: round3(Math.max(0, Math.min(start, duration))), end: round3(Math.max(0, Math.min(end, duration))) } : r));
}

/** Two clips become one, spanning both, in the first one's place. */
export function mergeRanges(list: readonly Range[], a: string, b: string): Range[] {
  const x = list.find((r) => r.id === a);
  const y = list.find((r) => r.id === b);
  if (!x || !y || a === b) return [...list];
  const merged = { id: x.id, start: Math.min(x.start, y.start), end: Math.max(x.end, y.end) };
  if (merged.end - merged.start > PART_MAX_SEC) return [...list];
  return list.filter((r) => r.id !== b).map((r) => (r.id === a ? merged : r));
}

export function moveRange(list: readonly Range[], from: number, to: number): Range[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const out = [...list];
  const [r] = out.splice(from, 1);
  out.splice(to, 0, r!);
  return out;
}

/** Split one clip in two at `at` (both halves at least PART_MIN_SEC), the second right after the first. */
export function splitRange(list: readonly Range[], id: string, at: number, newId: string): Range[] {
  const i = list.findIndex((r) => r.id === id);
  const r = list[i];
  if (!r || at - r.start < PART_MIN_SEC || r.end - at < PART_MIN_SEC) return [...list];
  return [...list.slice(0, i), { ...r, end: round3(at) }, { id: newId, start: round3(at), end: r.end }, ...list.slice(i + 1)];
}

/* ------------------------------------------------------------------ names and labels */

/** "Part 01" (three digits from 100 parts). */
export const partName = (seq: number, total: number) => `Part ${String(seq).padStart(total >= 100 ? 3 : 2, "0")}`;
/** The optional series line for a post: "Part 1 of 10". */
export const seriesTag = (seq: number, total: number) => `Part ${seq} of ${total}`;

/** The series line on top of the creator's own caption, never instead of it, and never twice. */
export function withSeriesTag(caption: string | null | undefined, seq: number, total: number): string {
  const tag = seriesTag(seq, total);
  const own = (caption ?? "").trim();
  // Already tagged: "Part 1 of 10" counts, "Part 1 of 100" does not (R1590 review #8).
  if (own.startsWith(tag) && !/\d/.test(own.charAt(tag.length))) return own;
  return own ? `${tag}\n\n${own}` : tag;
}

/** The main button: "Generate 10 Parts", "Generate AI Clips", "Export 3 Selected Clips". */
export function generateLabel(mode: ClipMode, count: number, raw = false): string {
  if (mode === "ai") return "Generate AI Clips";
  if (mode === "split") return count > 0 ? `${raw ? "Split into" : "Generate"} ${count} ${count === 1 ? "Part" : "Parts"}` : raw ? "Split Video" : "Generate Parts";
  return count > 0 ? `Export ${count} Selected ${count === 1 ? "Clip" : "Clips"}` : "Export Selected Clips";
}

/** About how many clips a video gives in each mode, for the upload summary. */
export function estimateClips(mode: ClipMode, duration: number, o: { target?: number; split?: SplitSettings; ranges?: number } = {}): number {
  if (!(duration > 0)) return 0;
  if (mode === "split") return partCountFor(duration, o.split ?? DEFAULT_SPLIT);
  if (mode === "manual") return o.ranges ?? 0;
  return Math.max(0, Math.min(o.target ?? 5, Math.floor(duration / 50)));
}

/* ------------------------------------------------------------------ what runs */

export interface ModeConfig {
  mode: ClipMode;
  enhance: Enhancements;
  raw: boolean;
  output: OutputAspect;
}

/** Whether the video needs to be transcribed (an AI call per chunk). Split points never need it. */
export function needsTranscript(c: ModeConfig): boolean {
  const e = effectiveEnhancements(c.mode, c.enhance, c.raw);
  if (c.mode === "ai") return true;
  return e.subtitles || e.socialCaptions || e.hashtags;
}

/** The AI work a run does, in words, so nothing runs unseen. Empty = none. */
export function aiWork(c: ModeConfig): string[] {
  const e = effectiveEnhancements(c.mode, c.enhance, c.raw);
  const out: string[] = [];
  if (needsTranscript(c)) out.push("transcription");
  if (c.mode === "ai") out.push("moment detection");
  if (c.mode === "ai" && e.hookDetection) out.push("hook writing");
  if (e.socialCaptions) out.push("post captions");
  if (e.hashtags) out.push("hashtags");
  return out;
}

/** Anything drawn into, or cut out of, the picture: a part with none of these may be copied as it is. */
export function changesPicture(c: ModeConfig): boolean {
  const e = effectiveEnhancements(c.mode, c.enhance, c.raw);
  return e.subtitles || e.branding || e.music || e.silenceRemoval;
}

export type RenderPath = { path: "remux" | "encode"; reason: string };

/**
 * How a part is made on the device. A straight copy of the original (no quality lost, fast) when the output keeps the
 * original frame, nothing is drawn in or cut out, the file's codecs can be copied and both cuts sit on key frames;
 * otherwise it is encoded again, frame-accurate.
 */
export function renderPath(part: { start: number; end: number }, c: ModeConfig, o: { duration: number; keyframes: readonly number[] | null; copyable: boolean }): RenderPath {
  if (c.output !== "original") return { path: "encode", reason: "Reframed to 9:16." };
  if (changesPicture(c)) return { path: "encode", reason: "Subtitles, branding, music or silence removal are drawn in." };
  if (!o.copyable) return { path: "encode", reason: "This file's format can't be copied as it is." };
  if (!o.keyframes) return { path: "encode", reason: "The file's key frames couldn't be read." };
  const on = (t: number) => t <= ON_KEYFRAME_SEC || nearestKeyframe(o.keyframes!, t, ON_KEYFRAME_SEC) !== null;
  if (!on(part.start)) return { path: "encode", reason: "Its start isn't on a key frame, so it's re-encoded to cut exactly." };
  if (part.end < o.duration - ON_KEYFRAME_SEC && !on(part.end)) return { path: "encode", reason: "Its end isn't on a key frame, so it's re-encoded to cut exactly." };
  return { path: "remux", reason: "Copied from the original, with no quality lost." };
}

export const CLIP_FLOOR_P = 1080;
const TIERS = [720, 1080, 1440, 2160] as const;
export type OutP = (typeof TIERS)[number];

/** The picture's short side after the output's crop: a 9:16 frame cut from a landscape video is as wide as height * 9/16. */
export function croppedShort(source: { width: number; height: number }, output: OutputAspect): number {
  return output === "9:16" ? Math.min(source.width, (source.height * 9) / 16) : Math.min(source.width, source.height);
}

/**
 * The export size (its short side, like the editor's p) a re-encode makes: the smallest size that holds all of the
 * source's own detail, never under the 1080 clips always had, and never over `capP` (what the device was checked for,
 * within the plan). A 4K source on a checked 4K device stays 4K.
 */
export function keepQualityP(source: { width: number; height: number }, output: OutputAspect, capP: number): OutP {
  const allowed = TIERS.filter((t) => t <= capP);
  if (!allowed.length) return 720;
  const short = croppedShort(source, output);
  const floor = allowed.filter((t) => t <= CLIP_FLOOR_P).pop() ?? allowed[0]!;
  const holds = allowed.find((t) => t >= short - 8) ?? allowed[allowed.length - 1]!;
  return Math.max(floor, holds) as OutP;
}

const evenPx = (n: number) => Math.max(2, 2 * Math.round(n / 2));

/** A part that keeps the source's frame, encoded again: its own size, or scaled down so its short side fits `capP`. */
export function encodeSize(source: { width: number; height: number }, capP: number): { width: number; height: number } {
  const short = Math.min(source.width, source.height);
  const k = short > capP ? capP / short : 1;
  return { width: evenPx(source.width * k), height: evenPx(source.height * k) };
}

/* ------------------------------------------------------------------ saved preferences */

export interface ClipPrefs {
  mode: ClipMode;
  /** Each mode keeps its own switches, so Split never inherits AI's silence removal. */
  enhance: Record<ClipMode, Enhancements>;
  split: SplitSettings;
  output: Record<ClipMode, OutputAspect>;
  raw: boolean;
  /** Branding: the words in the corner (a handle or a name). */
  brandText: string;
  /** Background music: a track in the Media Library, and how loud under the voice (0.05..0.6). */
  music: { mediaId: string | null; name: string | null; volume: number };
}

export const DEFAULT_PREFS: ClipPrefs = {
  mode: "ai",
  enhance: { ai: defaultEnhancements("ai"), split: defaultEnhancements("split"), manual: defaultEnhancements("manual") },
  split: { ...DEFAULT_SPLIT },
  output: { ai: "9:16", split: "original", manual: "9:16" },
  raw: false,
  brandText: "",
  music: { mediaId: null, name: null, volume: 0.18 },
};

const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;

/** Anything stored or posted -> complete preferences; a bad value takes its default. */
export function prefsOf(input: unknown): ClipPrefs {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const en = (o.enhance && typeof o.enhance === "object" ? o.enhance : {}) as Record<string, unknown>;
  const out = (o.output && typeof o.output === "object" ? o.output : {}) as Record<string, unknown>;
  const mu = (o.music && typeof o.music === "object" ? o.music : {}) as Record<string, unknown>;
  const aspect = (v: unknown, d: OutputAspect): OutputAspect => ((OUTPUT_ASPECTS as readonly string[]).includes(v as string) ? (v as OutputAspect) : d);
  const vol = Number(mu.volume);
  return {
    mode: isClipMode(o.mode) ? o.mode : DEFAULT_PREFS.mode,
    enhance: { ai: enhancementsOf(en.ai, "ai"), split: enhancementsOf(en.split, "split"), manual: enhancementsOf(en.manual, "manual") },
    split: splitOf(o.split),
    output: { ai: aspect(out.ai, "9:16"), split: aspect(out.split, "original"), manual: aspect(out.manual, "9:16") },
    raw: o.raw === true,
    brandText: typeof o.brandText === "string" ? o.brandText.replace(/\s+/g, " ").trim().slice(0, 40) : "",
    music: {
      mediaId: typeof mu.mediaId === "string" && ID_RE.test(mu.mediaId) ? mu.mediaId : null,
      name: typeof mu.name === "string" ? mu.name.slice(0, 120) : null,
      volume: Number.isFinite(vol) ? Math.min(0.6, Math.max(0.05, Math.round(vol * 100) / 100)) : DEFAULT_PREFS.music.volume,
    },
  };
}
