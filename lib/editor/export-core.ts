import { ANIM_US, EXPORT_P, US, exportSize, isExportP, pLabel, type Canvas, type Clip, type ExportP, type ProjectDoc, type TextStyle, type Track } from "./doc-core";
import { clipBefore, filterOf, fitSize, keyedAt, ownValues, warmthRgb, VIGNETTE_INNER, VIGNETTE_MAX } from "./frame-core";
import { fullStyle, layoutText } from "./text-core";
import { INPUT_FORMAT, isUrl, protocolsFor } from "../clipper/render-core";

/**
 * R1564: a project's timeline as ONE ffmpeg command with ONE filter graph. Pure: no files, no database, no ffmpeg.
 *
 * It draws what lib/editor/frame-core.ts says the canvas shows (read its header first: the numbers below are the same
 * maths, written as ffmpeg expressions in seconds).
 *
 * WHAT REACHES FFMPEG. Numbers this file formats itself, colours it has checked are #rrggbb, labels it makes up, and
 * the paths the caller hands in (its own work folder or its own signed address). No word a person typed is ever part of
 * an argument: text clips arrive as PNG files the caller rasterises from text-core's SVG, a clip's name is never read.
 * Every filter used is in FILTERS; the tests check a built graph against that list.
 *
 * THE GRAPH. A background of the canvas colour runs the whole length. Every clip that shows a picture becomes one
 * chain (its own input, so two cuts of one file never fight over a decoder) and is laid over the picture so far, in
 * track order (the first track is the bottom), each inside its own time window:
 *   time     setpts (speed and where it sits on the timeline), fps (the canvas rate), trim (whole frames), tpad (the
 *            last frame held under the next clip's transition)
 *   shape    crop (shares of the source), scale (to the size it has on the export, at its largest), hflip / vflip
 *   colour   lutyuv (brightness, contrast, saturation in one table), gblur, colorchannelmixer (hue and warmth as one
 *            matrix in RGB: the same numbers as the preview's CSS hue-rotate),
 *            a black overlay whose alpha is the vignette (made once with geq)
 *   turn     rotate (an expression when keyframes turn it), transpose for quarter turns
 *   opacity  lutyuv on alpha (a fixed level, or one step per run of frames when keyframes change it), fade with
 *            alpha=1 for fades, text coming on and going off, dissolves
 *   size     scale with eval=frame when keyframes, a pop or a zoom change the size while it plays
 *   place    overlay x / y, expressions when anything moves
 * Sound: every clip with sound is trimmed, sped (atempo), cleaned when asked (highpass, afftdn, loudnorm), levelled
 * (volume, afade), delayed to its place (adelay) and mixed (amix) over a bed of silence the length of the video, then
 * held under full scale by alimiter. A project with no sound still gets a silent track.
 *
 * Colour: pictures made here (the background, photos, text) are converted to video colours with the BT.709 matrix and
 * the file is tagged BT.709. Video sources are passed through as they are, so an SD (BT.601) or an HDR source is not
 * converted: HDR footage comes out flat. ffmpeg 5.1 (the production image) is the floor: nothing here needs a newer
 * filter or option.
 */

/* ------------------------------------------------------------------ settings */

export const CODECS = ["h264", "h265"] as const;
export type Codec = (typeof CODECS)[number];
export const QUALITIES = ["draft", "standard", "high"] as const;
export type Quality = (typeof QUALITIES)[number];
export type ExportSettings = { p: ExportP; codec: Codec; quality: Quality };

export const CODEC_LABEL: Record<Codec, string> = { h264: "H.264", h265: "H.265 (HEVC)" };
export const CODEC_NOTE: Record<Codec, string> = { h264: "Plays everywhere.", h265: "A smaller file that takes longer to make. Some older phones and apps can't play it." };
export const QUALITY_LABEL: Record<Quality, string> = { draft: "Draft", standard: "Standard", high: "High" };
export const QUALITY_NOTE: Record<Quality, string> = { draft: "The smallest file, for a quick look.", standard: "Right for social posts.", high: "The sharpest picture, a bigger file and a slower export." };

/** What each choice means to the encoder. A lower crf keeps more detail; a slower preset packs the same detail smaller. */
export const ENCODE: Record<Codec, Record<Quality, { preset: string; crf: number }>> = {
  h264: { draft: { preset: "veryfast", crf: 28 }, standard: { preset: "veryfast", crf: 21 }, high: { preset: "medium", crf: 18 } },
  h265: { draft: { preset: "ultrafast", crf: 31 }, standard: { preset: "superfast", crf: 25 }, high: { preset: "medium", crf: 21 } },
};

export type SettingsResult = { ok: true; settings: ExportSettings } | { ok: false; status: 400 | 403; code: string; message: string };

/** Reads what a person picked. A size the plan does not include is a 403 that names both sizes. */
export function parseSettings(raw: unknown, maxP: number): SettingsResult {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const p = r.p === undefined ? Math.min(1080, maxP) : r.p;
  if (!isExportP(p)) return { ok: false, status: 400, code: "EXPORT_SIZE", message: `Pick an export size: ${EXPORT_P.map(pLabel).join(", ")}.` };
  if (p > maxP) return { ok: false, status: 403, code: "EXPORT_SIZE_PLAN", message: `${pLabel(p)} exports are not part of your plan, which exports up to ${pLabel(maxP)}. Pick ${pLabel(maxP)} or smaller, or change your plan.` };
  const codec = r.codec === undefined ? "h264" : r.codec;
  if (codec !== "h264" && codec !== "h265") return { ok: false, status: 400, code: "EXPORT_CODEC", message: "Pick H.264 or H.265." };
  const quality = r.quality === undefined ? "standard" : r.quality;
  if (quality !== "draft" && quality !== "standard" && quality !== "high") return { ok: false, status: 400, code: "EXPORT_QUALITY", message: "Pick a quality: draft, standard or high." };
  return { ok: true, settings: { p, codec, quality } };
}

/** Megabits a second for a standard H.264 export at 30 frames a second. A guide only: footage varies a lot. */
const MBPS: Record<ExportP, number> = { 720: 3, 1080: 6, 1440: 11, 2160: 22 };
const QUALITY_BITS: Record<Quality, number> = { draft: 0.45, standard: 1, high: 1.7 };
export const AUDIO_KBPS = 192;

/** A rough file size in bytes. A still picture is far smaller, fast motion larger, so the UI says "about". */
export function estimateBytes(settings: ExportSettings, fps: number, durationUs: number): number {
  const mbps = MBPS[settings.p] * QUALITY_BITS[settings.quality] * (settings.codec === "h265" ? 0.65 : 1) * Math.pow(Math.max(1, fps) / 30, 0.6);
  return Math.round(((mbps * 1_000_000 + AUDIO_KBPS * 1000) / 8) * (durationUs / US));
}

/* ------------------------------------------------------------------ minutes */

export { EDITOR_MINUTES_DEFAULT, EDITOR_MINUTES_FALLBACK, editorMinutesFor, exportMinutes } from "./export-minutes";

/* ------------------------------------------------------------------ facts about the files */

/** The demuxers an input may be opened with. Never guessed by ffmpeg from the file's bytes. */
export const INPUT_FORMATS = [INPUT_FORMAT, "mp3", "wav", "ogg", "flac", "matroska"] as const;
export type InputFormat = (typeof INPUT_FORMATS)[number];

/** The demuxer for a library file by its type; null when the Editor can't read that type. */
export function formatForMime(mime: string): InputFormat | null {
  const m = mime.toLowerCase().split(";")[0]!.trim();
  if (m === "video/mp4" || m === "video/quicktime" || m === "audio/mp4" || m === "audio/x-m4a" || m === "audio/m4a" || m === "audio/aac") return INPUT_FORMAT;
  if (m === "audio/mpeg" || m === "audio/mp3") return "mp3";
  if (m === "audio/wav" || m === "audio/x-wav" || m === "audio/wave") return "wav";
  if (m === "audio/ogg") return "ogg";
  if (m === "audio/flac" || m === "audio/x-flac") return "flac";
  if (m === "video/webm" || m === "audio/webm" || m === "video/x-matroska") return "matroska";
  return null;
}

export type MediaFact = {
  kind: "video" | "image" | "audio";
  /** The picture as shown (after the file's own rotation). 0 for sound files. */
  width: number;
  height: number;
  durationUs: number | null;
  hasAudio: boolean;
  /** Pictures only: it has see-through parts. */
  hasAlpha?: boolean;
  format?: InputFormat;
};
export type Facts = Record<string, MediaFact | undefined>;

/** Why a timeline can't be exported as it is, in words a person can act on. */
export class ExportProblem extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

/* ------------------------------------------------------------------ the plan */

export type PlanInput =
  | { kind: "media"; mediaId: string; ssUs: number; tUs: number; video: boolean; audio: boolean; format: InputFormat }
  /** A picture from the library: the caller writes `file` as a PNG no larger than maxW x maxH (the whole picture, upright). */
  | { kind: "image"; mediaId: string; file: string; maxW: number; maxH: number; tUs: number }
  /** A text clip: the caller rasterises text-core `textSvg(text, style, canvasWidth, scale)` to `file`. */
  | { kind: "text"; clipId: string; file: string; text: string; style: TextStyle | undefined; canvasWidth: number; scale: number; tUs: number };

export type ExportPlan = {
  width: number;
  height: number;
  fps: number;
  frames: number;
  /** frames / fps: what the output file's length has to be. */
  durationUs: number;
  inputs: PlanInput[];
  graph: string;
  /** Layers and sounds that made it into the graph (a clip that never shows is left out). */
  layers: number;
  sounds: number;
  /** A source is drawn larger than it was shot. */
  upscaled: boolean;
};

/** Every filter a graph may use. */
export const FILTERS = [
  "color", "format", "scale", "trim", "setsar", "setpts", "fps", "tpad", "crop", "hflip", "vflip", "transpose", "lutyuv", "gblur", "colorchannelmixer", "geq", "overlay", "split", "alphaextract", "alphamerge", "fade", "rotate", "null",
  "anullsrc", "atrim", "aresample", "aformat", "atempo", "highpass", "afftdn", "loudnorm", "volume", "afade", "adelay", "amix", "alimiter",
] as const;

/** More inputs than this and ffmpeg holds too many files open at once on a small machine. */
export const MAX_INPUTS = 300;
/** A layer is never drawn larger than this many export frames' worth of pixels; past it, it is drawn smaller and stretched. */
export const LAYER_AREA_MAX = 4;
/** The most opacity steps one clip's keyframes become. */
export const OPACITY_STEPS_MAX = 96;
/**
 * CSS `hue-rotate(deg)` as its nine numbers (row by row: what red, green and blue are each made of), the same matrix
 * the browser's preview uses, so a turned colour comes out the same in the file.
 */
export function hueMatrix(deg: number): number[] {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
}

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
/** A number as ffmpeg reads it: plain decimals, no exponent, no "-0". */
export function num(n: number, digits = 6): string {
  if (!Number.isFinite(n)) return "0";
  const s = n.toFixed(digits);
  const t = s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
  return t === "-0" || t === "" ? "0" : t;
}
const sec = (us: number) => num(us / US);
/** A number inside an expression: negatives in brackets so "a+-b" never happens. */
const lit = (n: number, digits = 6) => (n < 0 ? `(${num(n, digits)})` : num(n, digits));
const q = (expr: string) => (/[,;:\[\]]/.test(expr) ? `'${expr}'` : expr);
const hex = (c: string | null | undefined, fallback = "000000") => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c.slice(1).toLowerCase() : fallback);

function easeExpr(kind: string | undefined, u: string): string {
  if (kind === "in") return `pow(${u},2)`;
  if (kind === "out") return `(1-pow(1-${u},2))`;
  if (kind === "inout") return `if(lt(${u},0.5),2*pow(${u},2),1-2*pow(1-${u},2))`;
  return u;
}

export type Value = { expr: string; fixed: number | null; max: number };
const fixed = (n: number): Value => ({ expr: lit(n), fixed: n, max: n });

/** Frame-core step 5 for one field, as an expression of `tl` (seconds since the clip's start). */
export function keyedValue(c: Pick<Clip, "transform" | "opacity" | "keys">, field: "x" | "y" | "scale" | "rotation", tl: string): Value {
  const own = ownValues(c)[field];
  const keys = c.keys ?? [];
  if (!keys.length) return fixed(own);
  const v = keys.map((k) => k[field] ?? own);
  if (v.every((x) => x === v[0])) return fixed(v[0]!);
  let e = lit(v[v.length - 1]!);
  for (let i = keys.length - 1; i >= 1; i--) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    const u = `((${tl}-${sec(a.t)})/${sec(Math.max(1, b.t - a.t))})`;
    const seg = v[i] === v[i - 1] ? lit(v[i]!) : `${lit(v[i - 1]!)}+${lit(v[i]! - v[i - 1]!)}*${easeExpr(b.ease, u)}`;
    e = `if(lte(${tl},${sec(b.t)}),${seg},${e})`;
  }
  e = `if(lte(${tl},${sec(keys[0]!.t)}),${lit(v[0]!)},${e})`;
  return { expr: e, fixed: null, max: Math.max(...v) };
}

type Ramp = { dir: "in" | "out"; stUs: number; dUs: number };

/** The demuxer and options for one input, then `-i path`. */
function inputArgs(inp: PlanInput, path: string, fps: number): string[] {
  if (inp.kind !== "media") return ["-f", "image2", "-loop", "1", "-framerate", String(fps), "-t", sec(inp.tUs), "-i", path];
  const out: string[] = [];
  if (inp.ssUs > 0) out.push("-ss", sec(inp.ssUs));
  out.push("-t", sec(inp.tUs));
  if (!inp.video) out.push("-vn");
  if (!inp.audio) out.push("-an");
  out.push("-protocol_whitelist", protocolsFor(path));
  if (isUrl(path)) out.push("-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000");
  out.push("-f", inp.format, "-i", path);
  return out;
}

const SAMPLE_RATE = 48000;
const AFORMAT = `aformat=sample_fmts=fltp:sample_rates=${SAMPLE_RATE}:channel_layouts=stereo`;

/** atempo keeps its quality between half and double speed, so a bigger change is a chain of them. */
export function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let f = speed;
  while (f > 2 + 1e-9) {
    out.push("atempo=2");
    f /= 2;
  }
  while (f < 0.5 - 1e-9) {
    out.push("atempo=0.5");
    f /= 0.5;
  }
  if (Math.abs(f - 1) > 1e-6) out.push(`atempo=${num(f)}`);
  return out;
}

/** The clip a transition goes INTO from `c`: the next one on the track that names `c` as the clip before it. */
function clipAfter(track: Pick<Track, "clips">, c: Clip): Clip | null {
  for (const b of track.clips) if (b.id !== c.id && b.transition && clipBefore(track, b)?.id === c.id) return b;
  return null;
}

const SLIDE: Record<string, [number, number]> = { slideleft: [1, 0], slideright: [-1, 0], slideup: [0, 1], slidedown: [0, -1] };
const smoothExpr = (p: string) => `(pow(${p},2)*(3-2*${p}))`;

/**
 * The whole export as inputs plus one filter graph. `facts` is what the caller read from each file (ffprobe for video
 * and sound, the picture's own header for images); a file with no facts stops the export in words.
 */
export function planExport(doc: ProjectDoc, settings: ExportSettings, facts: Facts): ExportPlan {
  const canvas: Canvas = doc.canvas;
  const { width: Wc, height: Hc, fps } = canvas;
  const { width: W, height: H } = exportSize(canvas, settings.p);
  const Sx = W / Wc;
  const Sy = H / Hc;
  const endUs = doc.tracks.reduce((m, t) => t.clips.reduce((n, c) => Math.max(n, c.start + c.dur), m), 0);
  /** The first frame at or after a time: frame n sits at n / fps. */
  const frameAt = (us: number) => Math.ceil((us * fps) / US - 1e-9);
  const frames = frameAt(endUs);
  if (frames < 1) throw new ExportProblem("There is nothing on the timeline yet. Add a clip, then export.", "EXPORT_EMPTY");
  const total = frames / fps;
  /** Half a frame before frame n: a window edge that no rounding can put on the wrong side of a frame. */
  const tOf = (frame: number) => (frame - 0.5) / fps;

  const inputs: PlanInput[] = [];
  const segs: string[] = [];
  let upscaled = false;
  const factOf = (c: Clip): MediaFact => {
    const f = c.mediaId ? facts[c.mediaId] : undefined;
    if (!f) throw new ExportProblem("A file this project uses is gone or can't be read. Replace or remove that clip, then export again.", "EXPORT_FILE_MISSING");
    return f;
  };
  const addInput = (i: PlanInput) => {
    inputs.push(i);
    if (inputs.length > MAX_INPUTS) throw new ExportProblem(`This timeline has more than ${MAX_INPUTS} clips with files or text, which is more than one export can take. Split it into two projects.`, "EXPORT_TOO_MANY");
    return inputs.length - 1;
  };
  /** One media input per clip, shared by its picture and its sound. */
  const mediaInputs = new Map<string, number>();
  const mediaInput = (c: Clip, f: MediaFact, want: "video" | "audio") => {
    let n = mediaInputs.get(c.id);
    if (n === undefined) {
      if (!f.format) throw new ExportProblem("One of the files is a type the Editor can't export yet. Replace it with an MP4 or MOV video, or an MP3, M4A or WAV sound.", "EXPORT_FILE_TYPE");
      n = addInput({ kind: "media", mediaId: c.mediaId!, ssUs: c.in ?? 0, tUs: Math.ceil(c.dur * (c.speed ?? 1)) + 200_000, video: false, audio: false, format: f.format });
      mediaInputs.set(c.id, n);
    }
    const inp = inputs[n] as Extract<PlanInput, { kind: "media" }>;
    if (want === "video") inp.video = true;
    else inp.audio = true;
    return n;
  };

  segs.push(`color=c=0x${hex(canvas.background)}:s=16x16:r=${fps},format=rgb24,scale=${W}:${H}:flags=neighbor:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1,trim=end_frame=${frames}[bg]`);
  let under = "bg";
  let layers = 0;

  for (const track of doc.tracks) {
    if (track.hidden || track.kind === "audio") continue;
    for (const c of [...track.clips].sort((a, b) => a.start - b.start)) {
      if (c.kind === "audio") continue;
      if (c.kind === "text" && !(c.text ?? "").trim()) continue;
      const S = c.start;
      const D = c.dur;
      /* --- the transition into this clip, and the one out of it (its last frame held under the next clip) */
      const trIn = c.transition ? { kind: c.transition.kind, dUs: Math.min(c.transition.dur, D) } : null;
      const next = clipAfter(track, c);
      const trOut = next?.transition ? { kind: next.transition.kind, dUs: Math.min(next.transition.dur, next.dur), atUs: next.start } : null;
      const firstUs = trIn?.kind === "fadeblack" ? S + Math.round(trIn.dUs / 2) : S;
      const holdEndUs = trOut ? trOut.atUs + (trOut.kind === "fadeblack" ? Math.round(trOut.dUs / 2) : trOut.dUs) : S + D;
      const n0 = frameAt(firstUs);
      const n1 = Math.min(frames, frameAt(S + D));
      const n2 = Math.min(frames, Math.max(n1, frameAt(holdEndUs)));
      if (n1 <= n0) continue;

      const TL = n2 > n1 ? `min(t-${sec(S)},${sec(D)})` : S === 0 ? "t" : `(t-${sec(S)})`;
      const kx = keyedValue(c, "x", TL);
      const ky = keyedValue(c, "y", TL);
      const ks = keyedValue(c, "scale", TL);
      const kr = keyedValue(c, "rotation", TL);
      /* extra terms: text coming on and going off, the transitions */
      const dx: string[] = [];
      const dy: string[] = [];
      const ds: string[] = [];
      const ramps: Ramp[] = [];
      const dims: Ramp[] = [];
      if (c.fadeIn) ramps.push({ dir: "in", stUs: S, dUs: c.fadeIn });
      if (c.fadeOut) ramps.push({ dir: "out", stUs: S + D - c.fadeOut, dUs: c.fadeOut });

      let base: { w: number; h: number };
      let fact: MediaFact | null = null;
      let kind: "video" | "image" | "color" | "text";
      if (c.kind === "text") {
        kind = "text";
        const L = layoutText(c.text ?? "", c.style, Wc);
        base = { w: L.width, h: L.height };
        const st = fullStyle(c.style);
        const A = Math.min(ANIM_US, D / 2);
        const motion = (anim: string, p: string, ramp: Ramp) => {
          if (anim === "none" || !(A > 0)) return;
          ramps.push(ramp);
          const back = `pow(1-${p},3)`;
          if (anim === "rise") dy.push(`${lit(0.6 * st.size)}*${back}`);
          else if (anim === "pop") ds.push(`(1-0.4*${back})`);
          else if (anim === "slide") dx.push(`${lit(-0.25 * Wc)}*${back}`);
        };
        motion(st.animIn, `clip(${TL}/${sec(A)},0,1)`, { dir: "in", stUs: S, dUs: A });
        motion(st.animOut, `clip((${sec(D)}-${TL})/${sec(A)},0,1)`, { dir: "out", stUs: S + D - A, dUs: A });
      } else if (c.kind === "color") {
        kind = "color";
        base = { w: Wc, h: Hc };
      } else {
        fact = factOf(c);
        if (fact.kind === "audio") continue;
        kind = fact.kind;
        base = fitSize(fact, c.crop, c.fit, Wc, Hc);
      }

      if (trIn && trIn.dUs > 0) {
        const p = `clip((t-${sec(S)})/${sec(trIn.dUs)},0,1)`;
        const slide = SLIDE[trIn.kind];
        if (trIn.kind === "dissolve" || trIn.kind === "zoom") ramps.push({ dir: "in", stUs: S, dUs: trIn.dUs });
        if (trIn.kind === "zoom") ds.push(`(0.6+0.4*${smoothExpr(p)})`);
        if (trIn.kind === "fadeblack") dims.push({ dir: "in", stUs: firstUs, dUs: S + trIn.dUs - firstUs });
        if (slide?.[0]) dx.push(`${lit(slide[0] * Wc)}*(1-${smoothExpr(p)})`);
        if (slide?.[1]) dy.push(`${lit(slide[1] * Hc)}*(1-${smoothExpr(p)})`);
      }
      if (trOut && n2 > n1) {
        const p = `clip((t-${sec(trOut.atUs)})/${sec(trOut.dUs)},0,1)`;
        const slide = SLIDE[trOut.kind];
        if (trOut.kind === "fadeblack") dims.push({ dir: "out", stUs: trOut.atUs, dUs: holdEndUs - trOut.atUs });
        if (slide?.[0]) dx.push(`${lit(-slide[0] * Wc)}*${smoothExpr(p)}`);
        if (slide?.[1]) dy.push(`${lit(-slide[1] * Hc)}*${smoothExpr(p)}`);
      }

      /* --- opacity: a fixed level, or steps when keyframes change it */
      const own = ownValues(c);
      const opKeys = (c.keys ?? []).map((k) => k.opacity ?? own.opacity);
      const opMoves = opKeys.length > 0 && !opKeys.every((v) => v === opKeys[0]);
      const opFixed = opMoves ? 1 : opKeys.length ? opKeys[0]! : own.opacity;
      if (!opMoves && !(opFixed > 0)) continue;
      let steps: { from: number; to: number; v: number }[] = [];
      if (opMoves) {
        for (const Q of [255, 128, 64, 32, 16]) {
          steps = [];
          for (let n = n0; n < n2; n++) {
            const tl = Math.min(D, Math.max(0, Math.round((n * US) / fps) - S));
            const v = Math.round(Math.min(1, Math.max(0, keyedAt(c, tl).opacity)) * Q) / Q;
            const last = steps[steps.length - 1];
            if (last && last.v === v) last.to = n + 1;
            else steps.push({ from: n, to: n + 1, v });
          }
          if (steps.length <= OPACITY_STEPS_MAX) break;
        }
        steps = steps.filter((s) => s.v < 1);
      }

      /* --- size: drawn once at its largest, then resized per frame when it changes while it plays */
      const moves = { x: kx.fixed === null || dx.length > 0, y: ky.fixed === null || dy.length > 0, s: ks.fixed === null || ds.length > 0, r: kr.fixed === null };
      const quarter = !moves.r && Number.isInteger(kr.fixed! / 90);
      const turns = quarter ? ((Math.round(kr.fixed! / 90) % 4) + 4) % 4 : 0;
      const turning = moves.r || !quarter;
      const f = kind === "text" ? null : filterOf(c.adjust);
      let crop = c.crop && (c.crop.l || c.crop.t || c.crop.r || c.crop.b) ? { ...c.crop } : null;
      const sMax = ks.max;
      let wF = base.w * sMax * Sx;
      let hF = base.h * sMax * Sy;
      let cx = (Wc / 2 + (kx.fixed ?? 0)) * Sx;
      let cy = (Hc / 2 + (ky.fixed ?? 0)) * Sy;
      const still = !moves.x && !moves.y && !moves.s && !turning && turns === 0;
      if (still && (kind === "video" || kind === "image") && !(f && (f.blur > 0 || f.vignette > 0))) {
        /* Only the part inside the frame is worth scaling: the rest is cut off at the source. */
        const left = cx - wF / 2;
        const top = cy - hF / 2;
        const vl = Math.max(0, -left) / wF;
        const vt = Math.max(0, -top) / hF;
        const vr = Math.max(0, left + wF - W) / wF;
        const vb = Math.max(0, top + hF - H) / hF;
        if (vl + vr >= 1 || vt + vb >= 1) continue;
        if (vl + vr + vt + vb > 0.001) {
          const k = crop ?? { l: 0, t: 0, r: 0, b: 0 };
          const sw = 1 - k.l - k.r;
          const sh = 1 - k.t - k.b;
          const [a, b] = c.transform?.flipH ? [vr, vl] : [vl, vr];
          const [u, d] = c.transform?.flipV ? [vb, vt] : [vt, vb];
          crop = { l: k.l + sw * a, r: k.r + sw * b, t: k.t + sh * u, b: k.b + sh * d };
          cx = left + wF * vl + (wF * (1 - vl - vr)) / 2;
          cy = top + hF * vt + (hF * (1 - vt - vb)) / 2;
          wF *= 1 - vl - vr;
          hF *= 1 - vt - vb;
        }
      }
      /* The size it is drawn at before any per-frame change: its largest, unless that is far more than the frame. */
      const over = Math.sqrt((wF * hF) / (LAYER_AREA_MAX * W * H));
      const shrink = over > 1 ? 1 / over : 1;
      const PW = even(wF * shrink);
      const PH = even(hF * shrink);
      /** What the drawn size is multiplied by on each frame, when it changes while the clip plays. */
      const grow = moves.s ? `(${[ks.expr, ...ds].join(")*(")})*${num(1 / (sMax * shrink), 8)}` : null;

      /* --- the input and the chain */
      let label = "";
      const chain: string[] = [];
      const cut = (out: string) => {
        segs.push(`${label}${chain.length ? chain.join(",") : "null"}[${out}]`);
        label = `[${out}]`;
        chain.length = 0;
      };
      const id = `l${layers}`;
      const shift = `+${sec(S)}/TB`;
      const tUs = Math.round(((n2 + 2) * US) / fps) - S;
      let alpha = false;
      if (kind === "video") {
        label = `[${mediaInput(c, fact!, "video")}:v]`;
        chain.push(`setpts=PTS${(c.speed ?? 1) !== 1 ? `/${num(c.speed ?? 1)}` : ""}${shift}`);
      } else if (kind === "image") {
        const k = crop ?? { l: 0, t: 0, r: 0, b: 0 };
        label = `[${addInput({ kind: "image", mediaId: c.mediaId!, file: `image-${inputs.length}.png`, maxW: Math.ceil(PW / (1 - k.l - k.r)), maxH: Math.ceil(PH / (1 - k.t - k.b)), tUs })}:v]`;
        chain.push(`setpts=PTS${shift}`);
        alpha = !!fact!.hasAlpha;
      } else if (kind === "text") {
        label = `[${addInput({ kind: "text", clipId: c.id, file: `text-${inputs.length}.png`, text: c.text ?? "", style: c.style, canvasWidth: Wc, scale: PW / base.w, tUs })}:v]`;
        chain.push(`setpts=PTS${shift}`);
        alpha = true;
      } else chain.push(`color=c=0x${hex(c.color)}:s=16x16:r=${fps}:d=${sec(tUs)}`, "format=rgb24", `setpts=PTS${shift}`);
      chain.push(`fps=${fps}`, `trim=start=${num(tOf(n0))}:end=${num(tOf(kind === "video" ? n1 : n2))}`);
      if (kind === "video" && n2 > n1) chain.push(`tpad=stop=${n2 - n1}:stop_mode=clone`);
      if (crop) chain.push(`crop=iw*${num(1 - crop.l - crop.r)}:ih*${num(1 - crop.t - crop.b)}:iw*${num(crop.l)}:ih*${num(crop.t)}`);
      if (kind === "video") chain.push(`scale=${PW}:${PH}:flags=bicubic`, "setsar=1", "format=yuv420p");
      else chain.push(`scale=${PW}:${PH}:flags=${kind === "color" ? "neighbor" : "bicubic"}:out_color_matrix=bt709:out_range=tv`, "setsar=1", `format=${alpha ? "yuva420p" : "yuv420p"}`);
      if (fact && fact.width > 0 && PW / shrink > fact.width * (crop ? 1 - crop.l - crop.r : 1) * 1.05) upscaled = true;
      if (c.transform?.flipH) chain.push("hflip");
      if (c.transform?.flipV) chain.push("vflip");

      if (f) {
        const colour: string[] = [];
        const kc = f.brightness * f.contrast * f.saturate;
        const lut: string[] = [];
        if (f.brightness !== 1 || f.contrast !== 1) lut.push(`y=${q(`clip(((val-16)/219*${num(f.brightness)}-0.5)*${num(f.contrast)}+0.5,0,1)*219+16`)}`);
        if (kc !== 1) lut.push(`u=${q(`clip((val-128)*${num(kc)}+128,16,240)`)}`, `v=${q(`clip((val-128)*${num(kc)}+128,16,240)`)}`);
        if (lut.length) colour.push(`lutyuv=${lut.join(":")}`);
        if (f.blur > 0) colour.push(`gblur=sigma=${num(Math.min(1000, f.blur * Sx * shrink), 3)}`);
        if (f.hue !== 0 || f.warmth !== 0) {
          /* Hue and warmth are both a mix of red, green and blue, so they are one matrix (a blur before or after it is the same picture). */
          const m = hueMatrix(f.hue);
          const w = warmthRgb(f.warmth);
          const names = ["rr", "rg", "rb", "gr", "gg", "gb", "br", "bg", "bb"];
          const mix = names.map((n, i) => `${n}=${num(m[i]! * w[Math.floor(i / 3)]!)}`).join(":");
          colour.push("scale=in_color_matrix=bt709:in_range=tv", "format=gbrp", `colorchannelmixer=${mix}`, "scale=out_color_matrix=bt709:out_range=tv", "format=yuv420p");
        }
        if (alpha) {
          /* The colour filters know nothing of see-through pixels: the alpha is set aside and put back after them. */
          chain.push("split");
          segs.push(`${label}${chain.join(",")}[${id}c][${id}k]`);
          segs.push(`[${id}k]alphaextract[${id}m]`);
          label = `[${id}c]`;
          chain.length = 0;
          chain.push("format=yuv420p");
        }
        chain.push(...colour);
        if (f.vignette > 0) {
          cut(`${id}v`);
          const a = `255*${num(VIGNETTE_MAX * Math.min(1, f.vignette))}*clip((hypot((X-W/2)/(W/2),(Y-H/2)/(H/2))/sqrt(2)-${num(VIGNETTE_INNER)})/${num(1 - VIGNETTE_INNER)},0,1)`;
          segs.push(`color=c=black:s=${PW}x${PH}:r=${fps}:d=1,format=yuva420p,trim=end_frame=1,geq=lum=16:cb=128:cr=128:a=${q(a)}[${id}g]`);
          segs.push(`${label}[${id}g]overlay=format=auto:eof_action=repeat[${id}w]`);
          label = `[${id}w]`;
        }
        if (alpha) {
          cut(`${id}d`);
          segs.push(`${label}[${id}m]alphamerge[${id}e]`);
          label = `[${id}e]`;
        }
      }

      const needAlpha = alpha || turning || opFixed < 1 || steps.length > 0 || ramps.length > 0;
      if (needAlpha && !alpha) chain.push("format=yuva420p");
      for (const d of dims) chain.push(`fade=t=${d.dir}:st=${sec(d.stUs)}:d=${sec(Math.max(1, d.dUs))}`);
      let BW = PW;
      let BH = PH;
      if (turns === 1) chain.push("transpose=clock");
      else if (turns === 2) chain.push("hflip", "vflip");
      else if (turns === 3) chain.push("transpose=cclock");
      if (turns === 1 || turns === 3) [BW, BH] = [PH, PW];
      if (turning) {
        if (moves.r) BW = BH = even(Math.ceil(Math.hypot(PW, PH)));
        else {
          const r = (kr.fixed! * Math.PI) / 180;
          BW = even(Math.ceil(Math.abs(PW * Math.cos(r)) + Math.abs(PH * Math.sin(r))));
          BH = even(Math.ceil(Math.abs(PW * Math.sin(r)) + Math.abs(PH * Math.cos(r))));
        }
        chain.push(`rotate=a=${q(moves.r ? `(${kr.expr})*PI/180` : num((kr.fixed! * Math.PI) / 180, 8))}:ow=${BW}:oh=${BH}:c=black@0`);
      }
      if (opFixed < 1) chain.push(`lutyuv=a=${q(`val*${num(opFixed, 4)}`)}`);
      for (const s of steps) chain.push(`lutyuv=a=${q(`val*${num(s.v, 4)}`)}:enable=${q(`between(t,${num(tOf(s.from))},${num(tOf(s.to))})`)}`);
      for (const r of ramps) chain.push(`fade=t=${r.dir}:st=${sec(r.stUs)}:d=${sec(Math.max(1, r.dUs))}:alpha=1`);
      /* The size on screen: what was drawn, times the per-frame change, or put back to full size when it was drawn small. */
      let halfW = num(BW / 2);
      let halfH = num(BH / 2);
      if (grow) {
        chain.push(`scale=w=${q(`max(2,2*round(${BW}*${grow}/2))`)}:h=${q(`max(2,2*round(${BH}*${grow}/2))`)}:eval=frame:flags=bilinear`);
        halfW = `${num(BW / 2)}*${grow}`;
        halfH = `${num(BH / 2)}*${grow}`;
      } else if (shrink < 1) {
        chain.push(`scale=${even(BW / shrink)}:${even(BH / shrink)}:flags=bilinear`);
        halfW = num(even(BW / shrink) / 2);
        halfH = num(even(BH / shrink) / 2);
      }
      cut(id);

      /* --- where it goes */
      const anim = moves.x || moves.y || moves.s;
      const xs = moves.x ? `${num(Sx)}*(${[lit(Wc / 2), kx.expr, ...dx].join("+")})` : num(cx);
      const ys = moves.y ? `${num(Sy)}*(${[lit(Hc / 2), ky.expr, ...dy].join("+")})` : num(cy);
      const ox = anim ? `${xs}-${halfW}` : num(Math.round(cx - Number(halfW)), 0);
      const oy = anim ? `${ys}-${halfH}` : num(Math.round(cy - Number(halfH)), 0);
      const out = `v${layers}`;
      segs.push(`[${under}][${id}]overlay=x=${q(ox)}:y=${q(oy)}:eval=${anim ? "frame" : "init"}:eof_action=pass:enable=${q(`between(t,${num(tOf(n0))},${num(tOf(n2))})`)}[${out}]`);
      under = out;
      layers++;
    }
  }
  segs.push(`[${under}]format=yuv420p,setsar=1[vout]`);

  /* ------------------------------------------------------------------ sound */
  segs.push(`anullsrc=r=${SAMPLE_RATE}:cl=stereo,atrim=duration=${num(total)}[bed]`);
  const mix: string[] = ["bed"];
  for (const track of doc.tracks) {
    if (track.muted) continue;
    for (const c of [...track.clips].sort((a, b) => a.start - b.start)) {
      if ((c.kind !== "video" && c.kind !== "audio") || !c.mediaId) continue;
      const fact = factOf(c);
      if (!fact.hasAudio || fact.kind === "image") continue;
      const gain = (c.volume ?? 1) * (track.volume ?? 1);
      if (!(gain > 0)) continue;
      const n = mediaInput(c, fact, "audio");
      const a: string[] = [`aresample=${SAMPLE_RATE}:async=1:first_pts=0`, AFORMAT, ...atempoChain(c.speed ?? 1)];
      if (c.enhance) a.push("highpass=f=80", "afftdn=nf=-25", "loudnorm=I=-16:TP=-1.5:LRA=11", `aresample=${SAMPLE_RATE}`, AFORMAT);
      if (gain !== 1) a.push(`volume=${num(Math.min(4, gain), 4)}`);
      if (c.fadeIn) a.push(`afade=t=in:st=0:d=${sec(c.fadeIn)}`);
      if (c.fadeOut) a.push(`afade=t=out:st=${sec(Math.max(0, c.dur - c.fadeOut))}:d=${sec(c.fadeOut)}`);
      a.push(`atrim=duration=${sec(c.dur)}`);
      const delay = Math.round((c.start * SAMPLE_RATE) / US);
      if (delay > 0) a.push(`adelay=${delay}S:all=1`);
      const out = `a${mix.length - 1}`;
      segs.push(`[${n}:a]${a.join(",")}[${out}]`);
      mix.push(out);
    }
  }
  const sounds = mix.length - 1;
  const tail = `alimiter=limit=0.95:level=0,${AFORMAT},atrim=duration=${num(total)}[aout]`;
  if (sounds > 0) segs.push(`${mix.map((m) => `[${m}]`).join("")}amix=inputs=${mix.length}:duration=first:dropout_transition=0:normalize=0,${tail}`);
  else segs.push(`[bed]${tail}`);

  return { width: W, height: H, fps, frames, durationUs: Math.round(total * US), inputs, graph: segs.join(";\n"), layers, sounds, upscaled };
}

export type ArgOptions = {
  /** One path or signed address per plan input, in order. */
  inputs: string[];
  out: string;
  /** The graph written to a file (a long graph does not fit a command line); else it is passed inline. */
  graphFile?: string;
  threads?: number;
};

/** The one ffmpeg command for a plan. */
export function exportArgs(plan: ExportPlan, settings: ExportSettings, o: ArgOptions): string[] {
  if (o.inputs.length !== plan.inputs.length) throw new Error("exportArgs: one path per input");
  const enc = ENCODE[settings.codec][settings.quality];
  const args = ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-nostats", "-progress", "pipe:1"];
  plan.inputs.forEach((inp, i) => args.push(...inputArgs(inp, o.inputs[i]!, plan.fps)));
  if (o.graphFile) args.push("-filter_complex_script", o.graphFile);
  else args.push("-filter_complex", plan.graph);
  args.push("-map", "[vout]", "-map", "[aout]");
  if (settings.codec === "h265") args.push("-c:v", "libx265", "-preset", enc.preset, "-crf", String(enc.crf), "-tag:v", "hvc1", "-x265-params", "log-level=error");
  else args.push("-c:v", "libx264", "-preset", enc.preset, "-crf", String(enc.crf), "-profile:v", "high");
  if (o.threads && o.threads > 0) args.push("-threads", String(Math.floor(o.threads)));
  args.push("-pix_fmt", "yuv420p", "-r", String(plan.fps), "-g", String(plan.fps * 2), "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv");
  args.push("-c:a", "aac", "-b:a", `${AUDIO_KBPS}k`, "-ar", String(SAMPLE_RATE), "-ac", "2");
  args.push("-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn", "-movflags", "+faststart", "-t", num(plan.frames / plan.fps), "-f", "mp4", o.out);
  return args;
}

/** The filter names a graph uses, for the allowlist check. */
export function graphFilters(graph: string): string[] {
  const names = new Set<string>();
  for (const seg of graph.split(/;\s*/)) {
    const body = seg.replace(/'[^']*'/g, "''").replace(/\[[^\]]*\]/g, "");
    for (const f of body.split(",")) {
      const name = f.trim().split("=")[0]!.trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

/* ------------------------------------------------------------------ what came out */

export type OutputProbe = { streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; duration?: string; nb_frames?: string }[]; format?: { duration?: string; size?: string } };

const rate = (s: string | undefined) => {
  const [a, b] = (s ?? "").split("/").map(Number);
  return a && b ? a / b : a || 0;
};

export const outputProbeArgs = (file: string) => ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration,nb_frames:format=duration,size", "-of", "json", file];

/** Null when the file is what was asked for; else what is wrong with it (for the log, not for people). */
export function judgeExport(j: OutputProbe, want: { width: number; height: number; fps: number; frames: number; codec: Codec; audio: boolean }): string | null {
  const v = j.streams?.find((s) => s.codec_type === "video");
  if (!v) return "no video stream";
  if (v.width !== want.width || v.height !== want.height) return `size ${v.width}x${v.height}, wanted ${want.width}x${want.height}`;
  const codec = want.codec === "h265" ? "hevc" : "h264";
  if (v.codec_name !== codec) return `codec ${v.codec_name}, wanted ${codec}`;
  const fps = rate(v.avg_frame_rate) || rate(v.r_frame_rate);
  if (Math.abs(fps - want.fps) > 0.01) return `frame rate ${num(fps, 3)}, wanted ${want.fps}`;
  const dur = Number(v.duration ?? j.format?.duration ?? 0);
  const wanted = want.frames / want.fps;
  if (!(dur > 0) || Math.abs(dur - wanted) > 1 / want.fps + 0.001) return `length ${num(dur, 3)}s, wanted ${num(wanted, 3)}s`;
  if (want.audio && !j.streams?.some((s) => s.codec_type === "audio")) return "no audio stream";
  return null;
}

/** The longest ffmpeg may run on one export before it is stopped. */
export const EXPORT_TIMEOUT_MS = 35 * 60_000;

/** "my-holiday-1080p.mp4": a safe file name from the project's name. */
export function exportFilename(name: string, p: number): string {
  const base = name.normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "export";
  return `${base}-${pLabel(p).toLowerCase()}.mp4`;
}

/** True when a source is smaller than the space it fills at this size (the export window's upscale note). Sizes only, so the browser can run it. */
export function sourcesSmaller(doc: ProjectDoc, sizes: Record<string, { width: number | null; height: number | null } | undefined>, p: number): boolean {
  const { width: W } = exportSize(doc.canvas, p);
  const Sx = W / doc.canvas.width;
  for (const t of doc.tracks) {
    if (t.kind === "audio") continue;
    for (const c of t.clips) {
      if ((c.kind !== "video" && c.kind !== "image") || !c.mediaId) continue;
      const s = sizes[c.mediaId];
      if (!s?.width || !s.height) continue;
      const scale = Math.max(ownValues(c).scale, ...(c.keys ?? []).map((k) => k.scale ?? 0));
      const drawn = fitSize(s, c.crop, c.fit, doc.canvas.width, doc.canvas.height).w * scale * Sx;
      if (drawn > s.width * (c.crop ? 1 - c.crop.l - c.crop.r : 1) * 1.05) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ what people see of an export */

export const RENDER_STATUSES = ["queued", "running", "done", "failed", "canceled"] as const;
export type RenderStatus = (typeof RENDER_STATUSES)[number];
export const RENDER_STAGES = ["queued", "preparing", "rendering", "checking", "saving", "done"] as const;
export type RenderStage = (typeof RENDER_STAGES)[number];
export const STAGE_LABEL: Record<RenderStage, string> = { queued: "Waiting to start", preparing: "Getting the files ready", rendering: "Making the video", checking: "Checking the video", saving: "Saving to your Media Library", done: "Done" };

/** How far along an export is, 0 to 1, from its stage and ffmpeg's own progress within "rendering". */
export function overallProgress(stage: string, rendering: number): number {
  if (stage === "queued") return 0;
  if (stage === "preparing") return 0.03;
  if (stage === "rendering") return 0.05 + 0.87 * Math.min(1, Math.max(0, rendering));
  if (stage === "checking") return 0.93;
  if (stage === "saving") return 0.96;
  return 1;
}

export type ExportView = {
  id: string;
  projectId: string;
  name: string;
  status: RenderStatus;
  stage: RenderStage;
  /** 0 to 1. */
  progress: number;
  settings: ExportSettings;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  error: string | null;
  /** The finished file in the Media Library; null until done, or when the file was deleted since. */
  mediaId: string | null;
  /** Downloads the finished file as an attachment; null until done. */
  downloadUrl: string | null;
  sizeBytes: number | null;
  minutes: number;
  canCancel: boolean;
  canRetry: boolean;
  createdAt: string;
  finishedAt: string | null;
};

export type ExportAllowance = { limit: number; used: number; left: number; resetsOn: string };

/** A stalled export is put back in line this long after its last sign of life, at most this many times. */
export const EXPORT_STALL_MS = 3 * 60_000;
export const EXPORT_ATTEMPTS_MAX = 3;
/** One person's exports waiting or running at once. */
export const EXPORTS_OPEN_MAX = 3;
