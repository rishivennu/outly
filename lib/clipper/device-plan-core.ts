import { z } from "zod";
import { ASPECT_INFO, DOC_VERSION, MIN_CLIP_US, US, type Clip as DocClip, type Crop, type ProjectDoc } from "../editor/doc-core";
import { cuesWithin } from "./executor-core";
import { REFRAME_MODES, drawFor, splitWindow, type ReframePlan } from "./reframe-core";
import { ASPECTS, type Aspect } from "./settings-core";
import { PART_MAX_SEC, keptLength, lineThroughCuts, type Span } from "./modes-core";
import type { MediaRef } from "../render/job-core";

/**
 * R1582 (Phase 4): one Clipper clip as plain, checked instructions, and those instructions as an editor timeline the
 * device render worker already makes (lib/client/render). The AI analysis stays where it is (the server picks the
 * moments and writes the words); this is the last step, the picture, made on the creator's device instead of on
 * Outlly's servers. The framing is the in-tab one: Auto is the centre crop the preview shows (speaker tracking is a
 * server feature), Crop, Whole picture (over a blurred copy) and Split screen match the server's windows.
 */

export const CAPTION_STYLES = ["pop", "box", "clean"] as const;
export const CAPTION_POSITIONS = ["bottom", "middle", "top"] as const;
export type CaptionStyle = (typeof CAPTION_STYLES)[number];
export type CaptionPos = (typeof CAPTION_POSITIONS)[number];

/** The frame rate a clip is made at (the in-tab recorder's, and the server's). */
export const CLIP_FPS = 30;
/** Whole picture: the copy behind it is blurred this much (canvas pixels) and darkened by a quarter, as in the tab. */
export const BACKDROP_BLUR = 36;
export const BACKDROP_DIM = -0.25;
/** A caption line longer than this is cut (the editor's own line limit is far below it). */
export const CAPTION_TEXT_MAX = 500;
export const CAPTIONS_MAX = 600;
/** R1590: silence removal keeps at most this many stretches of one clip. */
export const KEEP_MAX = 400;

const unit = z.number().min(0).max(1);
const secs = z.number().finite().min(0);

export const ClipInstructions = z
  .object({
    aspect: z.enum(ASPECTS),
    /** Seconds in the source. */
    start: secs,
    end: secs,
    source: z.object({ width: z.number().int().min(16).max(8192), height: z.number().int().min(16).max(8192), duration: z.number().finite().positive(), hasAudio: z.boolean() }).strict(),
    reframe: z.object({ mode: z.enum(REFRAME_MODES), x: unit, y: unit, a: unit.optional(), b: unit.optional() }).strict(),
    /** Seconds from the clip's start, in order. Empty when the words are not burned in. */
    captions: z.array(z.object({ start: secs, end: secs, text: z.string().min(1).max(CAPTION_TEXT_MAX) }).strict()).max(CAPTIONS_MAX),
    style: z.enum(CAPTION_STYLES),
    pos: z.enum(CAPTION_POSITIONS),
    /** R1590: the stretches silence removal keeps, in clip seconds and in order; missing = the whole clip. */
    keep: z.array(z.object({ from: secs, to: secs }).strict()).min(1).max(KEEP_MAX).optional(),
    /** R1590: the creator's branding drawn in a corner for the whole clip. */
    brand: z.boolean().optional(),
    /** R1590: background music under the voice: the track's length (it repeats) and its level. */
    music: z.object({ duration: z.number().finite().min(1), volume: z.number().min(0).max(1) }).strict().nullable().optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const len = p.end - p.start;
    if (p.keep)
      for (let i = 0; i < p.keep.length; i++) {
        const s = p.keep[i]!;
        if (!(s.to > s.from) || s.to > len + 0.01 || (i && s.from < p.keep[i - 1]!.to - 1e-6)) ctx.addIssue({ code: "custom", message: "The stretches kept after silence removal are out of order.", path: ["keep", i] });
      }
    if (!(len >= 1)) ctx.addIssue({ code: "custom", message: "The clip is shorter than a second.", path: ["end"] });
    // R1590: a Sequential Split part runs up to 10 minutes (an AI moment's 90 s is kept where moments are made).
    if (len > PART_MAX_SEC + 1) ctx.addIssue({ code: "custom", message: `A clip is at most ${PART_MAX_SEC / 60} minutes.`, path: ["end"] });
    if (p.end > p.source.duration + 0.25) ctx.addIssue({ code: "custom", message: "The clip runs past the end of the video.", path: ["end"] });
    for (let i = 0; i < p.captions.length; i++) {
      const c = p.captions[i]!;
      if (!(c.end > c.start)) ctx.addIssue({ code: "custom", message: `Subtitle line ${i + 1} ends before it starts.`, path: ["captions", i] });
      if (i && c.start < p.captions[i - 1]!.start) ctx.addIssue({ code: "custom", message: "The subtitle lines are out of order.", path: ["captions", i] });
    }
  });
export type ClipInstructions = z.infer<typeof ClipInstructions>;

export type PlanInput = {
  clip: { start: number; end: number; aspect: Aspect; reframe: ReframePlan };
  source: { width: number; height: number; duration: number; hasAudio: boolean };
  /** Source-time lines to burn in, or null for none. */
  cues: readonly { start: number; end: number; text: string }[] | null;
  style: CaptionStyle;
  pos: CaptionPos;
  /** R1590: what silence removal keeps (clip seconds), or null for the whole clip. */
  keep?: readonly Span[] | null;
  brand?: boolean;
  music?: { duration: number; volume: number } | null;
};

/** The clip, its source and its words, as instructions (or the first reason they can't be made). */
export function clipInstructions(i: PlanInput): { ok: true; plan: ClipInstructions } | { ok: false; error: string } {
  const keep = i.keep && i.keep.length ? i.keep.map((s) => ({ from: round(s.from), to: round(s.to) })) : null;
  let lines = i.cues ? cuesWithin(i.cues.map((c) => ({ start: c.start, end: c.end, text: c.text.trim().slice(0, CAPTION_TEXT_MAX) })), i.clip).filter((c) => c.text && c.end - c.start > 0.01) : [];
  // A line said across a cut pause shows over the stretches it is heard in; one said only in a cut is gone.
  if (keep) lines = lines.flatMap((c) => {
    const t = lineThroughCuts(keep, c.start, c.end);
    return t ? [{ ...c, ...t }] : [];
  });
  lines.sort((a, b) => a.start - b.start);
  const r = ClipInstructions.safeParse({
    aspect: i.clip.aspect,
    start: i.clip.start,
    end: i.clip.end,
    source: { width: Math.round(i.source.width), height: Math.round(i.source.height), duration: i.source.duration, hasAudio: i.source.hasAudio },
    reframe: { mode: i.clip.reframe.mode, x: i.clip.reframe.x, y: i.clip.reframe.y, ...(i.clip.reframe.mode === "split" ? { a: i.clip.reframe.a ?? 0.25, b: i.clip.reframe.b ?? 0.75 } : {}) },
    captions: lines.slice(0, CAPTIONS_MAX).map((c) => ({ start: round(c.start), end: round(c.end), text: c.text })),
    style: i.style,
    pos: i.pos,
    ...(keep ? { keep } : {}),
    ...(i.brand ? { brand: true } : {}),
    ...(i.music ? { music: { duration: i.music.duration, volume: Math.min(1, Math.max(0, i.music.volume)) } } : {}),
  });
  if (!r.success) return { ok: false, error: r.error.issues[0]?.message ?? "This clip can't be made on this device." };
  return { ok: true, plan: r.data };
}

const round = (n: number, d = 1e6) => Math.round(n * d) / d;

/** A rectangle in source pixels, and where it lands on the canvas. */
type Rect = { sx: number; sy: number; sw: number; sh: number };
type Box = { x: number; y: number; w: number; h: number };

/** What is cut off one side, as a share; past the editor crop's limit the window can't be made. */
const side = (n: number) => {
  const v = Math.max(0, round(n));
  if (v > 0.9) throw new PlanProblem("This framing keeps too little of the picture to make on this device.");
  return v;
};

export class PlanProblem extends Error {}

/**
 * One window of the source as an editor clip: the rectangle becomes a crop, the clip is fitted whole ("contain")
 * and scaled so it covers `box`. A window with the box's shape lands on it.
 */
export function windowClip(id: string, src: { width: number; height: number }, r: Rect, box: Box, W: number, H: number, timing: { dur: number; in: number }, volume: number): DocClip {
  const crop: Crop = { l: side(r.sx / src.width), t: side(r.sy / src.height), r: side((src.width - r.sx - r.sw) / src.width), b: side((src.height - r.sy - r.sh) / src.height) };
  if (crop.l + crop.r > 0.95 || crop.t + crop.b > 0.95) throw new PlanProblem("This framing keeps too little of the picture to make on this device.");
  const cw = src.width * (1 - crop.l - crop.r);
  const ch = src.height * (1 - crop.t - crop.b);
  const k = Math.min(W / cw, H / ch);
  // Covers the box: the window's whole-pixel rounding never leaves a hairline bar (at most a pixel spills over).
  const scale = round(Math.max(box.w / (cw * k), box.h / (ch * k)), 1e5);
  return {
    id,
    kind: "video",
    start: 0,
    dur: timing.dur,
    in: timing.in,
    mediaId: SOURCE_ID,
    fit: "contain",
    crop,
    transform: { x: round(box.x + box.w / 2 - W / 2, 1e3), y: round(box.y + box.h / 2 - H / 2, 1e3), scale, rotation: 0 },
    volume,
  };
}

/** The media id the source has inside the plan's timeline; caption pictures are `cue-<n>`. */
export const SOURCE_ID = "source";
export const cueId = (n: number) => `cue-${n}`;
/** R1590: the branding picture and the music track inside the timeline. */
export const BRAND_ID = "brand";
export const MUSIC_ID = "music";
/** The music fades out over the clip's last second. */
export const MUSIC_FADE_US = 1_000_000;

/** Where a drawn caption sits: a band across the whole canvas (canvas pixels). */
export type CaptionBand = { top: number; height: number };

/**
 * The instructions as a one-file editor timeline: the framing on the bottom tracks, each caption line a picture on
 * top (drawn on the page with the Caption Studio's drawCue, so it looks as the tab and the server make it). `bands`
 * gives each caption's band, in the caption's order, null for one that drew nothing.
 */
export function planDoc(p: ClipInstructions, bands: readonly (CaptionBand | null)[], brandBand: CaptionBand | null = null): ProjectDoc {
  const info = ASPECT_INFO[p.aspect];
  const W = info.width;
  const H = info.height;
  const src = { width: p.source.width, height: p.source.height };
  const timing = { dur: Math.max(MIN_CLIP_US, Math.round((p.end - p.start) * US)), in: Math.round(p.start * US) };
  // R1590: silence removal: every picture clip is laid down once per kept stretch, end to end.
  const spans = p.keep && p.keep.length ? p.keep : null;
  const total = spans ? Math.max(MIN_CLIP_US, Math.round(keptLength(spans) * US)) : timing.dur;
  const sound = p.source.hasAudio ? 1 : 0;
  const video: DocClip[][] = [];
  const mode = p.reframe.mode;
  if (mode === "split") {
    const a = splitWindow(src.width, src.height, p.aspect, p.reframe.a ?? 0.25);
    const b = splitWindow(src.width, src.height, p.aspect, p.reframe.b ?? 0.75);
    const second: Box = a.stacked ? { x: 0, y: a.dh, w: a.dw, h: H - a.dh } : { x: a.dw, y: 0, w: W - a.dw, h: a.dh };
    video.push([windowClip("first", src, a, { x: 0, y: 0, w: a.dw, h: a.dh }, W, H, timing, sound)]);
    video.push([windowClip("second", src, b, second, W, H, timing, 0)]);
  } else {
    const d = drawFor(src.width, src.height, p.reframe, p.aspect);
    const front = windowClip("picture", src, d, { x: d.dx, y: d.dy, w: d.dw, h: d.dh }, W, H, timing, sound);
    if (d.backdrop) {
      // Behind the whole picture: the same frames, filling the canvas, blurred and darker, with no sound of their own.
      video.push([{ id: "backdrop", kind: "video", start: 0, dur: timing.dur, in: timing.in, mediaId: SOURCE_ID, fit: "cover", adjust: { blur: BACKDROP_BLUR, brightness: BACKDROP_DIM }, volume: 0 }]);
    }
    video.push([front]);
  }
  const caps: DocClip[] = [];
  for (let i = 0; i < p.captions.length; i++) {
    const c = p.captions[i]!;
    const band = bands[i];
    if (!band || band.height <= 0) continue;
    const start = Math.round(c.start * US);
    // One line at a time, as the tab shows them: a line ends where the next one starts.
    const next = p.captions[i + 1];
    const end = Math.min(total, Math.round(c.end * US), next ? Math.round(next.start * US) : Infinity);
    if (end - start < MIN_CLIP_US) continue;
    caps.push({ id: cueId(i), kind: "image", start, dur: end - start, mediaId: cueId(i), fit: "contain", transform: { x: 0, y: round(band.top + band.height / 2 - H / 2, 1e3), scale: 1, rotation: 0 } });
  }
  if (spans) {
    for (let n = 0; n < video.length; n++) {
      const out: DocClip[] = [];
      for (const c of video[n]!) {
        let from = 0;
        spans.forEach((s, k) => {
          const a = Math.round(from * US);
          from += s.to - s.from;
          const b = Math.min(total, Math.round(from * US));
          if (b - a < MIN_CLIP_US) return;
          out.push({ ...c, id: k ? `${c.id}-${k}` : c.id, start: a, dur: b - a, in: Math.round((p.start + s.from) * US) });
        });
      }
      video[n] = out;
    }
  }
  const tracks: ProjectDoc["tracks"] = video.map((clips, n) => ({ id: `v${n}`, kind: "video" as const, clips }));
  if (p.brand && brandBand && brandBand.height > 0)
    tracks.push({ id: "brand", kind: "video", clips: [{ id: BRAND_ID, kind: "image", start: 0, dur: total, mediaId: BRAND_ID, fit: "contain", transform: { x: 0, y: round(brandBand.top + brandBand.height / 2 - H / 2, 1e3), scale: 1, rotation: 0 } }] });
  if (caps.length) tracks.push({ id: "words", kind: "video", clips: caps });
  if (p.music) {
    const len = Math.max(MIN_CLIP_US, Math.round(p.music.duration * US));
    const clips: DocClip[] = [];
    for (let at = 0, k = 0; at < total; at += len, k++) {
      const dur = Math.min(len, total - at);
      if (dur < MIN_CLIP_US) break;
      clips.push({ id: `music-${k}`, kind: "audio", start: at, dur, in: 0, mediaId: MUSIC_ID, volume: round(p.music.volume, 1e3) });
    }
    const last = clips[clips.length - 1];
    if (last) last.fadeOut = Math.min(MUSIC_FADE_US, last.dur);
    if (clips.length) tracks.push({ id: "music", kind: "audio", clips });
  }
  return { v: DOC_VERSION, canvas: { aspect: p.aspect, width: W, height: H, fps: CLIP_FPS, background: "#000000" }, tracks };
}

/**
 * Each drawn subtitle line as a timeline file (R1582 QA: the worker found no file for `cue-<n>` and stopped). The
 * worker takes the picture itself, so the link is never read; the size is the picture's.
 */
export function stillRefs(stills: Readonly<Record<string, { width: number; height: number }>>): Record<string, MediaRef> {
  const out: Record<string, MediaRef> = {};
  for (const [id, b] of Object.entries(stills)) out[id] = { id, kind: "image", url: "", name: id === BRAND_ID ? "your branding" : "a subtitle line", width: b.width, height: b.height, hasAudio: false };
  return out;
}

/**
 * The rows a drawn caption covers, from its picture's alpha (one byte in four), with a little room for the stroke;
 * null when nothing was drawn. `pad` is in pixels.
 */
export function bandOf(alpha: (y: number) => boolean, height: number, pad = 4): CaptionBand | null {
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++)
    if (alpha(y)) {
      if (top < 0) top = y;
      bottom = y;
    }
  if (top < 0) return null;
  const t = Math.max(0, top - pad);
  const b = Math.min(height, bottom + 1 + pad);
  return { top: t, height: b - t };
}
