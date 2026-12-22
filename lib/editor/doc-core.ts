import { z } from "zod";

/**
 * R1562: the Editor's project document, pure so the server, the browser and the tests read it the same way. Version 1
 * of the format: a canvas (aspect, size, frame rate) and tracks of clips. Every time is a whole number of microseconds,
 * so cutting, moving and speed changes never collect rounding errors and any frame rate lands on a whole number.
 * Clips on one track never overlap; the renderer (a later round) can rely on that.
 *
 * Export sizes per plan and the preview quality per device live here too: the plan decides the tallest export
 * (Admin > Pricing, Plan.editorExportP), the device only decides how sharp the preview is while editing.
 */

export const DOC_VERSION = 1 as const;
export const US = 1_000_000;
/** The longest timeline: 3 hours. */
export const MAX_DURATION_US = 3 * 3600 * US;
export const MAX_TRACKS = 24;
/** Clips across every track. */
export const MAX_CLIPS = 2000;
/** The stored JSON, in bytes. */
export const MAX_DOC_BYTES = 1_000_000;
export const NAME_MAX = 80;
/** Marks on the ruler. */
export const MARKERS_MAX = 100;
export const TEXT_MAX = 2000;
/** How long a photo lasts when it is placed. */
export const PHOTO_US = 5 * US;
/** The shortest clip: one frame at 60 fps. */
export const MIN_CLIP_US = Math.ceil(US / 60);

export const ASPECTS = ["9:16", "16:9", "1:1", "4:5", "21:9"] as const;
export type Aspect = (typeof ASPECTS)[number];
export const isAspect = (v: unknown): v is Aspect => typeof v === "string" && (ASPECTS as readonly string[]).includes(v);

/** The canvas each aspect edits at (the short side is 1080); exports scale from it. */
export const ASPECT_INFO: Record<Aspect, { width: number; height: number; label: string; use: string }> = {
  "9:16": { width: 1080, height: 1920, label: "Vertical", use: "Reels, Shorts, TikTok" },
  "16:9": { width: 1920, height: 1080, label: "Landscape", use: "YouTube, websites" },
  "1:1": { width: 1080, height: 1080, label: "Square", use: "Feed posts" },
  "4:5": { width: 1080, height: 1350, label: "Portrait", use: "Instagram and Facebook feed" },
  "21:9": { width: 2520, height: 1080, label: "Cinema", use: "Widescreen films" },
};

export const FPS = [24, 25, 30, 50, 60] as const;
export type Fps = (typeof FPS)[number];
export const isFps = (v: unknown): v is Fps => typeof v === "number" && (FPS as readonly number[]).includes(v);

export const TRACK_KINDS = ["video", "audio", "text"] as const;
export const CLIP_KINDS = ["video", "audio", "image", "text", "color"] as const;
export type TrackKind = (typeof TRACK_KINDS)[number];
export type ClipKind = (typeof CLIP_KINDS)[number];
/** Which clips a track holds. A video clip's own sound plays from the video track. */
export const TRACK_HOLDS: Record<TrackKind, readonly ClipKind[]> = { video: ["video", "image", "color"], audio: ["audio"], text: ["text"] };
const FROM_FILE: readonly ClipKind[] = ["video", "audio", "image"];

/** "a video", "an image"; `cap` starts it with a capital. */
export function an(word: string, cap = false): string {
  const s = `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
  return cap ? s[0]!.toUpperCase() + s.slice(1) : s;
}

const Id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "An id is 1 to 40 letters, digits, - or _.");

const Us = z.number().int().min(0).max(MAX_DURATION_US);
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "A colour is #rrggbb.");

/* ------------------------------------------------------------------ R1563: what a clip can carry */

/**
 * How a file fills the canvas before its transform: "contain" fits it whole inside (bars around it), "cover" fills the
 * frame and trims what spills over, "fill" stretches it. Text and colour clips ignore it.
 */
export const FITS = ["contain", "cover", "fill"] as const;
export type Fit = (typeof FITS)[number];

/** Where a visual clip sits: its centre's offset from the canvas centre in canvas pixels, then scale and turn. */
export const Transform = z
  .object({
    x: z.number().min(-20000).max(20000),
    y: z.number().min(-20000).max(20000),
    /** 1 = the size `fit` gives it. */
    scale: z.number().min(0.05).max(10),
    /** Degrees, clockwise. */
    rotation: z.number().min(-360).max(360),
    flipH: z.boolean().optional(),
    flipV: z.boolean().optional(),
  })
  .strict();
export type Transform = z.infer<typeof Transform>;
export const IDENTITY: Transform = { x: 0, y: 0, scale: 1, rotation: 0 };

/** What is cut off each side of the source, as a share of its width or height. */
export const Crop = z
  .object({ l: z.number().min(0).max(0.9), t: z.number().min(0).max(0.9), r: z.number().min(0).max(0.9), b: z.number().min(0).max(0.9) })
  .strict()
  .superRefine((c, ctx) => {
    if (c.l + c.r > 0.95 || c.t + c.b > 0.95) ctx.addIssue({ code: "custom", message: "A crop has to leave some of the picture." });
  });
export type Crop = z.infer<typeof Crop>;

/** Colour controls. Every field is optional; a missing one is "as shot". Both the preview and the export read these. */
export const Adjust = z
  .object({
    /** -1 to 1, 0 = as shot. */
    brightness: z.number().min(-1).max(1).optional(),
    /** 0 to 3, 1 = as shot. */
    contrast: z.number().min(0).max(3).optional(),
    /** 0 (grey) to 3, 1 = as shot. */
    saturation: z.number().min(0).max(3).optional(),
    /** Degrees around the colour wheel. */
    hue: z.number().min(-180).max(180).optional(),
    /** -1 (cooler) to 1 (warmer). */
    warmth: z.number().min(-1).max(1).optional(),
    /** Gaussian blur radius in canvas pixels. */
    blur: z.number().min(0).max(60).optional(),
    /** 0 to 1: how dark the corners get. */
    vignette: z.number().min(0).max(1).optional(),
  })
  .strict();
export type Adjust = z.infer<typeof Adjust>;

/** The cut into a clip from the one just before it on the same track. */
export const TRANSITIONS = ["dissolve", "fadeblack", "slideleft", "slideright", "slideup", "slidedown", "zoom"] as const;
export type TransitionKind = (typeof TRANSITIONS)[number];
export const TRANSITION_LABEL: Record<TransitionKind, string> = { dissolve: "Dissolve", fadeblack: "Fade through black", slideleft: "Slide left", slideright: "Slide right", slideup: "Slide up", slidedown: "Slide down", zoom: "Zoom in" };
export const TRANSITION_MAX_US = 2 * US;
export const Transition = z.object({ kind: z.enum(TRANSITIONS), dur: z.number().int().min(MIN_CLIP_US).max(TRANSITION_MAX_US) }).strict();
export type Transition = z.infer<typeof Transition>;

/**
 * A keyframe: at `t` (from the clip's start) the clip has these values; between keyframes they move in a straight line
 * (or eased, when `ease` is set on the later key). Missing fields keep the clip's own transform and opacity.
 */
export const KEYS_MAX = 30;
export const EASES = ["linear", "in", "out", "inout"] as const;
export type Ease = (typeof EASES)[number];
export const Key = z
  .object({
    t: z.number().int().min(0).max(MAX_DURATION_US),
    x: z.number().min(-20000).max(20000).optional(),
    y: z.number().min(-20000).max(20000).optional(),
    scale: z.number().min(0.05).max(10).optional(),
    rotation: z.number().min(-360).max(360).optional(),
    opacity: z.number().min(0).max(1).optional(),
    ease: z.enum(EASES).optional(),
  })
  .strict();
export type Key = z.infer<typeof Key>;

/** The fonts that ship with Outlly (repo files, also installed in the Docker image), so a preview and its export match. */
export const FONTS = ["Poppins", "Bebas Neue", "Noto Sans Telugu"] as const;
export type FontName = (typeof FONTS)[number];
export const isFont = (v: unknown): v is FontName => typeof v === "string" && (FONTS as readonly string[]).includes(v);

/** How text comes on and goes off. */
export const TEXT_ANIMS = ["none", "fade", "rise", "pop", "slide"] as const;
export type TextAnim = (typeof TEXT_ANIMS)[number];
export const ANIM_US = Math.round(0.4 * US);

export const TextStyle = z
  .object({
    font: z.custom<FontName>(isFont, "Pick a font Outlly ships."),
    /** Canvas pixels. */
    size: z.number().min(8).max(400),
    weight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800), z.literal(900)]),
    color: Hex,
    align: z.enum(["left", "center", "right"]),
    /** A box behind the words. */
    bg: Hex.nullable().optional(),
    bgOpacity: z.number().min(0).max(1).optional(),
    stroke: Hex.nullable().optional(),
    strokeW: z.number().min(0).max(24).optional(),
    shadow: z.boolean().optional(),
    upper: z.boolean().optional(),
    italic: z.boolean().optional(),
    /** Line height as a multiple of the size. */
    lineHeight: z.number().min(0.7).max(3).optional(),
    /** Letter spacing in em. */
    letter: z.number().min(-0.2).max(1).optional(),
    /** The widest a line gets, as a share of the canvas width; longer lines wrap. */
    maxW: z.number().min(0.1).max(1).optional(),
    animIn: z.enum(TEXT_ANIMS).optional(),
    animOut: z.enum(TEXT_ANIMS).optional(),
  })
  .strict();
export type TextStyle = z.infer<typeof TextStyle>;
export const DEFAULT_TEXT: TextStyle = { font: "Poppins", size: 72, weight: 700, color: "#ffffff", align: "center", stroke: "#000000", strokeW: 0, shadow: true, lineHeight: 1.15, maxW: 0.86, animIn: "fade", animOut: "fade" };

const VISUAL: readonly string[] = ["video", "image", "color", "text"];
const HAS_SOUND: readonly string[] = ["video", "audio"];

export const Clip = z
  .object({
    id: Id,
    kind: z.enum(CLIP_KINDS),
    /** Where it starts on the timeline. */
    start: Us,
    /** How long it lasts on the timeline. */
    dur: z.number().int().min(MIN_CLIP_US).max(MAX_DURATION_US),
    /** Where in the source file it starts (video and audio). */
    in: Us.optional(),
    /** 1 = normal; the source plays `dur * speed` of itself. */
    speed: z.number().min(0.1).max(16).optional(),
    /** 0 to 2; 1 = as recorded. */
    volume: z.number().min(0).max(2).optional(),
    mediaId: z.string().min(1).max(64).optional(),
    text: z.string().max(TEXT_MAX).optional(),
    color: Hex.optional(),
    name: z.string().max(NAME_MAX).optional(),
    /** R1563: framing, look and motion (visual clips). */
    fit: z.enum(FITS).optional(),
    transform: Transform.optional(),
    crop: Crop.optional(),
    /** 0 to 1. */
    opacity: z.number().min(0).max(1).optional(),
    adjust: Adjust.optional(),
    keys: z.array(Key).max(KEYS_MAX).optional(),
    transition: Transition.optional(),
    /** Fades at the start and end, for the picture and the sound alike. */
    fadeIn: z.number().int().min(0).max(MAX_DURATION_US).optional(),
    fadeOut: z.number().int().min(0).max(MAX_DURATION_US).optional(),
    /** Text clips. */
    style: TextStyle.optional(),
    /** Sound: lower background noise and even out the level. */
    enhance: z.boolean().optional(),
    /** Where a caption clip came from (the clip it transcribes), so captions can be redone. */
    captionOf: Id.optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (!VISUAL.includes(c.kind) && (c.fit || c.transform || c.crop || c.opacity !== undefined || c.adjust || c.keys?.length)) ctx.addIssue({ code: "custom", message: `${an(c.kind, true)} clip has no picture to frame.`, path: ["transform"] });
    if (c.kind !== "text" && c.style) ctx.addIssue({ code: "custom", message: "Only text clips have a text style.", path: ["style"] });
    if (!HAS_SOUND.includes(c.kind) && (c.volume !== undefined || c.enhance)) ctx.addIssue({ code: "custom", message: `${an(c.kind, true)} clip has no sound.`, path: ["volume"] });
    if (c.kind !== "video" && c.kind !== "image" && c.crop) ctx.addIssue({ code: "custom", message: "Only videos and photos can be cropped.", path: ["crop"] });
    if ((c.fadeIn ?? 0) + (c.fadeOut ?? 0) > c.dur) ctx.addIssue({ code: "custom", message: "The fades are longer than the clip.", path: ["fadeIn"] });
    if (c.transition && c.transition.dur > c.dur) ctx.addIssue({ code: "custom", message: "The transition is longer than the clip.", path: ["transition"] });
    if (c.keys) {
      for (let i = 0; i < c.keys.length; i++) {
        const k = c.keys[i]!;
        if (k.t > c.dur) ctx.addIssue({ code: "custom", message: "A keyframe is past the end of its clip.", path: ["keys"] });
        if (i > 0 && k.t <= c.keys[i - 1]!.t) ctx.addIssue({ code: "custom", message: "Keyframes go in time order, one per moment.", path: ["keys"] });
      }
    }
    if (FROM_FILE.includes(c.kind) && !c.mediaId) ctx.addIssue({ code: "custom", message: `${an(c.kind, true)} clip needs its file.`, path: ["mediaId"] });
    if (!FROM_FILE.includes(c.kind) && c.mediaId) ctx.addIssue({ code: "custom", message: `${an(c.kind, true)} clip has no file.`, path: ["mediaId"] });
    if (c.kind === "text" && !c.text?.trim()) ctx.addIssue({ code: "custom", message: "A text clip needs its words.", path: ["text"] });
    if (c.kind === "color" && !c.color) ctx.addIssue({ code: "custom", message: "A colour clip needs its colour.", path: ["color"] });
    if (c.start + c.dur > MAX_DURATION_US) ctx.addIssue({ code: "custom", message: "The timeline is at most 3 hours long.", path: ["dur"] });
  });
export type Clip = z.infer<typeof Clip>;

export const Track = z
  .object({
    id: Id,
    kind: z.enum(TRACK_KINDS),
    name: z.string().max(NAME_MAX).optional(),
    muted: z.boolean().optional(),
    hidden: z.boolean().optional(),
    locked: z.boolean().optional(),
    /** R1563: the whole track's level, 0 to 2. */
    volume: z.number().min(0).max(2).optional(),
    clips: z.array(Clip).max(MAX_CLIPS),
  })
  .strict()
  .superRefine((t, ctx) => {
    const sorted = [...t.clips].sort((a, b) => a.start - b.start);
    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i]!;
      if (!TRACK_HOLDS[t.kind].includes(c.kind)) ctx.addIssue({ code: "custom", message: `${an(t.kind, true)} track can't hold ${an(c.kind)} clip.`, path: ["clips"] });
      const prev = sorted[i - 1];
      if (prev && prev.start + prev.dur > c.start) ctx.addIssue({ code: "custom", message: "Two clips on one track overlap.", path: ["clips"] });
      // R1563: a transition joins two clips that touch (within one frame at 60 fps), and fits inside the one before.
      if (c.transition) {
        if (!prev || c.start - (prev.start + prev.dur) > MIN_CLIP_US) ctx.addIssue({ code: "custom", message: "A transition needs a clip right before it on the same track.", path: ["clips"] });
        else if (c.transition.dur > prev.dur) ctx.addIssue({ code: "custom", message: "The transition is longer than the clip before it.", path: ["clips"] });
      }
    }
  });
export type Track = z.infer<typeof Track>;

export const Canvas = z
  .object({
    aspect: z.enum(ASPECTS),
    width: z.number().int(),
    height: z.number().int(),
    fps: z.custom<Fps>(isFps, "Pick 24, 25, 30, 50 or 60 frames a second."),
    background: Hex,
  })
  .strict()
  .superRefine((c, ctx) => {
    const want = ASPECT_INFO[c.aspect];
    if (c.width !== want.width || c.height !== want.height) ctx.addIssue({ code: "custom", message: `A ${c.aspect} canvas is ${want.width} x ${want.height}.`, path: ["width"] });
  });
export type Canvas = z.infer<typeof Canvas>;

export const ProjectDoc = z
  .object({
    v: z.literal(DOC_VERSION),
    canvas: Canvas,
    tracks: z.array(Track).min(1).max(MAX_TRACKS),
    /** R1563: marks on the ruler (times in order, one per moment), to snap to. The export ignores them. */
    markers: z.array(Us).max(MARKERS_MAX).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    const tracks = new Set<string>();
    const clips = new Set<string>();
    let n = 0;
    for (const t of d.tracks) {
      if (tracks.has(t.id)) ctx.addIssue({ code: "custom", message: "Two tracks share an id.", path: ["tracks"] });
      tracks.add(t.id);
      for (const c of t.clips) {
        if (clips.has(c.id)) ctx.addIssue({ code: "custom", message: "Two clips share an id.", path: ["tracks"] });
        clips.add(c.id);
        n++;
      }
    }
    if (n > MAX_CLIPS) ctx.addIssue({ code: "custom", message: `A project holds at most ${MAX_CLIPS} clips.`, path: ["tracks"] });
    const m = d.markers ?? [];
    for (let i = 1; i < m.length; i++) if (m[i]! <= m[i - 1]!) ctx.addIssue({ code: "custom", message: "Markers go in time order, one per moment.", path: ["markers"] });
  });
export type ProjectDoc = z.infer<typeof ProjectDoc>;

/** A stored or sent doc, checked. The first problem is the message. */
export function parseDoc(raw: unknown): { ok: true; doc: ProjectDoc } | { ok: false; error: string } {
  let v = raw;
  if (typeof raw === "string") {
    if (raw.length > MAX_DOC_BYTES) return { ok: false, error: "That project is too large to save." };
    try {
      v = JSON.parse(raw);
    } catch {
      return { ok: false, error: "That project isn't readable." };
    }
  }
  const r = ProjectDoc.safeParse(v);
  if (!r.success) return { ok: false, error: r.error.issues[0]?.message ?? "That project isn't valid." };
  return { ok: true, doc: r.data };
}

/** The JSON stored for a doc, or null when it is over the size limit. */
export function docJson(doc: ProjectDoc): string | null {
  const s = JSON.stringify(doc);
  return new TextEncoder().encode(s).length > MAX_DOC_BYTES ? null : s;
}

export function emptyCanvas(aspect: Aspect = "9:16", fps: Fps = 30): Canvas {
  const a = ASPECT_INFO[aspect];
  return { aspect, width: a.width, height: a.height, fps, background: "#000000" };
}

/** A new project: one video track and one audio track, nothing on them. */
export function newDoc(aspect: Aspect = "9:16", fps: Fps = 30): ProjectDoc {
  return { v: DOC_VERSION, canvas: emptyCanvas(aspect, fps), tracks: [{ id: "v1", kind: "video", clips: [] }, { id: "a1", kind: "audio", clips: [] }] };
}

/** The aspect closest to a file's shape (by ratio, on a log scale so 2:1 and 1:2 are as far from square). Unknown = vertical. */
export function nearestAspect(width: number | null | undefined, height: number | null | undefined): Aspect {
  if (!width || !height || width <= 0 || height <= 0) return "9:16";
  const r = Math.log(width / height);
  let best: Aspect = "9:16";
  let gap = Infinity;
  for (const a of ASPECTS) {
    const { width: w, height: h } = ASPECT_INFO[a];
    const d = Math.abs(Math.log(w / h) - r);
    if (d < gap) (gap = d), (best = a);
  }
  return best;
}

export type SourceFile = { id: string; kind: "video" | "image"; duration: number | null; width: number | null; height: number | null };

/** How long a file lasts on the timeline when it is placed whole. A video with no known length gets a photo's time. */
export function fileUs(f: Pick<SourceFile, "kind" | "duration">): number {
  if (f.kind === "image" || !f.duration || !(f.duration > 0)) return PHOTO_US;
  return Math.min(MAX_DURATION_US, Math.max(MIN_CLIP_US, Math.round(f.duration * US)));
}

/** A project made from one file: the file on the video track, the canvas shaped like it unless an aspect is asked for. */
export function docFromMedia(f: SourceFile, aspect?: Aspect, fps: Fps = 30): ProjectDoc {
  const d = newDoc(aspect ?? nearestAspect(f.width, f.height), fps);
  const clip: Clip = f.kind === "image" ? { id: "c1", kind: "image", start: 0, dur: PHOTO_US, mediaId: f.id } : { id: "c1", kind: "video", start: 0, dur: fileUs(f), in: 0, speed: 1, volume: 1, mediaId: f.id };
  d.tracks[0]!.clips.push(clip);
  return d;
}

/** The timeline's length: where its last clip ends. */
export function docDurationUs(doc: ProjectDoc): number {
  let end = 0;
  for (const t of doc.tracks) for (const c of t.clips) end = Math.max(end, c.start + c.dur);
  return end;
}

export const clipCount = (doc: ProjectDoc) => doc.tracks.reduce((n, t) => n + t.clips.length, 0);

/** Every file the project uses, once each, in timeline order. */
export function docMediaIds(doc: ProjectDoc): string[] {
  const all = doc.tracks.flatMap((t) => t.clips).filter((c) => c.mediaId).sort((a, b) => a.start - b.start);
  return [...new Set(all.map((c) => c.mediaId!))];
}

/** The file the project's card shows: the earliest video or photo on the first video track that has one. */
export function coverMediaId(doc: ProjectDoc): string | null {
  for (const t of doc.tracks) {
    if (t.kind !== "video") continue;
    const first = [...t.clips].filter((c) => (c.kind === "video" || c.kind === "image") && c.mediaId).sort((a, b) => a.start - b.start)[0];
    if (first) return first.mediaId!;
  }
  return null;
}

/** The same doc on another canvas. Clips keep their times; framing is the renderer's (fit inside, centred). */
export function withCanvas(doc: ProjectDoc, aspect: Aspect, fps: Fps = doc.canvas.fps): ProjectDoc {
  return { ...doc, canvas: { ...emptyCanvas(aspect, fps), background: doc.canvas.background } };
}

/** "0:05", "1:05", "1:02:05"; tenths under 10 seconds when asked ("4.2s" style is the caller's). */
export function clock(us: number): string {
  const s = Math.max(0, Math.round(us / US));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/* ------------------------------------------------------------------ export sizes per plan */

/** The export heights an admin can pick for a plan (the short side of the frame). */
export const EXPORT_P = [720, 1080, 1440, 2160] as const;
export type ExportP = (typeof EXPORT_P)[number];
export const isExportP = (v: unknown): v is ExportP => typeof v === "number" && (EXPORT_P as readonly number[]).includes(v);

/** Plan.editorExportP = 0 means this: Free 720p, Starter and Creator 1080p, Studio and Pro (agencies) 4K. Any other plan 1080p. */
export const EXPORT_DEFAULT_P: Record<string, ExportP> = { free: 720, starter: 1080, creator: 1080, studio: 2160, "pro-manager": 2160 };
export const EXPORT_FALLBACK_P: ExportP = 1080;

/** The tallest export a plan allows: its own setting when an admin picked one, else the default for its slug. */
export function exportMaxP(planSlug: string | null | undefined, stored: number | null | undefined): ExportP {
  if (isExportP(stored)) return stored;
  return EXPORT_DEFAULT_P[planSlug ?? ""] ?? EXPORT_FALLBACK_P;
}

export const pLabel = (p: number) => (p >= 2160 ? "4K" : `${p}p`);

/** The export sizes a plan can choose from, smallest first. */
export const exportChoices = (maxP: number): ExportP[] => EXPORT_P.filter((p) => p <= maxP);

/** The frame an export at `p` renders: the canvas scaled so its short side is `p`, both sides even (H.264 needs it). */
export function exportSize(canvas: Pick<Canvas, "width" | "height">, p: number): { width: number; height: number } {
  const k = p / Math.min(canvas.width, canvas.height);
  const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
  return { width: even(canvas.width * k), height: even(canvas.height * k) };
}

/* ------------------------------------------------------------------ preview quality per device */

/**
 * What the browser says about the device it runs on. Every field may be missing (Safari and Firefox report no memory;
 * Chrome caps it at 8), so the tier leans to the middle when it does not know.
 */
export type DeviceInfo = { cores: number | null; memoryGb: number | null; mobile: boolean; saveData: boolean; webcodecs: boolean };
export type DeviceTier = "light" | "balanced" | "full";

export function deviceTier(d: DeviceInfo): DeviceTier {
  if (d.saveData) return "light";
  const cores = d.cores && d.cores > 0 ? d.cores : 4;
  const mem = d.memoryGb && d.memoryGb > 0 ? d.memoryGb : 4;
  if (cores <= 2 || mem <= 2) return "light";
  if (d.mobile) return cores >= 6 && mem >= 4 ? "balanced" : "light";
  if (cores >= 8 && mem >= 8 && d.webcodecs) return "full";
  return "balanced";
}

/** The preview's short side while editing, per tier. Exports are never affected: they render on the server. */
export const PREVIEW_P: Record<DeviceTier, number> = { light: 360, balanced: 540, full: 720 };
export const TIER_LABEL: Record<DeviceTier, string> = { light: "Light", balanced: "Balanced", full: "Full" };
