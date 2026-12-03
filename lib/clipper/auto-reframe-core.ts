/**
 * R1362: automatic reframing, the pure side. Sampled grayscale frames go in (from lib/clipper/auto-reframe.ts),
 * one framing per camera shot comes out as `Shot[]` for the renderer. No I/O here.
 *
 * Steps: hard cuts from frame differences -> shots (under MIN_SHOT_SEC merged into a neighbour unless a face holds in
 * them) -> face detections
 * clustered into tracks per shot (a face must be seen in several frames) -> one static layout per shot -> shots with
 * no steady face borrow the framing of an earlier shot from the same camera set-up -> small x changes reuse the last
 * crop -> neighbours with the same layout merge. It does not know who is talking.
 */

import { type Layout, type Shot, normalizeShots } from "./reframe-core";
import type { Aspect } from "./settings-core";

export type { Aspect, Layout, Shot };

export interface AutoReframeInput {
  ffmpeg: string;
  /** Local path or http(s) URL. */
  input: string;
  start: number;
  end: number;
  width: number;
  height: number;
  aspect: Aspect;
  signal?: AbortSignal;
}

export interface AutoReframeResult {
  shots: Shot[];
  /** The most steady faces held in any one shot (0 when none). */
  facesSeen: number;
  cuts: number;
  note: string;
}

/** A face in one frame. x, y: centre as a share of the frame width and height; s: box side as a share of the height. */
export interface Face {
  x: number;
  y: number;
  s: number;
  q: number;
}

export interface FrameSample {
  t: number;
  /** Block means (GRID_W x GRID_H) of the frame, 0..255. */
  grid: Float32Array;
  /** Brightness histogram (HIST_BINS), shares summing to 1. */
  hist: Float32Array;
  /** null when the detector did not run on this frame. */
  faces: Face[] | null;
}

export const SAMPLE_FPS = 6;
export const FACE_EVERY = 3;
export const SAMPLE_LONG_SIDE = 320;
export const GRID_W = 16;
export const GRID_H = 9;
export const HIST_BINS = 32;

// Tuned on the R1362 podcast clip (6 fps, 320x180): hard cuts scored grid >= 0.083 / hist >= 0.16, motion inside a shot
// at most grid 0.049 / hist 0.066.
export const GRID_CUT = 0.065;
export const HIST_CUT = 0.13;
/** A cut must stand out from the frames around it: a pan or a wave of the hand keeps the context high. */
export const CUT_CONTEXT_RATIO = 2.5;
export const MIN_SHOT_SEC = 1;
/**
 * A shot under MIN_SHOT_SEC keeps its own framing when it lasts at least this long and a face is seen in at least
 * FLASH_MIN_FRAMES of its frames; every frame of the first second after a likely cut is scanned for that (DENSE_SEC).
 * R1362: the two flash shots of another speaker (0.67 s, 0.83 s) had the face in 3 of 4 and 5 of 5 frames.
 */
export const FLASH_MIN_SEC = 0.4;
export const FLASH_MIN_FRAMES = 2;
export const DENSE_SEC = 1;

/** Per-frame pico score below which a detection is ignored (clustered score). */
export const FACE_MIN_Q = 1;
/** A track needs this many frames and this share of the shot's scanned frames to count as a steady face. */
export const TRACK_MIN_FRAMES = 2;
export const TRACK_MIN_SUPPORT = 0.3;
/**
 * Two tracks whose median centres are closer than this many face sizes are one head that moved during the shot (two
 * people never sit that close). R1362: a 23 s shot of one speaker leaning gave tracks 0.21 face sizes apart.
 */
export const SAME_HEAD = 0.8;
/**
 * Another steady face counts as a second person only when seen at least this share as often as the main face and at
 * least DOMINANT_SIZE as large; otherwise the main face is dominant (a bystander, a poster, a weak repeat detection).
 * R1362 clip: the speaker on the right of a two-up was seen in 46 % of the frames the left one was.
 */
export const DOMINANT_SUPPORT = 0.35;
export const DOMINANT_SIZE = 0.5;
/** Same camera set-up: mean block difference of two shots under this (0..1). */
export const SETUP_MATCH = 0.045;
/** Crop moves smaller than this share of the source width (or height) reuse the previous crop. */
export const SMOOTH_SHARE = 0.03;
/** Half a head as a share of the detected face box (R1362: 0.5 let a 1:1 crop cut the outer speaker's ear and hair). */
export const HEAD_PAD = 0.75;
/** Where the face centre sits in a crop that is shorter than the source, from the top. */
export const HEADROOM = 0.4;

const ratioOf = (a: Aspect) => {
  const [w, h] = a.split(":").map(Number);
  return w / h;
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

export function sampleSize(width: number, height: number, long = SAMPLE_LONG_SIDE) {
  const even = (v: number) => Math.max(16, Math.round(v / 2) * 2);
  return width >= height ? { w: even(long), h: even((long * height) / width) } : { w: even((long * width) / height), h: even(long) };
}

export function summarize(px: Uint8Array, w: number, h: number): { grid: Float32Array; hist: Float32Array } {
  const grid = new Float32Array(GRID_W * GRID_H);
  const count = new Float32Array(GRID_W * GRID_H);
  const hist = new Float32Array(HIST_BINS);
  const shift = Math.log2(256 / HIST_BINS);
  for (let y = 0; y < h; y++) {
    const gy = ((y * GRID_H) / h) | 0;
    for (let x = 0; x < w; x++) {
      const v = px[y * w + x];
      const g = gy * GRID_W + (((x * GRID_W) / w) | 0);
      grid[g] += v;
      count[g]++;
      hist[v >> shift]++;
    }
  }
  for (let i = 0; i < grid.length; i++) grid[i] = count[i] ? grid[i] / count[i] : 0;
  const n = w * h;
  for (let i = 0; i < HIST_BINS; i++) hist[i] /= n;
  return { grid, hist };
}

export const gridDiff = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length / 255;
};

const histDiff = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / 2;
};

/** 1 or more means "looks like a hard cut" on its own. */
export const cutScore = (a: Pick<FrameSample, "grid" | "hist">, b: Pick<FrameSample, "grid" | "hist">) =>
  Math.max(gridDiff(a.grid, b.grid) / GRID_CUT, histDiff(a.hist, b.hist) / HIST_CUT);

const median = (v: number[]) => {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Whether frame `index` is scanned for faces: every FACE_EVERY-th frame, and every frame before `denseUntil`. */
export const scanFrame = (index: number, denseUntil: number) => index % FACE_EVERY === 0 || index < denseUntil;

/** Cut times (seconds from the clip start) from sampled frames in time order. */
export function findCuts(frames: Pick<FrameSample, "t" | "grid" | "hist">[]): number[] {
  const score: number[] = [0];
  for (let i = 1; i < frames.length; i++) score.push(cutScore(frames[i - 1], frames[i]));
  const cuts: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const s = score[i];
    if (s < 1) continue;
    if ((i > 1 && score[i - 1] > s) || (i + 1 < score.length && score[i + 1] > s)) continue;
    const context: number[] = [];
    for (let j = i - 5; j <= i + 5; j++) if (j >= 1 && j < score.length && Math.abs(j - i) >= 2) context.push(score[j]);
    if (s < CUT_CONTEXT_RATIO * median(context)) continue;
    // The first sample of the new shot: with input seeking, fps=6 sample k already shows source frames from just after
    // k/6 (R1362: real cuts at 3.40 s and 15.40 s showed first in the samples at 3.333 s and 15.333 s; the midpoint
    // with the previous sample was 0.15 s early).
    cuts.push(round(frames[i].t));
  }
  return cuts;
}

/**
 * Shot boundaries over [0, duration). Shots under `minShot` join the previous shot (the next one at the start), except
 * those `keep` accepts.
 */
export function shotsFromCuts(
  cuts: number[],
  duration: number,
  minShot = MIN_SHOT_SEC,
  keep: (s: { from: number; to: number }) => boolean = () => false,
): { from: number; to: number }[] {
  const edges = [0, ...cuts.filter((c) => c > 0 && c < duration).sort((a, b) => a - b), duration];
  let shots: { from: number; to: number }[] = [];
  for (let i = 1; i < edges.length; i++) if (edges[i] > edges[i - 1]) shots.push({ from: edges[i - 1], to: edges[i] });
  if (!shots.length) return [{ from: 0, to: duration }];
  if (duration <= minShot) return [{ from: 0, to: duration }];
  let changed = true;
  while (changed && shots.length > 1) {
    changed = false;
    for (let i = 0; i < shots.length; i++) {
      if (shots[i].to - shots[i].from >= minShot || keep(shots[i])) continue;
      if (i > 0) shots[i - 1] = { from: shots[i - 1].from, to: shots[i].to };
      else shots[1] = { from: shots[0].from, to: shots[1].to };
      shots = shots.filter((_, k) => k !== i);
      changed = true;
      break;
    }
  }
  return shots;
}

export interface Track {
  x: number;
  y: number;
  s: number;
  /** Scanned frames of the shot the face was seen in. */
  frames: number;
  /** frames / scanned frames of the shot. */
  support: number;
}

/**
 * Faces of one shot clustered across its frames. A detection joins the strongest track whose centre is within
 * 0.6 face sizes and whose size is within 0.6x..1.67x; groups whose medians end up within SAME_HEAD face sizes are
 * then joined. A track's position is the median of its members.
 */
export function faceTracks(frames: Pick<FrameSample, "faces">[], aspectWH: number): Track[] {
  const scanned = frames.filter((f) => f.faces);
  if (!scanned.length) return [];
  const dets: (Face & { f: number })[] = [];
  scanned.forEach((fr, f) => {
    for (const d of fr.faces ?? []) if (d.q >= FACE_MIN_Q) dets.push({ ...d, f });
  });
  dets.sort((a, b) => b.q - a.q);
  const groups: { seed: Face; members: (Face & { f: number })[] }[] = [];
  for (const d of dets) {
    const g = groups.find((g) => {
      const tol = 0.6 * Math.max(g.seed.s, d.s);
      const ratio = d.s / g.seed.s;
      return Math.abs(d.x - g.seed.x) * aspectWH < tol && Math.abs(d.y - g.seed.y) < tol && ratio > 0.6 && ratio < 1 / 0.6;
    });
    if (g) g.members.push(d);
    else groups.push({ seed: d, members: [d] });
  }
  const centre = (m: Face[]) => ({ x: median(m.map((d) => d.x)), y: median(m.map((d) => d.y)), s: median(m.map((d) => d.s)) });
  for (let joined = true; joined; ) {
    joined = false;
    for (let a = 0; a < groups.length && !joined; a++)
      for (let b = a + 1; b < groups.length && !joined; b++) {
        const p = centre(groups[a].members);
        const q = centre(groups[b].members);
        const tol = SAME_HEAD * Math.max(p.s, q.s);
        const ratio = p.s / q.s;
        if (Math.abs(p.x - q.x) * aspectWH < tol && Math.abs(p.y - q.y) < tol && ratio > 0.6 && ratio < 1 / 0.6) {
          groups[a].members.push(...groups[b].members);
          groups.splice(b, 1);
          joined = true;
        }
      }
  }
  return groups
    .map((g) => {
      const n = new Set(g.members.map((m) => m.f)).size;
      return {
        x: median(g.members.map((m) => m.x)),
        y: median(g.members.map((m) => m.y)),
        s: median(g.members.map((m) => m.s)),
        frames: n,
        support: n / scanned.length,
      };
    })
    .sort((a, b) => b.support * b.s - a.support * a.s);
}

export const steady = (t: Track) => t.frames >= TRACK_MIN_FRAMES && t.support >= TRACK_MIN_SUPPORT;

/** The crop window of the target aspect inside a w x h source, as shares of the source width and height. */
export function cropWindow(width: number, height: number, aspect: Aspect) {
  const r = ratioOf(aspect);
  return width / height > r ? { cw: (height * r) / width, ch: 1 } : { cw: 1, ch: width / r / height };
}

/** Slide value 0..1 (as ReframePlan.x/y) that centres `centre` in a window of share `win`, clamped to the picture. */
export const slideFor = (centre: number, win: number) => (win >= 1 ? 0.5 : clamp01((centre - win / 2) / (1 - win)));

export type ShotKind = "one" | "two" | "split" | "group" | "none" | "wide";

export function layoutFor(tracks: Track[], width: number, height: number, aspect: Aspect): { layout: Layout; kind: ShotKind; faces: number } {
  const faces = tracks.filter(steady);
  const { cw, ch } = cropWindow(width, height, aspect);
  const aspectWH = width / height;
  const yFor = (fy: number) => (ch >= 1 ? 0.5 : clamp01((fy - HEADROOM * ch) / (1 - ch)));
  const onFace = (t: Pick<Track, "x" | "y">): Layout => ({ kind: "crop", x: round(slideFor(t.x, cw), 4), y: round(yFor(t.y), 4) });
  if (!faces.length) return { layout: { kind: "blur" }, kind: "none", faces: 0 };
  const lead = faces.reduce((a, b) => (b.support * b.s > a.support * a.s ? b : a));
  const main = faces.filter((t) => t === lead || (t.support >= DOMINANT_SUPPORT * lead.support && t.s >= DOMINANT_SIZE * lead.s));
  if (main.length === 1) return { layout: onFace(main[0]), kind: "one", faces: 1 };
  // Does one crop hold every main head? pico's box is the inner face; hair and ears take about half a box more.
  const half = (t: Track) => HEAD_PAD * t.s;
  const left = Math.min(...main.map((t) => t.x - half(t) / aspectWH));
  const right = Math.max(...main.map((t) => t.x + half(t) / aspectWH));
  const top = Math.min(...main.map((t) => t.y - half(t)));
  const bottom = Math.max(...main.map((t) => t.y + half(t)));
  const fits = right - left <= cw && bottom - top <= ch;
  const kind: ShotKind = main.length === 2 ? "two" : "group";
  if (fits) return { layout: onFace({ x: (left + right) / 2, y: (top + bottom) / 2 }), kind, faces: main.length };
  if (main.length === 2 && aspect === "9:16" && ch >= 1) {
    const [a, b] = main.map((t) => t.x).sort((p, q) => p - q);
    return { layout: { kind: "split", a: round(a, 4), b: round(b, 4) }, kind: "split", faces: 2 };
  }
  return { layout: { kind: "blur" }, kind: "wide", faces: main.length };
}

const sameLayout = (a: Layout, b: Layout) => JSON.stringify(a) === JSON.stringify(b);

/** Small crop or split moves between neighbouring shots reuse the previous values, so the frame does not twitch. */
export function smoothLayouts(layouts: Layout[], width: number, height: number, aspect: Aspect): Layout[] {
  const { cw, ch } = cropWindow(width, height, aspect);
  const out: Layout[] = [];
  for (const l of layouts) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === "crop" && l.kind === "crop") {
      const dx = Math.abs(l.x - prev.x) * (1 - cw);
      const dy = Math.abs(l.y - prev.y) * (1 - ch);
      out.push(dx < SMOOTH_SHARE && dy < SMOOTH_SHARE ? prev : l);
    } else if (prev && prev.kind === "split" && l.kind === "split") {
      out.push(Math.abs(l.a - prev.a) < SMOOTH_SHARE && Math.abs(l.b - prev.b) < SMOOTH_SHARE ? prev : l);
    } else out.push(l);
  }
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function noteFor(kinds: ShotKind[]): string {
  const n = (k: ShotKind[]) => kinds.filter((x) => k.includes(x)).length;
  const one = n(["one"]);
  const pair = n(["two", "group"]);
  const split = n(["split"]);
  const none = n(["none"]);
  const wide = n(["wide"]);
  const total = kinds.length;
  if (one === total) return `Followed one face across ${plural(total, "shot")}.`;
  if (split === total) return `Two speakers: split screen for ${plural(total, "shot")}.`;
  if (pair === total) return `Kept ${n(["group"]) ? "all the faces" : "both faces"} in one frame for ${plural(total, "shot")}.`;
  if (none === total) return "No faces found: kept the whole picture over a blurred background.";
  if (wide === total) return "The faces were too far apart for one crop: kept the whole picture over a blurred background.";
  const parts: string[] = [];
  if (one) parts.push(`followed one face in ${plural(one, "shot")}`);
  if (pair) parts.push(`kept two or more faces together in ${plural(pair, "shot")}`);
  if (split) parts.push(`used a split screen in ${plural(split, "shot")}`);
  if (wide) parts.push(`kept the whole picture in ${plural(wide, "shot")} where the faces were too far apart for one crop`);
  if (none) parts.push(`kept the whole picture over a blurred background in ${plural(none, "shot")} with no steady face to follow`);
  const last = parts.pop();
  const text = parts.length ? `${parts.join(", ")} and ${last}` : last!;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export const sameShape = (width: number, height: number, aspect: Aspect) => Math.abs(width / height - ratioOf(aspect)) < 0.01;

export function fullFrame(duration: number): AutoReframeResult {
  return {
    shots: [{ from: 0, to: round(duration), layout: { kind: "crop", x: 0.5, y: 0.5 } }],
    facesSeen: 0,
    cuts: 0,
    note: "The video already has this shape, so the whole picture is used.",
  };
}

export interface PlanInput {
  duration: number;
  width: number;
  height: number;
  aspect: Aspect;
  frames: FrameSample[];
}

/** The whole decision from sampled frames. Shots cover [0, duration) with no gaps or overlaps. */
export function planShots({ duration, width, height, aspect, frames }: PlanInput): AutoReframeResult {
  if (sameShape(width, height, aspect)) return fullFrame(duration);
  const cuts = findCuts(frames);
  const aspectWH = width / height;
  const flash = (s: { from: number; to: number }) =>
    s.to - s.from >= FLASH_MIN_SEC &&
    faceTracks(
      frames.filter((f) => f.t >= s.from && f.t < s.to),
      aspectWH,
    ).some((t) => steady(t) && t.frames >= FLASH_MIN_FRAMES);
  const spans = shotsFromCuts(cuts, duration, MIN_SHOT_SEC, flash);
  const within = (s: { from: number; to: number }, i: number) => frames.filter((f) => f.t >= s.from && (f.t < s.to || (i === spans.length - 1 && f.t <= s.to)));
  const decided = spans.map((s, i) => {
    const fr = within(s, i);
    const sig = new Float32Array(GRID_W * GRID_H);
    for (const f of fr) for (let k = 0; k < sig.length; k++) sig[k] += f.grid[k] / fr.length;
    return { ...s, sig, n: fr.length, ...layoutFor(faceTracks(fr, aspectWH), width, height, aspect) };
  });
  // A shot with no steady face takes the framing of the closest earlier or later shot from the same camera set-up.
  const framed = decided.filter((o) => o.n && o.kind !== "none" && o.kind !== "wide").map((o) => ({ sig: o.sig, layout: o.layout, kind: o.kind }));
  for (const d of decided) {
    if (d.kind !== "none" || !d.n) continue;
    let best: (typeof framed)[number] | null = null;
    let bestDiff = SETUP_MATCH;
    for (const o of framed) {
      const diff = gridDiff(d.sig, o.sig);
      if (diff < bestDiff) {
        best = o;
        bestDiff = diff;
      }
    }
    if (best) Object.assign(d, { layout: best.layout, kind: best.kind });
  }
  const layouts = smoothLayouts(
    decided.map((d) => d.layout),
    width,
    height,
    aspect,
  );
  const shots: Shot[] = [];
  decided.forEach((d, i) => {
    const prev = shots[shots.length - 1];
    if (prev && sameLayout(prev.layout, layouts[i])) prev.to = round(d.to);
    else shots.push({ from: round(d.from), to: round(d.to), layout: layouts[i] });
  });
  const out = normalizeShots(shots, round(duration), { kind: "blur" });
  // The note counts the shots returned: a merged shot is described by the camera shot it starts with.
  const kindAt = (t: number) => (decided.find((d) => round(d.to) > t + 0.001) ?? decided[decided.length - 1]).kind;
  return {
    shots: out,
    facesSeen: Math.max(0, ...decided.map((d) => d.faces)),
    cuts: spans.length - 1,
    note: noteFor(out.map((s) => kindAt(s.from))),
  };
}
