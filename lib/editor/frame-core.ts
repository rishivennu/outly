import { ANIM_US, IDENTITY, MIN_CLIP_US, US, type Adjust, type Clip, type Crop, type Ease, type Fit, type Key, type ProjectDoc, type TextStyle, type Track, type TransitionKind } from "./doc-core";
import { fullStyle, layoutText } from "./text-core";

/**
 * R1563: what the canvas shows at a time `t`, as plain numbers. The browser preview draws this list and the export
 * (lib/editor/export-core.ts, Lane B) has to make the same picture, so the maths is written out here once.
 *
 * UNITS. Times are whole microseconds. Lengths are CANVAS pixels (doc.canvas.width x height, e.g. 1080 x 1920); a
 * renderer multiplies them by its own scale (preview width / canvas width, export width / canvas width). Angles are
 * degrees, clockwise. The origin is the canvas's top left corner, y grows downwards.
 *
 * WHICH CLIPS. A clip shows while start <= t < start + dur. Tracks are painted in the order of doc.tracks: the FIRST
 * track is the BOTTOM of the stack, each later track is painted over it. A hidden track paints nothing (its sound
 * still plays). The canvas is first filled with doc.canvas.background.
 *
 * ONE CLIP, in this order:
 *  1. Local time      tl = t - start.
 *  2. Source time     src = in + round(tl x speed)                              (video and audio; `in` 0 when missing)
 *  3. Crop (first)    the part of the source that shows is x: [l, 1 - r] x sw, y: [t, 1 - b] x sh, where sw x sh is
 *                     the source's displayed size (after its rotation metadata). cw = sw (1 - l - r), ch = sh (1 - t - b).
 *  4. Fit (then)      contain: k = min(W / cw, H / ch);  cover: k = max(W / cw, H / ch);  base = cw k x ch k.
 *                     fill: base = W x H (stretched).  Default fit is "contain". A source of unknown size is taken
 *                     as the canvas's own shape. A colour clip's base is W x H. A text clip's base is its block from
 *                     text-core `layoutText(text, style, W)` (width x height).
 *  5. Keyframes       with no keys, (x, y, scale, rotation) = clip.transform (or 0, 0, 1, 0) and o = clip.opacity (or 1).
 *                     With keys: every key is first completed with the clip's own values for the fields it leaves
 *                     out. Before the first key its values hold; after the last key its values hold; between key A
 *                     and the next key B, u = (tl - A.t) / (B.t - A.t) and value = A + (B - A) x ease(u), with the
 *                     ease named on B: linear u;  in u^2;  out 1 - (1 - u)^2;  inout u < 0.5 ? 2u^2 : 1 - 2(1 - u)^2.
 *  6. Scale (after fit) size = base x scale, about the clip's own centre.
 *  7. Flip            flipH mirrors the picture left to right, flipV top to bottom, in the clip's own box (before the turn).
 *  8. Rotation        about the clip's centre.
 *  9. Position        centre = (W / 2 + x, H / 2 + y).
 * 10. Fades           a = min(1, tl / fadeIn) x min(1, (dur - tl) / fadeOut)  (a missing or 0 fade counts as 1).
 *                     The picture's opacity is o x a; the sound's level is volume x track volume x a.
 * 11. Text motion     (text clips; A = min(ANIM_US, dur / 2); p = clamp(tl / A) coming in, clamp((dur - tl) / A)
 *                     going out; e = 1 - (1 - p)^3; the way out is the way in played backwards.)
 *                     fade: opacity x p.   rise: opacity x p, y + (1 - e) x 0.6 x size.
 *                     pop: opacity x p, scale x (0.6 + 0.4 e).   slide: opacity x p, x - (1 - e) x 0.25 x W.
 * 12. Colour          on the clip's own pixels, in this order (identity values are skipped):
 *                     brightness: rgb x (1 + brightness);  contrast: (v - 0.5) x contrast + 0.5;  saturation: CSS
 *                     saturate(saturation);  hue: hue-rotate(hue deg);  blur: Gaussian, standard deviation = blur
 *                     canvas pixels;  warmth w: rgb x (1, 1 - 0.08w, 1 - 0.28w) when w > 0, x (1 - 0.28|w|, 1 - 0.08|w|, 1)
 *                     when w < 0;  vignette v: rgb x (1 - 0.85 v g(r)), r = the distance from the clip's centre as a
 *                     share of its half diagonal (measured in the clip's own box, so the falloff is an ellipse),
 *                     g(r) = clamp((r - 0.45) / 0.55).
 *                     The preview draws the first five with the canvas `filter` (brightness, contrast, saturate,
 *                     hue-rotate, blur), warmth as a multiply fill and the vignette as a radial black gradient. The
 *                     export uses ffmpeg filters (colorchannelmixer for the two multiplies, eq, hue, gblur, vignette),
 *                     which round a little differently: contrast and saturation there work on luma and chroma, CSS
 *                     works on RGB, and ffmpeg's vignette has its own falloff. Close, not bit-identical.
 * 13. Transition      into clip B from the clip A that ends where B starts (within MIN_CLIP_US) on the same track,
 *                     over B's first D = transition.dur: p = tl / D, e = p^2 (3 - 2p). While it runs A is still
 *                     painted, under B, HELD ON ITS LAST FRAME (source time in + round((dur - one frame) x speed),
 *                     keys, fades and text motion as at tl = dur; so a clip that fades out has nothing left to show).
 *                     dissolve:   B opacity x p.
 *                     fadeblack:  p < 0.5: only A, its colours x (1 - 2p).  p >= 0.5: only B, its colours x (2p - 1).
 *                     slideleft:  B x + (1 - e) W,  A x - e W.      slideright: B x - (1 - e) W,  A x + e W.
 *                     slideup:    B y + (1 - e) H,  A y - e H.      slidedown:  B y - (1 - e) H,  A y + e H.
 *                     zoom:       B opacity x p, B size x (0.6 + 0.4 e).
 *                     Transitions are picture only: A's sound stops at its end, B's starts at its start.
 *
 * `opacity` 0 layers are left out. Nothing here rounds to whole pixels; renderers round at the very end.
 */

export type MediaSize = { width: number | null | undefined; height: number | null | undefined };
/** The displayed size of a file by Media id; null when it is not known. */
export type MediaLookup = (mediaId: string) => MediaSize | null | undefined;

export type ColourFilter = {
  /** Multiplies rgb: 1 + adjust.brightness. */
  brightness: number;
  contrast: number;
  saturate: number;
  /** Degrees. */
  hue: number;
  /** Canvas pixels (Gaussian standard deviation). */
  blur: number;
  warmth: number;
  vignette: number;
};

export type Layer = {
  clipId: string;
  trackId: string;
  kind: "video" | "image" | "color" | "text";
  mediaId: string | null;
  /** Time since the clip's start. */
  localUs: number;
  /** Where in the file this frame is (video); null for the rest. */
  srcUs: number | null;
  /** The part of the source that shows, as shares cut off each side. All 0 = the whole picture. */
  crop: Crop;
  /** The centre and the size before the turn, canvas pixels. */
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  /** 0 (gone) to 1. */
  opacity: number;
  /** Multiplies the colours after everything else: 1 = as is, 0 = black (fade through black). */
  dim: number;
  filter: ColourFilter | null;
  /** Colour clips. */
  color: string | null;
  /** Text clips: draw text-core `textSvg(text, style, canvas.width, scale)` stretched over w x h. */
  text: string | null;
  style: TextStyle | null;
  /** The clip before a transition, held on its last frame. */
  ghost: boolean;
};

export type Sound = {
  clipId: string;
  trackId: string;
  mediaId: string;
  srcUs: number;
  speed: number;
  /** volume x track volume x fade, 0 to 4. */
  gain: number;
  enhance: boolean;
};

export const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);
const NO_CROP: Crop = { l: 0, t: 0, r: 0, b: 0 };

export function ease(kind: Ease | undefined, u: number): number {
  const x = clamp01(u);
  if (kind === "in") return x * x;
  if (kind === "out") return 1 - (1 - x) * (1 - x);
  if (kind === "inout") return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x);
  return x;
}

export type Keyed = { x: number; y: number; scale: number; rotation: number; opacity: number };

/** A clip's own values: what it has with no keyframes, and what a key falls back to for a field it leaves out. */
export function ownValues(c: Pick<Clip, "transform" | "opacity">): Keyed {
  const t = c.transform ?? IDENTITY;
  return { x: t.x, y: t.y, scale: t.scale, rotation: t.rotation, opacity: c.opacity ?? 1 };
}

const fullKey = (k: Key, own: Keyed): Keyed => ({ x: k.x ?? own.x, y: k.y ?? own.y, scale: k.scale ?? own.scale, rotation: k.rotation ?? own.rotation, opacity: k.opacity ?? own.opacity });

/** Step 5: position, scale, turn and opacity at `tl` (time since the clip's start). */
export function keyedAt(c: Pick<Clip, "transform" | "opacity" | "keys">, tl: number): Keyed {
  const own = ownValues(c);
  const keys = c.keys;
  if (!keys?.length) return own;
  const first = keys[0]!;
  if (tl <= first.t) return fullKey(first, own);
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i]!;
    if (tl > b.t) continue;
    const a = keys[i - 1]!;
    const A = fullKey(a, own);
    const B = fullKey(b, own);
    const e = ease(b.ease, (tl - a.t) / (b.t - a.t));
    const mix = (p: number, q: number) => p + (q - p) * e;
    return { x: mix(A.x, B.x), y: mix(A.y, B.y), scale: mix(A.scale, B.scale), rotation: mix(A.rotation, B.rotation), opacity: mix(A.opacity, B.opacity) };
  }
  return fullKey(keys[keys.length - 1]!, own);
}

/** Step 10: the fade level at `tl`, 0 to 1. The picture and the sound share it. */
export function fadeAt(c: Pick<Clip, "dur" | "fadeIn" | "fadeOut">, tl: number): number {
  const a = c.fadeIn ? clamp01(tl / c.fadeIn) : 1;
  const b = c.fadeOut ? clamp01((c.dur - tl) / c.fadeOut) : 1;
  return a * b;
}

/** Steps 3 and 4: the size a source takes on the canvas before its scale. */
export function fitSize(src: MediaSize | null | undefined, crop: Crop | undefined, fit: Fit | undefined, W: number, H: number): { w: number; h: number } {
  if (fit === "fill") return { w: W, h: H };
  const c = crop ?? NO_CROP;
  const sw = src?.width && src.width > 0 ? src.width : W;
  const sh = src?.height && src.height > 0 ? src.height : H;
  const cw = sw * (1 - c.l - c.r);
  const ch = sh * (1 - c.t - c.b);
  const k = fit === "cover" ? Math.max(W / cw, H / ch) : Math.min(W / cw, H / ch);
  return { w: cw * k, h: ch * k };
}

/** Step 12: the colour controls as the numbers a renderer needs; null when the clip is as shot. */
export function filterOf(a: Adjust | undefined): ColourFilter | null {
  if (!a) return null;
  const f: ColourFilter = { brightness: 1 + (a.brightness ?? 0), contrast: a.contrast ?? 1, saturate: a.saturation ?? 1, hue: a.hue ?? 0, blur: a.blur ?? 0, warmth: a.warmth ?? 0, vignette: a.vignette ?? 0 };
  return f.brightness === 1 && f.contrast === 1 && f.saturate === 1 && f.hue === 0 && f.blur === 0 && f.warmth === 0 && f.vignette === 0 ? null : f;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The canvas / CSS `filter` for a layer: the first five colour steps, then `dim`. "none" when there is nothing to do. */
export function cssFilter(f: ColourFilter | null, dim: number, scale: number): string {
  const parts: string[] = [];
  if (f) {
    if (f.brightness !== 1) parts.push(`brightness(${r3(f.brightness)})`);
    if (f.contrast !== 1) parts.push(`contrast(${r3(f.contrast)})`);
    if (f.saturate !== 1) parts.push(`saturate(${r3(f.saturate)})`);
    if (f.hue !== 0) parts.push(`hue-rotate(${r3(f.hue)}deg)`);
    if (f.blur > 0) parts.push(`blur(${r3(f.blur * scale)}px)`);
  }
  if (dim < 1) parts.push(`brightness(${r3(Math.max(0, dim))})`);
  return parts.length ? parts.join(" ") : "none";
}

/** Warmth as the three numbers rgb is multiplied by. */
export function warmthRgb(w: number): [number, number, number] {
  const a = Math.min(1, Math.abs(w));
  return w >= 0 ? [1, 1 - 0.08 * a, 1 - 0.28 * a] : [1 - 0.28 * a, 1 - 0.08 * a, 1];
}

/** The vignette: how much black lies over a point `r` half diagonals from the clip's centre. */
export const VIGNETTE_INNER = 0.45;
export const VIGNETTE_MAX = 0.85;
export const vignetteAt = (v: number, r: number) => VIGNETTE_MAX * clamp01(v) * clamp01((r - VIGNETTE_INNER) / (1 - VIGNETTE_INNER));

const VISUAL: readonly string[] = ["video", "image", "color", "text"];
const smooth = (p: number) => p * p * (3 - 2 * p);
const cubicOut = (p: number) => 1 - Math.pow(1 - p, 3);

/** One frame of the project, in microseconds (not rounded). */
export const frameDurUs = (fps: number) => US / fps;

/** The clip that ends where `c` starts on its track (within MIN_CLIP_US): the one a transition comes from. */
export function clipBefore(track: Pick<Track, "clips">, c: Clip): Clip | null {
  let best: Clip | null = null;
  for (const x of track.clips) {
    if (x.id === c.id) continue;
    const end = x.start + x.dur;
    if (end <= c.start + 0 && c.start - end <= MIN_CLIP_US && (!best || end > best.start + best.dur)) best = x;
  }
  return best;
}

/** Steps 1 to 12 for one clip at local time `tl`. Null when it has no picture or none is left to see. */
function layerOf(doc: ProjectDoc, track: Track, c: Clip, tl: number, media: MediaLookup | undefined, held: boolean): Layer | null {
  if (!VISUAL.includes(c.kind)) return null;
  const { width: W, height: H, fps } = doc.canvas;
  const k = keyedAt(c, tl);
  let { x, y, scale } = k;
  let opacity = k.opacity * fadeAt(c, tl);
  let base: { w: number; h: number };
  let style: TextStyle | null = null;
  if (c.kind === "text") {
    const L = layoutText(c.text ?? "", c.style, W);
    base = { w: L.width, h: L.height };
    style = c.style ?? null;
    const s = fullStyle(c.style);
    const A = Math.min(ANIM_US, c.dur / 2);
    const motion = (kind: string, p: number) => {
      if (kind === "none" || p >= 1) return;
      const e = cubicOut(p);
      opacity *= p;
      if (kind === "rise") y += (1 - e) * 0.6 * s.size;
      else if (kind === "pop") scale *= 0.6 + 0.4 * e;
      else if (kind === "slide") x -= (1 - e) * 0.25 * W;
    };
    if (A > 0) {
      motion(s.animIn, clamp01(tl / A));
      motion(s.animOut, clamp01((c.dur - tl) / A));
    }
  } else if (c.kind === "color") base = { w: W, h: H };
  else base = fitSize(c.mediaId ? media?.(c.mediaId) : null, c.crop, c.fit, W, H);
  if (!(opacity > 0)) return null;
  const tlSrc = held ? Math.max(0, c.dur - frameDurUs(fps)) : tl;
  return {
    clipId: c.id,
    trackId: track.id,
    kind: c.kind as Layer["kind"],
    mediaId: c.mediaId ?? null,
    localUs: tl,
    srcUs: c.kind === "video" ? (c.in ?? 0) + Math.round(tlSrc * (c.speed ?? 1)) : null,
    crop: c.crop ?? NO_CROP,
    cx: W / 2 + x,
    cy: H / 2 + y,
    w: base.w * scale,
    h: base.h * scale,
    rotation: k.rotation,
    flipH: !!c.transform?.flipH,
    flipV: !!c.transform?.flipV,
    opacity: clamp01(opacity),
    dim: 1,
    filter: c.kind === "text" ? null : filterOf(c.adjust),
    color: c.kind === "color" ? (c.color ?? "#000000") : null,
    text: c.kind === "text" ? (c.text ?? "") : null,
    style,
    ghost: held,
  };
}

/** Step 13 on the incoming layer `b` and the held outgoing layer `a` (either may be null). Returns what is left to paint, A first. */
export function applyTransition(kind: TransitionKind, p: number, a: Layer | null, b: Layer | null, W: number, H: number): Layer[] {
  const e = smooth(clamp01(p));
  const out: Layer[] = [];
  const A = a ? { ...a } : null;
  const B = b ? { ...b } : null;
  if (kind === "dissolve") {
    if (B) B.opacity *= p;
  } else if (kind === "fadeblack") {
    if (p < 0.5) {
      if (A) A.dim = 1 - 2 * p;
      return A ? [A] : [];
    }
    if (B) B.dim = 2 * p - 1;
    return B ? [B] : [];
  } else if (kind === "zoom") {
    if (B) {
      B.opacity *= p;
      B.w *= 0.6 + 0.4 * e;
      B.h *= 0.6 + 0.4 * e;
    }
  } else {
    const dx = kind === "slideleft" ? 1 : kind === "slideright" ? -1 : 0;
    const dy = kind === "slideup" ? 1 : kind === "slidedown" ? -1 : 0;
    if (B) {
      B.cx += dx * (1 - e) * W;
      B.cy += dy * (1 - e) * H;
    }
    if (A) {
      A.cx -= dx * e * W;
      A.cy -= dy * e * H;
    }
  }
  if (A && A.opacity > 0) out.push(A);
  if (B && B.opacity > 0) out.push(B);
  return out;
}

/** Every layer to paint at `t`, bottom first. */
export function frameAt(doc: ProjectDoc, t: number, media?: MediaLookup): Layer[] {
  const { width: W, height: H } = doc.canvas;
  const out: Layer[] = [];
  for (const track of doc.tracks) {
    if (track.hidden || track.kind === "audio") continue;
    for (const c of track.clips) {
      if (t < c.start || t >= c.start + c.dur) continue;
      const tl = t - c.start;
      const b = layerOf(doc, track, c, tl, media, false);
      const tr = c.transition;
      if (tr && tl < tr.dur) {
        const prev = clipBefore(track, c);
        const a = prev ? layerOf(doc, track, prev, prev.dur, media, true) : null;
        out.push(...applyTransition(tr.kind, tl / tr.dur, a, b, W, H));
      } else if (b) out.push(b);
    }
  }
  return out;
}

/** Every sound playing at `t`: videos and audio clips on tracks that are not muted. */
export function soundAt(doc: ProjectDoc, t: number): Sound[] {
  const out: Sound[] = [];
  for (const track of doc.tracks) {
    if (track.muted) continue;
    for (const c of track.clips) {
      if ((c.kind !== "video" && c.kind !== "audio") || !c.mediaId) continue;
      if (t < c.start || t >= c.start + c.dur) continue;
      const tl = t - c.start;
      const speed = c.speed ?? 1;
      out.push({ clipId: c.id, trackId: track.id, mediaId: c.mediaId, srcUs: (c.in ?? 0) + Math.round(tl * speed), speed, gain: (c.volume ?? 1) * (track.volume ?? 1) * fadeAt(c, tl), enhance: !!c.enhance });
    }
  }
  return out;
}

/** The four corners of a layer on the canvas (top left, top right, bottom right, bottom left), after its turn. */
export function layerCorners(l: Pick<Layer, "cx" | "cy" | "w" | "h" | "rotation">): [number, number][] {
  const r = (l.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const pts: [number, number][] = [
    [-l.w / 2, -l.h / 2],
    [l.w / 2, -l.h / 2],
    [l.w / 2, l.h / 2],
    [-l.w / 2, l.h / 2],
  ];
  return pts.map(([px, py]) => [l.cx + px * cos - py * sin, l.cy + px * sin + py * cos]);
}

/**
 * R1579: where a selected layer's turn handle sits, canvas pixels: `gap` above the middle of its top edge, turned
 * with it. When that is off the picture (a clip that fills the frame) it sits the same distance inside the edge.
 */
export function turnHandle(l: Pick<Layer, "cx" | "cy" | "h" | "rotation">, gap: number, W: number, H: number): { x: number; y: number; ex: number; ey: number } {
  const r = (l.rotation * Math.PI) / 180;
  const at = (d: number) => ({ x: l.cx + d * Math.sin(r), y: l.cy - d * Math.cos(r) });
  const edge = at(l.h / 2);
  let p = at(l.h / 2 + gap);
  if (p.x < 0 || p.x > W || p.y < 0 || p.y > H) p = at(Math.max(0, l.h / 2 - gap));
  return { x: p.x, y: p.y, ex: edge.x, ey: edge.y };
}

/** Is the canvas point (px, py) inside the layer? For picking a clip by clicking the preview. */
export function layerHit(l: Pick<Layer, "cx" | "cy" | "w" | "h" | "rotation">, px: number, py: number): boolean {
  const r = (-l.rotation * Math.PI) / 180;
  const dx = px - l.cx;
  const dy = py - l.cy;
  const x = dx * Math.cos(r) - dy * Math.sin(r);
  const y = dx * Math.sin(r) + dy * Math.cos(r);
  return Math.abs(x) <= l.w / 2 && Math.abs(y) <= l.h / 2;
}
