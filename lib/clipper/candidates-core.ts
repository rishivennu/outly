import type { Cue } from "../captions/cues";
import { DEFAULT_SUBTITLE_RULES, joinWords, parseHighlights, type Highlight, type Range, type SubtitleRules, type Word } from "../captions/subtitle-engine";
import { CANDIDATES_MAX, type ClipSettings } from "./settings-core";

/**
 * R1321: candidate moments and their ranking. The detector (Gemini over the subtitles, or the creator's own words)
 * proposes ranges; this file scores every one of them the same way, deterministically, so the order the creator sees
 * can be explained line by line and reproduced in a test. The personal part comes from the creator's own lifts
 * (lib/intelligence) and is a small weight, never the whole score.
 */

export const KINDS = ["hook", "insight", "story", "punchline", "takeaway", "text", "manual"] as const;
export type Kind = (typeof KINDS)[number];

export interface CandidateScores {
  hook: number;
  selfContained: number;
  length: number;
  density: number;
  personal: number;
  total: number;
}

export const WEIGHTS = { hook: 0.3, selfContained: 0.25, length: 0.2, density: 0.1, personal: 0.15 } as const;

/** What the creator's own history says, when it says anything (null = no personal signal, scored neutral). */
export interface PersonalHints {
  /** Lift of posts with a written hook vs without, percent; null when unknown. */
  hookLiftPct: number | null;
  /** Lift of videos under 30 s vs longer, percent; null when unknown. */
  shortVideoLiftPct: number | null;
}

export const NO_HINTS: PersonalHints = { hookLiftPct: null, shortVideoLiftPct: null };

export interface ScoredCandidate extends Range {
  kind: Kind;
  title: string;
  reason: string;
  scores: CandidateScores;
  score: number;
  source: "ai" | "text" | "manual";
  rank: number;
}

/** Length sweet spot per platform (seconds): where its short-form feed rewards a clip that holds to the end. */
const SWEET: Record<string, number> = { instagram: 30, tiktok: 30, youtube: 45, facebook: 40, linkedin: 45, x: 30, threads: 30, bluesky: 30, telegram: 45 };
export function sweetSpot(s: Pick<ClipSettings, "platforms" | "minSec" | "maxSec">): number {
  const list = s.platforms.map((p) => SWEET[p] ?? 35);
  const avg = Math.round(list.length ? list.reduce((a, b) => a + b, 0) / list.length : 35);
  // R1508: a window the platforms' own spot falls outside of (45 to 55 s against their 35) aims at its middle, never
  // at its edge, so the default Short is about 50 s and not pinned to 45.
  return avg >= s.minSec && avg <= s.maxSec ? avg : Math.round((s.minSec + s.maxSec) / 2);
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const HOOK_WORDS = /\b(why|how|never|secret|mistake|stop|best|worst|nobody|everyone|truth|wrong|actually|biggest|only|first|last|free|proof|warning)\b/i;
const STORY_WORDS = /\b(when i|one day|years? ago|i remember|story|happened|back then|the time)\b/i;
const TAKEAWAY_WORDS = /\b(so remember|the lesson|takeaway|in short|bottom line|that's why|which means|the point is)\b/i;
const INSIGHT_WORDS = /\b(step|because|means|the reason|here's how|the way|works|rule|tip)\b|\d/i;

// A word belongs to the range its middle falls in: the pads at both ends never pull in the word before or after.
export const wordsIn = (words: Word[], r: Range): Word[] => words.filter((w) => (w.s + w.e) / 2 >= r.start && (w.s + w.e) / 2 <= r.end);
export const textOf = (words: Word[], r: Range): string => joinWords(wordsIn(words, r));

/** Score 0..1 for how the first seconds grab: a question, a number, "you", a hook word, each counts. */
export function hookScore(opening: string): number {
  const o = opening.trim();
  if (!o) return 0;
  let s = 0;
  if (/\?/.test(o)) s += 0.35;
  if (/\d/.test(o)) s += 0.25;
  if (/\byou(r|'re)?\b/i.test(o)) s += 0.2;
  if (HOOK_WORDS.test(o)) s += 0.3;
  if (o.split(/\s+/).length <= 12) s += 0.1; // a short opening line lands faster
  return r3(clamp01(s));
}

/** Score 0..1 for standing on its own: starts where a line starts, ends where a sentence ends. */
export function selfContainedScore(r: Range, cues: Cue[]): number {
  if (!cues.length) return 0.5;
  const startsOnLine = cues.some((c) => Math.abs(c.start - r.start) <= 0.3);
  const endCue = cues.find((c) => Math.abs(c.end - r.end) <= 0.3);
  const endsSentence = !!endCue && /[.!?]["')]?\s*$/.test(endCue.text.trim());
  return r3((startsOnLine ? 0.5 : 0) + (endCue ? 0.25 : 0) + (endsSentence ? 0.25 : 0));
}

export function lengthScore(durationSec: number, sweet: number): number {
  if (!(sweet > 0) || !(durationSec > 0)) return 0;
  return r3(clamp01(1 - Math.abs(durationSec - sweet) / sweet));
}

/** Words per second against a spoken pace of 2.5: a range full of silence scores low. */
export function densityScore(wordCount: number, durationSec: number): number {
  if (!(durationSec > 0)) return 0;
  return r3(clamp01(wordCount / durationSec / 2.5));
}

export function personalScore(h: PersonalHints, hook: number, durationSec: number): number {
  let s = 0.5;
  if (h.hookLiftPct !== null) s += h.hookLiftPct > 0 ? (hook >= 0.5 ? 0.25 : -0.1) : hook >= 0.5 ? -0.05 : 0.1;
  if (h.shortVideoLiftPct !== null) s += (h.shortVideoLiftPct > 0) === durationSec < 30 ? 0.25 : -0.1;
  return r3(clamp01(s));
}

export function kindOf(text: string, source: "ai" | "text" | "manual"): Kind {
  if (source !== "ai") return source;
  const t = text.trim();
  const opening = t.split(/\s+/).slice(0, 12).join(" ");
  if (/\?/.test(opening)) return "hook";
  if (STORY_WORDS.test(t)) return "story";
  if (TAKEAWAY_WORDS.test(t)) return "takeaway";
  if (/[!?]\s*$/.test(t) && t.length < 160) return "punchline";
  if (INSIGHT_WORDS.test(t)) return "insight";
  return "hook";
}

export function scoreOf(parts: Omit<CandidateScores, "total">): CandidateScores {
  const total = r3(parts.hook * WEIGHTS.hook + parts.selfContained * WEIGHTS.selfContained + parts.length * WEIGHTS.length + parts.density * WEIGHTS.density + parts.personal * WEIGHTS.personal);
  return { ...parts, total };
}

export interface ScoreContext {
  cues: Cue[];
  words: Word[];
  settings: ClipSettings;
  hints?: PersonalHints;
  /** Source length in seconds: a fitted range never runs past it. */
  duration?: number;
  /** R1508: the job's own sweet spot when `settings` carries a wider window (a range set by hand, 8 to 90 s). */
  sweet?: number;
}

/** Plain words for why a candidate ranks where it does, from its own scores. */
export function reasonOf(s: CandidateScores, durationSec: number, sweet: number): string {
  const bits: string[] = [];
  bits.push(s.hook >= 0.6 ? "opens strong" : s.hook >= 0.3 ? "a fair opening" : "a slow opening");
  bits.push(s.selfContained >= 0.75 ? "stands on its own" : s.selfContained >= 0.5 ? "starts clean" : "cuts mid-thought");
  bits.push(Math.abs(durationSec - sweet) <= 5 ? `${Math.round(durationSec)} s, right at the sweet spot` : `${Math.round(durationSec)} s against a ${sweet} s sweet spot`);
  if (s.personal >= 0.7) bits.push("matches what works for you");
  else if (s.personal <= 0.35) bits.push("unlike what has worked for you");
  return bits.join(", ") + ".";
}

/** One range scored in the context; title and source as given. */
export function scoreCandidate(r: Range & { title?: string; why?: string }, source: "ai" | "text" | "manual", ctx: ScoreContext): Omit<ScoredCandidate, "rank"> {
  const dur = r.end - r.start;
  const ws = wordsIn(ctx.words, r);
  const text = joinWords(ws);
  const opening = joinWords(ws.slice(0, 12));
  const sweet = ctx.sweet ?? sweetSpot(ctx.settings);
  const hook = hookScore(opening || text);
  const scores = scoreOf({ hook, selfContained: selfContainedScore(r, ctx.cues), length: lengthScore(dur, sweet), density: densityScore(ws.length, dur), personal: personalScore(ctx.hints ?? NO_HINTS, hook, dur) });
  const fallbackTitle = (text.split(/[.!?]/)[0] || "Moment").trim().split(/\s+/).slice(0, 8).join(" ");
  const title = (plainCopy(r.title ?? "") || fallbackTitle || "Moment").slice(0, 80);
  const own = reasonOf(scores, dur, sweet);
  const why = plainCopy(r.why ?? "").replace(/[.\s]+$/, "");
  const reason = (why ? `${why}. ${own.charAt(0).toUpperCase()}${own.slice(1)}` : own).slice(0, 300);
  return { start: r.start, end: r.end, kind: kindOf(text, source), title, reason, scores, score: scores.total, source };
}

const overlap = (a: Range, b: Range) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
/** R1508: two moments may share at most this share of the shorter one (7.5 s of a 50 s clip); more is one moment twice. */
export const SHARED_MAX = 0.15;

/** Copy the creator reads carries no em or en dash: a range of numbers reads "to", any other dash becomes a comma. */
export function plainCopy(t: string): string {
  return t
    .replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, "$1 to $2")
    .replace(/\s*[\u2013\u2014]+\s*/g, ", ")
    .replace(/,\s*([,.!?;:])/g, "$1")
    .replace(/^[,\s]+/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const stem = (w: string) => w.slice(0, 5);
/** The words of a title or reason that say what the moment is about (no filler, no short words), as stems. */
export function copyWords(t: string): Set<string> {
  const out = new Set<string>();
  for (const w of t.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 4 && !STOP.has(w) && !COPY_STOP.has(w)) out.add(stem(w));
  return out;
}
/** Words a model uses about any moment; they say nothing about which one. */
const COPY_STOP = new Set("moment clip clips video viewers viewer audience gives shows explains shares makes turns opens offers reason reasons immediate strong clear simple real vivid specific powerful framing frames reframes proves proving".split(" "));

/**
 * A model's title and reason describe words it read somewhere in the transcript; they belong on a range only when
 * those words are spoken inside it: half of the reason's telling words in the range's own text, or half of the
 * title's and a third of the reason's. A title is often a summary in words nobody said, the reason rarely is.
 */
export function copyFits(copy: { title?: string; why?: string }, text: string): boolean {
  const own = copyWords(text);
  const share = (set: Set<string>) => {
    if (!set.size) return null;
    let n = 0;
    for (const w of set) if (own.has(w)) n++;
    return n / set.size;
  };
  const t = share(copyWords(copy.title ?? ""));
  const w = share(copyWords(copy.why ?? ""));
  if (t === null && w === null) return true;
  if (w === null) return t !== null && t >= 0.5;
  return w >= 0.5 || (t !== null && t >= 0.5 && w >= 0.34);
}

/** "right", "and", "so", "but", "because", "or": the first word of a clip must not carry on the clause before it. */
const CONNECTIVE = /^(right|and|so|but|because|or)[,.!?]*$/i;
const TAG = /^right[,.!?]*$/i;
/** A gap between two words this long is a real pause: a clip may open after it. */
/** Two moments share less than this many seconds and still count as different moments. */
export const TAKEN_OVERLAP_SEC = 0.5;

/** The first moment of `pool` (best first) that still fits once re-fitted and overlaps none of `taken`. */
export function nextMoment<T extends Range>(pool: readonly T[], taken: readonly Range[], fit: (r: Range) => Range | null): { from: T; range: Range } | null {
  for (const p of pool) {
    const range = fit(p);
    if (range && !taken.some((t) => overlap(t, range) > TAKEN_OVERLAP_SEC)) return { from: p, range };
  }
  return null;
}

export const START_PAUSE = 0.35;
const endsWord = (w: Word) => SENTENCE_END.test(w.w.trim());

/**
 * R1361 cycle 4: a clip opens after a sentence end or a real pause in the word timings (START_PAUSE), never on a
 * connective that carries on the clause before: "right" needs a sentence end before it, "and", "so", "but", "because"
 * and "or" a sentence end or a pause as long as one (SENTENCE_GAP). When the fitted start is not clean the
 * start moves back to the nearest clean word if the clip stays within maxSec; otherwise the moment is dropped (null).
 * Without word timings the range is left as it is.
 */
export function cleanStart(r: Range, words: Word[], maxSec: number): Range | null {
  const ws = words.filter((w) => w.e > w.s).slice().sort((a, b) => a.s - b.s);
  // The first word the clip plays: the pad before it is a few hundredths, so a word that ends there is not it.
  let i = ws.findIndex((w) => (w.s + w.e) / 2 >= r.start);
  if (i < 0 || !ws.length) return r;
  const clean = (k: number) => {
    if (k === 0) return true;
    const prev = ws[k - 1];
    if (endsWord(prev)) return true;
    if (TAG.test(ws[k].w)) return false;
    return ws[k].s - prev.e >= (CONNECTIVE.test(ws[k].w) ? SENTENCE_GAP : START_PAUSE);
  };
  if (clean(i)) return r;
  while (i > 0 && !clean(i)) i--;
  const prevEnd = i > 0 ? ws[i - 1].e : 0;
  const start = Math.round(Math.max(0, ws[i].s - Math.min(HEAD_ROOM, Math.max(0, ws[i].s - prevEnd))) * 100) / 100;
  if (r.end - start > maxSec) return null;
  return { start, end: r.end };
}

/**
 * Fit the ranges to the settings (too short dropped, too long trimmed at the last line end that fits), score them,
 * drop the lower of two that share more than SHARED_MAX (15%) of the shorter one, or say nearly the same words, order by
 * score then time, cap at CANDIDATES_MAX, number them.
 */
export function rankCandidates(ranges: (Range & { title?: string; why?: string; source?: "ai" | "text" | "manual" })[], ctx: ScoreContext): ScoredCandidate[] {
  const { minSec, maxSec } = ctx.settings;
  const fitted: (Range & { title?: string; why?: string; source: "ai" | "text" | "manual" })[] = [];
  for (const r of ranges) {
    if (!Number.isFinite(r.start) || !Number.isFinite(r.end)) continue;
    // R1361: a moment the detector picked opens on a sentence start and closes on a sentence end (with a breath of
    // room for the last word); a hand-set range is the creator's and stays as set, only trimmed to the longest clip.
    // R1508: and inside the window, refitted to the nearest whole-sentence span that is when its own sentences are not.
    const f = r.source === "manual" ? { start: r.start, end: r.end } : fitMoment(r, ctx, minSec, maxSec, ctx.sweet ?? sweetSpot(ctx.settings));
    if (!f) continue;
    let end = f.end;
    if (end - f.start > maxSec) {
      const limit = f.start + maxSec;
      const edge = ctx.cues.filter((c) => c.end <= limit && c.end - f.start >= minSec).map((c) => c.end);
      end = edge.length ? Math.max(...edge) : limit;
    }
    if (end - f.start < minSec) continue;
    const range = { start: Math.round(f.start * 100) / 100, end: Math.round(end * 100) / 100 };
    // The detector's words travel with its range. When fitting moved the range off more than half of what the detector
    // picked, or the words describe talk that is not inside it, they are not this range's words: its own text titles it.
    const kept = r.source === "manual" || (overlap(range, r) >= 0.5 * Math.max(0.01, r.end - r.start) && (!ctx.words.length || copyFits(r, textOf(ctx.words, range))));
    fitted.push({ ...range, title: kept ? r.title : undefined, why: kept ? r.why : undefined, source: r.source ?? "ai" });
  }
  const scored = fitted.map((r) => scoreCandidate(r, r.source, ctx)).sort((a, b) => b.score - a.score || a.start - b.start);
  const kept: Omit<ScoredCandidate, "rank">[] = [];
  const bags = new Map<object, Set<string>>();
  const bag = (c: Range) => {
    let b = bags.get(c);
    if (!b) bags.set(c, (b = new Set(textOf(ctx.words, c).toLowerCase().split(/[^\p{L}\p{N}']+/u).filter((w) => w.length > 2))));
    return b;
  };
  for (const c of scored) {
    const clash = kept.some((k) => overlap(k, c) / Math.min(k.end - k.start, c.end - c.start) > SHARED_MAX || nearSame(bag(k), bag(c)));
    if (!clash) kept.push(c);
    if (kept.length >= CANDIDATES_MAX) break;
  }
  return kept.map((c, i) => ({ ...c, rank: i + 1 }));
}

/** Two moments that say nearly the same words (a point the speaker makes twice): only the better one stays. */
export function nearSame(a: Set<string>, b: Set<string>, limit = 0.8): boolean {
  if (a.size < 8 || b.size < 8) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both) >= limit;
}

const SENTENCE_END = /[.!?\u2026\u0964\u0965]["')\]]*$/;
/** A pause this long between two lines ends a sentence too (transcripts without punctuation). */
export const SENTENCE_GAP = 0.8;
/** Room after the last word so it is not clipped, and before the first one. */
export const TAIL_ROOM = 0.4;
export const HEAD_ROOM = 0.1;

/**
 * R1361: snap a range to whole sentences, or drop it. The start moves back to the start of the sentence it falls in
 * (at most 8 s back; a sentence that began earlier than that is skipped and the clip opens on the next one), the end
 * moves forward to the end of the sentence it falls in, then on to later sentence ends while the clip is shorter than
 * minSec. When no sentence end fits inside maxSec the answer is null: the moment is dropped, never cut mid-sentence.
 * Without any sentence signal (no punctuation, no pauses) every line edge counts. A short pad is added at both ends
 * inside the silence around the lines (never into the next line); when the pads would pass maxSec they shrink, the
 * words never do.
 */
export function fitSentences(r: Range, cues: Cue[], minSec: number, maxSec: number, duration = Infinity): Range | null {
  const list = cues.filter((c) => c.end > c.start).slice().sort((a, b) => a.start - b.start);
  if (!list.length) return { start: r.start, end: r.end };
  const marked = (i: number) => SENTENCE_END.test(list[i].text.trim()) || i === list.length - 1 || list[i + 1].start - list[i].end >= SENTENCE_GAP;
  // A transcript with no punctuation and no pauses says nothing about sentences: its line edges are the best there is.
  const known = list.some((_, i) => i < list.length - 1 && marked(i));
  const endsSentence = (i: number) => !known || marked(i);
  // the first line that overlaps the start, else the next one
  const origin = list.findIndex((c) => c.end > r.start + 0.05);
  if (origin < 0) return null;
  let a = origin;
  while (a > 0 && !endsSentence(a - 1) && list[origin].start - list[a - 1].start <= 8) a--;
  if (a > 0 && !endsSentence(a - 1)) {
    let k = origin + 1;
    while (k < list.length && !endsSentence(k - 1)) k++;
    if (k >= list.length) return null;
    a = k;
  }
  const start = list[a].start;
  const fits = (i: number) => list[i].end - start <= maxSec;
  // the last line that overlaps the end, then on to the end of its sentence
  let e = list.length - 1;
  while (e > a && list[e].start >= r.end - 0.05) e--;
  while (!endsSentence(e) && e + 1 < list.length && fits(e + 1)) e++;
  if (!endsSentence(e) || !fits(e)) {
    let k = e;
    while (k > a && (!fits(k) || !endsSentence(k))) k--;
    if (!endsSentence(k) || !fits(k)) return null;
    e = k;
  }
  while (list[e].end - start < minSec) {
    let k = e + 1;
    while (k < list.length && fits(k) && !endsSentence(k)) k++;
    if (k >= list.length || !fits(k)) break;
    e = k;
  }
  const prevEnd = a > 0 ? list[a - 1].end : 0;
  const nextStart = e + 1 < list.length ? list[e + 1].start : Number.isFinite(duration) ? duration : list[e].end + TAIL_ROOM;
  let s0 = Math.max(0, start - Math.min(HEAD_ROOM, Math.max(0, start - prevEnd)));
  let e0 = Math.min(Number.isFinite(duration) ? duration : Infinity, list[e].end + Math.min(TAIL_ROOM, Math.max(0, nextStart - list[e].end - 0.05)));
  if (e0 - s0 > maxSec) {
    s0 = Math.min(start, Math.max(s0, e0 - maxSec));
    e0 = Math.min(e0, s0 + maxSec);
  }
  return { start: Math.round(s0 * 100) / 100, end: Math.round(e0 * 100) / 100 };
}

/** R1508: how far from the detector's own start a refitted clip may open, either way (seconds). */
export const REFIT_REACH_SEC = 12;

/**
 * R1508: every whole-sentence span near a range that lands inside [minSec, maxSec] with its pads, best first. A
 * detector's range rarely has the window's length by itself (the model counts lines, not seconds), and a run of
 * sentences that ends 3 s short of the floor would otherwise be dropped. Starts are sentence starts up to
 * REFIT_REACH_SEC before or after the range's own start; ends are the sentence ends that put the clip in the window.
 * The span that keeps most of what the detector picked wins, then the one opening nearest its start, then the one
 * nearest the sweet spot. Empty when nothing near it fits: the moment goes, it is never padded or cut mid-sentence.
 */
export function fitWindow(r: Range, cues: Cue[], minSec: number, maxSec: number, duration = Infinity, sweet = (minSec + maxSec) / 2): Range[] {
  const list = cues.filter((c) => c.end > c.start).slice().sort((a, b) => a.start - b.start);
  if (!list.length || !Number.isFinite(r.start) || !Number.isFinite(r.end)) return [];
  const marked = (i: number) => SENTENCE_END.test(list[i].text.trim()) || i === list.length - 1 || list[i + 1].start - list[i].end >= SENTENCE_GAP;
  const known = list.some((_, i) => i < list.length - 1 && marked(i));
  const endsSentence = (i: number) => !known || marked(i);
  const last = Number.isFinite(duration) ? duration : Infinity;
  const want = Math.max(0.01, r.end - r.start);
  const out: { range: Range; score: number }[] = [];
  for (let a = 0; a < list.length; a++) {
    if (list[a].start > r.start + REFIT_REACH_SEC) break;
    if (list[a].start < r.start - REFIT_REACH_SEC || (a > 0 && !endsSentence(a - 1))) continue;
    const prevEnd = a > 0 ? list[a - 1].end : 0;
    const s0 = Math.max(0, list[a].start - Math.min(HEAD_ROOM, Math.max(0, list[a].start - prevEnd)));
    for (let e = a; e < list.length && list[e].end - list[a].start <= maxSec; e++) {
      if (!endsSentence(e)) continue;
      const nextStart = e + 1 < list.length ? list[e + 1].start : Number.isFinite(last) ? last : list[e].end + TAIL_ROOM;
      let s1 = s0;
      let e1 = Math.min(last, list[e].end + Math.min(TAIL_ROOM, Math.max(0, nextStart - list[e].end - 0.05)));
      if (e1 - s1 > maxSec) {
        s1 = Math.min(list[a].start, Math.max(s1, e1 - maxSec));
        e1 = Math.min(e1, s1 + maxSec);
      }
      const range = { start: Math.round(s1 * 100) / 100, end: Math.round(e1 * 100) / 100 };
      const len = range.end - range.start;
      if (len < minSec - 1e-6 || len > maxSec + 1e-6) continue;
      out.push({ range, score: overlap(range, r) / want - 0.01 * Math.abs(list[a].start - r.start) - 0.004 * Math.abs(len - sweet) });
    }
  }
  return out.sort((x, y) => y.score - x.score || x.range.start - y.range.start).map((o) => o.range);
}

/**
 * R1508: a detector's range as a clip of this window, or null. First its own sentences (fitSentences: snapped, then
 * stretched toward minSec); when that misses the window, the nearest whole-sentence span that fits (fitWindow).
 * Either way the clip opens clean (cleanStart) and its length is inside [minSec, maxSec].
 */
export function fitMoment(r: Range, ctx: Pick<ScoreContext, "cues" | "words" | "duration">, minSec: number, maxSec: number, sweet = (minSec + maxSec) / 2): Range | null {
  const fits = (x: Range | null): x is Range => !!x && x.end - x.start >= minSec - 1e-6 && x.end - x.start <= maxSec + 1e-6;
  const clean = (x: Range | null) => (x && ctx.words.length ? cleanStart(x, ctx.words, maxSec) : x);
  const own = clean(fitSentences(r, ctx.cues, minSec, maxSec, ctx.duration));
  if (fits(own)) return own;
  for (const o of fitWindow(r, ctx.cues, minSec, maxSec, ctx.duration, sweet)) {
    const c = clean(o);
    if (fits(c)) return c;
  }
  return null;
}

const STOP = new Set(
  "the a an and or but so of to in on at for with is are was were be been being it its it's this that these those i i'm you you're we they he she my your our their me us them not no do does did have has had just very really like what when where how why who which there here then than also can will would could should about into from up down out over more most some any all if because as by get got go going know think thing things one way well yeah okay ok right now".split(" "),
);
/** A pause this long between sentences is a change of topic. */
export const TOPIC_GAP = 1.5;

export interface Sentence {
  start: number;
  end: number;
  text: string;
}

/** The transcript as sentences (lines joined up to each sentence end), or null when it carries no sentence signal at all. */
export function sentencesOf(cues: Cue[]): Sentence[] | null {
  const list = cues.filter((c) => c.end > c.start).slice().sort((a, b) => a.start - b.start);
  const marked = (i: number) => SENTENCE_END.test(list[i].text.trim()) || i === list.length - 1 || list[i + 1].start - list[i].end >= SENTENCE_GAP;
  if (!list.some((_, i) => i < list.length - 1 && marked(i))) return list.length === 1 ? [{ start: list[0].start, end: list[0].end, text: list[0].text.trim() }] : null;
  const out: Sentence[] = [];
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (!marked(i)) continue;
    out.push({ start: list[from].start, end: list[i].end, text: list.slice(from, i + 1).map((c) => c.text.trim()).join(" ") });
    from = i + 1;
  }
  return out;
}

function bagOf(text: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}']+/u)) if (w.length > 2 && !STOP.has(w)) m.set(w, (m.get(w) ?? 0) + 1);
  return m;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of a) {
    na += v * v;
    const o = b.get(k);
    if (o) dot += v * o;
  }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function merged(bags: Map<string, number>[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const b of bags) for (const [k, v] of b) m.set(k, (m.get(k) ?? 0) + v);
  return m;
}

/** R1508: from this floor up a moment may join neighbouring points of talk (momentWindows). */
export const JOIN_TOPICS_MIN_SEC = 30;
/** R1508: what each turn of topic inside a joined moment costs it against one that holds a single point. */
export const JOIN_COST = 0.5;

/**
 * R1361 cycle 3: the no-AI detector. Moments are runs of whole sentences that end where the talk itself turns: at a
 * pause, or where the words before and after stop overlapping (lexical cohesion, three sentences either side). A
 * moment never runs across a change of topic, so its length follows the content; a stretch that has no sentence
 * end inside [minSec, maxSec] gives no moment (fewer moments, never slices). No sentence signal at all = none.
 * R1508: a floor of JOIN_TOPICS_MIN_SEC or more (the 45 s Short) is longer than most single points in talk, so there a
 * moment may run on across a turn to a later one: each point inside is whole, start to end, and every turn inside
 * costs JOIN_COST, so a moment that is one whole point wins whenever the talk has one.
 */
export function momentWindows(cues: Cue[], s: Pick<ClipSettings, "minSec" | "maxSec" | "platforms">, cap = 60): Highlight[] {
  const sents = sentencesOf(cues);
  if (!sents?.length) return [];
  const bags = sents.map((x) => bagOf(x.text));
  const K = 3;
  const coh = sents.map((_, i) => (i === sents.length - 1 ? 0 : cosine(merged(bags.slice(Math.max(0, i - K + 1), i + 1)), merged(bags.slice(i + 1, i + 1 + K)))));
  const words = (from: number, to: number) => merged(bags.slice(from, to)).size;
  const gapAfter = (i: number) => (i + 1 < sents.length ? sents[i + 1].start - sents[i].end : Infinity);
  // A topic turns after sentence i: a long pause, or nothing in common between the sentences around it.
  const turns = (i: number) => i + 1 >= sents.length || gapAfter(i) >= TOPIC_GAP || (coh[i] < 0.05 && words(Math.max(0, i - K + 1), i + 1) >= 4 && words(i + 1, i + 1 + K) >= 4);
  const sweet = sweetSpot(s);
  const join = s.minSec >= JOIN_TOPICS_MIN_SEC;
  const all: Highlight[] = [];
  let a = 0;
  while (a < sents.length) {
    let best = -1;
    let bestScore = Infinity;
    let stop = -1;
    let inside = 0;
    for (let b = a; b < sents.length; b++) {
      const len = sents[b].end - sents[a].start;
      if (len > s.maxSec) break;
      if (len >= s.minSec) {
        // Lower is better: a turn of topic, then a pause, then low overlap with what follows; length only breaks ties.
        const score = (turns(b) ? -1 : 0) + (gapAfter(b) >= SENTENCE_GAP ? -0.2 : 0) + coh[b] + (0.05 * Math.abs(len - sweet)) / sweet + JOIN_COST * inside;
        if (score < bestScore) (bestScore = score), (best = b);
      }
      if (turns(b)) {
        if (stop < 0) stop = b;
        if (!join) break;
        inside++;
      }
    }
    if (best < 0) {
      a = stop >= 0 ? stop + 1 : a + 1;
      continue;
    }
    all.push({ start: sents[a].start, end: sents[best].end, title: sents[a].text.split(/\s+/).slice(0, 8).join(" "), why: "" });
    a = best + 1;
  }
  if (all.length <= cap) return all;
  const step = all.length / cap;
  return Array.from({ length: cap }, (_, k) => all[Math.min(all.length - 1, Math.floor(k * step))]);
}

/**
 * Grow a range (a phrase the creator searched for, a hand-picked moment) to whole subtitle lines and to at least
 * `minSec`, so a cut never opens or closes mid-sentence. Lines after the range are added first (the phrase stays
 * the opening), then lines before; the result never leaves [0, duration] or exceeds maxSec.
 */
export function widen(r: Range, cues: Cue[], minSec: number, maxSec: number, duration = Infinity): Range {
  const lo = Math.max(0, r.start);
  const hi = Math.min(duration, r.end);
  let start = lo;
  let end = hi;
  for (const c of cues) {
    if (c.start <= lo && c.end > lo) start = Math.min(start, c.start);
    if (c.start < hi && c.end >= hi) end = Math.max(end, c.end);
  }
  const after = cues.filter((c) => c.start >= end).sort((a, b) => a.start - b.start);
  const before = cues.filter((c) => c.end <= start).sort((a, b) => b.end - a.end);
  let flip = 0;
  while (end - start < minSec && (after.length || before.length)) {
    const takeAfter = after.length && (!before.length || flip % 3 !== 2);
    if (takeAfter) end = Math.max(end, after.shift()!.end);
    else start = Math.min(start, before.shift()!.start);
    flip++;
  }
  if (end - start > maxSec) end = start + maxSec;
  if (end - start < minSec && Number.isFinite(duration)) {
    end = Math.min(duration, start + minSec);
    start = Math.max(0, end - minSec);
  }
  return { start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100 };
}

/** The AI's picks as ranges (titles and reasons kept). */
export const fromHighlights = (hs: Highlight[]) => hs.map((h) => ({ start: h.start, end: h.end, title: h.title, why: h.why, source: "ai" as const }));

const sec2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

/**
 * R1361 cycle 4: the clipper's moment prompt. The lines are numbered and timed in plain seconds, and the model answers
 * with line NUMBERS plus the opening words it read: copying a number is something a model does reliably, turning
 * "00:04:32,700" into seconds over two hundred lines is not (the real run put every title 30 to 100 s before its talk).
 */
export function momentPrompt(cues: Cue[], h: SubtitleRules["highlights"]) {
  const lines = cues.map((c, i) => `${i + 1} | ${sec2(c.start)}-${sec2(c.end)} | ${c.text.replace(/\s+/g, " ").trim()}`).join("\n");
  return {
    system: "You are a short-form video editor. You read a numbered transcript and pick the moments worth cutting into their own clip: a strong hook, a surprising fact, a punchline, a clear takeaway. Each moment must make sense on its own without what came before.",
    prompt: `Pick up to ${h.count} moments from this video. Each must be ${h.minSec} to ${h.maxSec} seconds long, about ${Math.round((h.minSec + h.maxSec) / 2)} (its length is the end time of line 'to' minus the start time of line 'from'; line times are in seconds), run from the start of one line to the end of a later line, and not overlap another pick. Each needs a beginning, a middle and a natural end: open where a thought starts, close where it lands, no greetings, sign-offs or filler.
When the video is shorter than ${h.minSec} seconds, or no stretch of it holds a whole thought that long, return fewer picks or none; never pad one.
Return JSON {"clips":[{"from": first line number, "to": last line number, "quote": "the first 6 words of line 'from', copied exactly", "title": "4 to 8 word label for what is said in these lines", "why": "one plain sentence on why it works"}]}, best first. Title and why describe only what is said between line 'from' and line 'to'. No dashes.

Lines (number | start-end seconds | words):
${lines}`,
  };
}

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();

/**
 * The model's answer to momentPrompt as ranges, its words kept on each. Line numbers are read first (the quote picks
 * the right line when the number is off by a few); an answer in seconds still works and goes through the same checks
 * as before (parseHighlights: clamp, snap, length, no overlap, count).
 */
export function parseMoments(raw: unknown, cues: Cue[], duration: number, h: SubtitleRules["highlights"]): Highlight[] {
  const list: unknown[] = Array.isArray((raw as { clips?: unknown })?.clips) ? ((raw as { clips: unknown[] }).clips) : Array.isArray(raw) ? raw : [];
  const n = cues.length;
  const texts = cues.map((c) => norm(c.text));
  const lineOf = (num: unknown, quote: string) => {
    const k = typeof num === "number" ? num : typeof num === "string" && /^\s*\d+\s*$/.test(num) ? Number(num) : NaN;
    const q = norm(quote).split(" ").slice(0, 4).join(" ");
    const has = (i: number) => !!q && (texts[i].startsWith(q) || (texts[i] + " " + (texts[i + 1] ?? "")).includes(q));
    if (Number.isInteger(k) && k >= 1 && k <= n && (!q || has(k - 1))) return k - 1;
    if (q) {
      let best = -1;
      for (let i = 0; i < n; i++) if (has(i) && (best < 0 || Math.abs(i - (k - 1)) < Math.abs(best - (k - 1)))) best = i;
      if (best >= 0) return best;
    }
    return Number.isInteger(k) && k >= 1 && k <= n ? k - 1 : -1;
  };
  const asTimes = list.map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    if (n && o.from !== undefined && o.to !== undefined) {
      const a = lineOf(o.from, String(o.quote ?? ""));
      const span = Number(o.to) - Number(o.from);
      const b = a >= 0 && Number.isFinite(span) ? Math.min(n - 1, a + Math.max(0, Math.round(span))) : -1;
      if (a >= 0 && b >= a) return { start: cues[a].start, end: cues[b].end, title: o.title, why: o.why };
      return { start: NaN, end: NaN };
    }
    return { start: o.start, end: o.end, title: o.title, why: o.why };
  });
  // R1508: a pick a few seconds off the window is still the moment the model meant; it is kept here and fitted to the
  // window afterwards (rankCandidates, fitMoment), so only picks far off it are dropped at this step.
  const loose = { count: h.count, minSec: Math.max(1, Math.floor(h.minSec * PICK_SLACK_MIN)), maxSec: Math.ceil(h.maxSec * PICK_SLACK_MAX) };
  return parseHighlights({ clips: asTimes }, cues, duration, { ...DEFAULT_SUBTITLE_RULES, highlights: loose });
}

/** R1508: how far short of, or past, the window a model's pick may run and still be fitted to it (0.6x to 1.5x). */
export const PICK_SLACK_MIN = 0.6;
export const PICK_SLACK_MAX = 1.5;
