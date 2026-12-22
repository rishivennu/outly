/**
 * R1567: the pure half of the Editor's smart tools, brand kit and templates. No server, no browser: the routes, the
 * panels, the agent tools and the tests all read the same functions.
 *
 *  - Captions: which parts of a file to listen to for a set of clips (one file per run, pieces of it merged so a
 *    cut-up clip costs no more than the whole one), the model's words stitched into lines, each line mapped onto
 *    the clip pieces that show it, and the text clips those lines become on a "Captions" track. Every caption clip
 *    carries `captionOf` (the clip it was heard in), so a second run replaces only its own clips.
 *  - Quiet parts and auto reframe: the answers of lib/editor/media-assist.ts turned into timeline edits, each one
 *    Result (one Undo step).
 *  - Brand kit and templates: their stored shapes and what they do to a timeline.
 */
import { z } from "zod";
import type { Cue } from "../captions/cues";
import { DEFAULT_SUBTITLE_RULES, type SubtitleRules, type Word } from "../captions/subtitle-engine";
import { buildCues, planChunks, stitchWords } from "../captions/timing";
import {
  Adjust, type Canvas, type Clip, Crop, DEFAULT_TEXT, FITS, FONTS, type FontName, MAX_CLIPS, MAX_DURATION_US, MAX_TRACKS, MIN_CLIP_US, NAME_MAX, type ProjectDoc, type SourceFile, TEXT_MAX, type TextStyle, type Track,
  Transform, US, clipCount, docDurationUs, isFont, newDoc, parseDoc,
} from "./doc-core";
import type { Range, ReframePiece } from "./media-assist-core";
import { LOCKED, type Result, addColorClip, addFileClip, addTrack, allClips, deleteClips, findClip, findTrack, frameOf, frameUs, minEnd, splitClip, trimEnd, updateClip } from "./timeline-core";

const fail = (error: string): Result => ({ ok: false, error });
const GONE = "That clip is no longer on the timeline.";
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "A colour is #rrggbb.");
const byStart = (a: { start: number }, b: { start: number }) => a.start - b.start;
function omit<T extends object, K extends keyof T>(o: T, key: K): T {
  if (!(key in o)) return o;
  const c = { ...o };
  delete c[key];
  return c;
}

/* ------------------------------------------------------------------ captions: what to listen to */

export const CAPTION_TRACK = "Captions";
/** The most clips one run captions (a timeline cut into pieces is still one run). */
export const CAPTION_CLIPS_MAX = 200;
/** Pieces of the file closer than this are heard as one stretch: a few seconds of unused sound cost less than another part. */
export const CAPTION_GAP_US = 30 * US;
/** The most of one file a run listens to. */
export const CAPTION_SOURCE_MAX_US = 60 * 60 * US;

/** A clip as the caption maths needs it. */
export type Piece = { id: string; start: number; dur: number; in?: number; speed?: number };

/** Source windows, merged where they overlap or sit closer than `gap`, in time order. */
export function captionSpans(windows: readonly Range[], gap = CAPTION_GAP_US): Range[] {
  const out: Range[] = [];
  for (const w of [...windows].filter((x) => x.end > x.start).sort(byStart)) {
    const last = out.at(-1);
    if (last && w.start - last.end < gap) last.end = Math.max(last.end, w.end);
    else out.push({ start: w.start, end: w.end });
  }
  return out;
}

/** One part of the sound sent to the transcriber. Seconds of the source file: `offset`/`duration` is what it hears, `from`/`to` the stretch its words are trusted for. */
export type CaptionChunk = { index: number; offset: number; duration: number; from: number; to: number };

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The parts for a set of spans: about a minute each with a short overlap, as Caption Studio cuts them. */
export function captionChunks(spans: readonly Range[]): CaptionChunk[] {
  const out: CaptionChunk[] = [];
  for (const s of spans) {
    const base = s.start / US;
    const plan = planChunks((s.end - s.start) / US);
    plan.forEach((p, i) => {
      out.push({ index: out.length, offset: r3(base + p.offset), duration: p.duration, from: r3(base + p.from), to: i === plan.length - 1 ? r3(s.end / US + 1) : r3(base + p.to) });
    });
  }
  return out;
}

/** ffmpeg: [offset, offset + duration) seconds of a file's first sound stream as 16 kHz mono 16-bit WAV with a bare 44-byte header. */
export function captionAudioArgs(input: string, format: string, offsetSec: number, durationSec: number, out: string): string[] {
  const http = /^https?:\/\//i.test(input);
  return [
    "-hide_banner", "-nostdin", "-v", "error", "-nostats",
    ...(http ? ["-rw_timeout", "15000000"] : []),
    "-ss", Math.max(0, offsetSec).toFixed(3), "-t", Math.max(0.1, durationSec).toFixed(3),
    "-protocol_whitelist", http ? "http,https,tcp,tls,crypto" : "file",
    "-f", format, "-i", input,
    "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
    "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
    "-f", "wav", "-y", out,
  ];
}

/** Under this peak (of 32767) a part is silence: nothing is sent to the transcriber and nothing is charged. Caption Studio's 0.002. */
export const SILENT_PEAK_16 = 66;

/** True when a 16-bit WAV never rises above the silence peak. */
export function wavIsSilent(wav: ArrayBuffer): boolean {
  if (wav.byteLength <= 44) return true;
  const n = Math.floor((wav.byteLength - 44) / 2);
  const view = new DataView(wav, 44, n * 2);
  for (let i = 0; i < n; i++) if (Math.abs(view.getInt16(i * 2, true)) > SILENT_PEAK_16) return false;
  return true;
}

export type CaptionPlan = { mediaId: string; pieces: Piece[]; spans: Range[]; chunks: CaptionChunk[]; sourceUs: number };
export type PlanResult = ({ ok: true } & CaptionPlan) | { ok: false; error: string; code: string };

/**
 * What a run listens to: the asked clips must be video or sound clips of ONE file. `windowOf` gives a clip's piece
 * of that file in source microseconds (the server clamps it to the file's real length).
 */
export function captionPlan(doc: ProjectDoc, clipIds: readonly string[], windowOf: (c: Clip) => Range): PlanResult {
  const ids = [...new Set(clipIds)];
  if (!ids.length) return { ok: false, error: "Pick a video or sound clip to caption.", code: "BAD_CLIP" };
  if (ids.length > CAPTION_CLIPS_MAX) return { ok: false, error: `Caption at most ${CAPTION_CLIPS_MAX} clips at a time.`, code: "TOO_MANY" };
  const clips: Clip[] = [];
  for (const id of ids) {
    const f = findClip(doc, id);
    if (!f) return { ok: false, error: "That clip isn't in the saved project. Save, then try again.", code: "NO_CLIP" };
    if ((f.clip.kind !== "video" && f.clip.kind !== "audio") || !f.clip.mediaId) return { ok: false, error: "Captions come from video and sound clips.", code: "BAD_CLIP" };
    clips.push(f.clip);
  }
  const mediaId = clips[0]!.mediaId!;
  if (clips.some((c) => c.mediaId !== mediaId)) return { ok: false, error: "Caption the clips of one file at a time.", code: "MIXED_FILES" };
  const spans = captionSpans(clips.map(windowOf));
  const sourceUs = spans.reduce((n, s) => n + (s.end - s.start), 0);
  if (sourceUs <= 0) return { ok: false, error: "That clip has nothing to listen to.", code: "BAD_CLIP" };
  if (sourceUs > CAPTION_SOURCE_MAX_US) return { ok: false, error: "That is more than an hour of sound. Caption fewer clips at a time.", code: "TOO_LONG" };
  const pieces = clips.map((c): Piece => ({ id: c.id, start: c.start, dur: c.dur, ...(c.in ? { in: c.in } : {}), ...(c.speed && c.speed !== 1 ? { speed: c.speed } : {}) }));
  return { ok: true, mediaId, pieces, spans, chunks: captionChunks(spans), sourceUs };
}

/** The clips a "make captions" press means: the selected video and sound clips, else every video clip (sound clips when there is no video), grouped by file. */
export function captionTargets(doc: ProjectDoc, selection: readonly string[]): { mediaId: string; clipIds: string[] }[] {
  const can = (c: Clip) => (c.kind === "video" || c.kind === "audio") && !!c.mediaId;
  const all = allClips(doc).filter(can);
  const picked = all.filter((c) => selection.includes(c.id));
  const videos = all.filter((c) => c.kind === "video");
  const use = picked.length ? picked : videos.length ? videos : all;
  const groups = new Map<string, string[]>();
  for (const c of [...use].sort(byStart)) groups.set(c.mediaId!, [...(groups.get(c.mediaId!) ?? []), c.id]);
  return [...groups].map(([mediaId, clipIds]) => ({ mediaId, clipIds: clipIds.slice(0, CAPTION_CLIPS_MAX) }));
}

/* ------------------------------------------------------------------ captions: words to lines to clips */

export type LineRules = Partial<Pick<SubtitleRules, "maxChars" | "maxWords" | "minCue" | "maxCue" | "pause">>;
export type ChunkWords = { from: number; to: number; words: Word[] };

/** Every part's words (source seconds) as one list of lines, the copy heard twice at a seam dropped. */
export function linesFromParts(parts: readonly ChunkWords[], rules: LineRules = {}): Cue[] {
  return buildCues(stitchWords([...parts]), { ...DEFAULT_SUBTITLE_RULES, ...rules });
}

/** A caption on the timeline, microseconds. */
export type CaptionCue = { start: number; end: number; text: string };

/** A line shows on a piece when at least this much of it (or half of it, if that is less) falls inside the piece. */
const CUE_MIN_US = 400_000;

/** The lines (source seconds) that fall inside one clip, in timeline time. A line cut by the clip's edge is kept when enough of it is left. */
export function cuesForPiece(p: Piece, cues: readonly Cue[]): CaptionCue[] {
  const inPt = p.in ?? 0;
  const speed = p.speed ?? 1;
  const srcEnd = inPt + p.dur * speed;
  const out: CaptionCue[] = [];
  for (const c of cues) {
    const text = c.text.trim();
    const cs = Math.round(c.start * US);
    const ce = Math.round(c.end * US);
    const a = Math.max(cs, inPt);
    const b = Math.min(ce, srcEnd);
    if (!text || b - a < Math.min(CUE_MIN_US, (ce - cs) / 2) || b <= a) continue;
    out.push({ start: p.start + Math.round((a - inPt) / speed), end: p.start + Math.round((b - inPt) / speed), text });
  }
  return out;
}

export type CaptionSet = { clipId: string; cues: CaptionCue[] };
export const captionSets = (pieces: readonly Piece[], cues: readonly Cue[]): CaptionSet[] => pieces.map((p) => ({ clipId: p.id, cues: cuesForPiece(p, cues) }));

/* ------------------------------------------------------------------ captions: looks */

export const CAPTION_PRESETS = ["clean", "bold", "box", "pop", "brand"] as const;
export type CaptionPreset = (typeof CAPTION_PRESETS)[number];
export const isCaptionPreset = (v: unknown): v is CaptionPreset => typeof v === "string" && (CAPTION_PRESETS as readonly string[]).includes(v);
export const CAPTION_PRESET_LABEL: Record<CaptionPreset, string> = { clean: "Clean", bold: "Bold", box: "Box", pop: "Pop", brand: "Brand" };
export const CAPTION_POSITIONS = ["bottom", "middle", "top"] as const;
export type CaptionPosition = (typeof CAPTION_POSITIONS)[number];
export const isCaptionPosition = (v: unknown): v is CaptionPosition => typeof v === "string" && (CAPTION_POSITIONS as readonly string[]).includes(v);
export const CAPTION_POSITION_LABEL: Record<CaptionPosition, string> = { bottom: "Bottom", middle: "Middle", top: "Top" };

export type BrandLook = { colors: readonly string[]; headingFont: FontName; bodyFont: FontName };

/** A preset's text style, sized for the canvas (the short side of every canvas is 1080). "brand" takes the kit's font and first two colours. */
export function captionStyle(preset: CaptionPreset, canvas: Pick<Canvas, "width" | "height">, brand?: BrandLook | null): TextStyle {
  const k = Math.min(canvas.width, canvas.height) / 1080;
  const px = (n: number) => Math.round(n * k);
  const base: TextStyle = { font: "Poppins", size: px(58), weight: 700, color: "#ffffff", align: "center", lineHeight: 1.2, maxW: 0.84, animIn: "none", animOut: "none" };
  if (preset === "bold") return { ...base, size: px(66), weight: 900, upper: true, stroke: "#000000", strokeW: px(8), shadow: false };
  if (preset === "box") return { ...base, size: px(52), weight: 500, bg: "#000000", bgOpacity: 0.72, shadow: false };
  if (preset === "pop") return { ...base, font: "Bebas Neue", size: px(84), weight: 400, color: "#ffe14d", stroke: "#000000", strokeW: px(6), letter: 0.02, shadow: true, animIn: "pop" };
  if (preset === "brand" && brand) {
    const [first, second] = brand.colors;
    return { ...base, font: brand.headingFont, color: first ?? "#ffffff", ...(second ? { bg: second, bgOpacity: 0.85, shadow: false } : { stroke: "#000000", strokeW: px(5), shadow: true }) };
  }
  return { ...base, shadow: true, stroke: "#000000", strokeW: px(3) };
}

/** Where captions sit: the text block's centre, as an offset from the canvas centre. */
export function captionTransform(pos: CaptionPosition, canvas: Pick<Canvas, "width" | "height">): Transform | undefined {
  if (pos === "middle") return undefined;
  const y = Math.round(canvas.height * 0.3) * (pos === "top" ? -1 : 1);
  return { x: 0, y, scale: 1, rotation: 0 };
}

const TELUGU = /[\u0C00-\u0C7F]/;
/** Telugu words need the Telugu font: the others have no shapes for them. */
export const styleForText = (style: TextStyle, text: string): TextStyle => (TELUGU.test(text) && style.font !== "Noto Sans Telugu" ? { ...style, font: "Noto Sans Telugu", weight: 700, upper: false } : style);

export type CaptionLook = { style: TextStyle; transform?: Transform };

/* ------------------------------------------------------------------ captions: onto the timeline */

const isCaptionOf = (c: Clip, of: ReadonlySet<string> | null) => c.kind === "text" && !!c.captionOf && (!of || of.has(c.captionOf));

/** The doc without the captions of `of` (null = every caption), and the Captions tracks that left empty. */
function dropCaptions(doc: ProjectDoc, of: ReadonlySet<string> | null): { doc: ProjectDoc; emptied: string[]; removed: number } | { error: string } {
  const emptied: string[] = [];
  let removed = 0;
  const tracks: Track[] = [];
  for (const t of doc.tracks) {
    const mine = t.clips.filter((c) => isCaptionOf(c, of));
    if (!mine.length) {
      tracks.push(t);
      continue;
    }
    if (t.locked) return { error: LOCKED };
    removed += mine.length;
    const clips = t.clips.filter((c) => !isCaptionOf(c, of));
    if (!clips.length && t.kind === "text") emptied.push(t.id);
    tracks.push({ ...t, clips });
  }
  return { doc: { ...doc, tracks }, emptied, removed };
}

const withoutTracks = (doc: ProjectDoc, ids: readonly string[], keep?: string): ProjectDoc => {
  const gone = new Set(ids.filter((i) => i !== keep));
  if (!gone.size) return doc;
  const tracks = doc.tracks.filter((t) => !gone.has(t.id));
  return tracks.length ? { ...doc, tracks } : doc;
};

const checked = (doc: ProjectDoc, ids: string[]): Result => {
  const r = parseDoc(doc);
  return r.ok ? { ok: true, doc, ids } : fail(r.error);
};

/**
 * Puts captions on the timeline as text clips on a "Captions" track, one Result. The old captions of the same
 * clips go first, so a second run replaces only its own; captions of other clips and any other text stay. The
 * new clips sit on the frame grid and never overlap. `ids` are the new clips.
 */
export function applyCaptions(doc: ProjectDoc, sets: readonly CaptionSet[], look: CaptionLook): Result {
  const live = sets.filter((s) => ID_RE.test(s.clipId) && findClip(doc, s.clipId));
  if (!live.length) return fail(GONE);
  const of = new Set(live.map((s) => s.clipId));
  const dropped = dropCaptions(doc, of);
  if ("error" in dropped) return fail(dropped.error);
  let base = dropped.doc;
  const fps = base.canvas.fps;
  const used = new Set<string>();
  for (const t of base.tracks) {
    used.add(t.id);
    for (const c of t.clips) used.add(c.id);
  }
  let n = clipCount(base) + 1;
  const nextId = () => {
    while (used.has(`c${n}`)) n++;
    used.add(`c${n}`);
    return `c${n}`;
  };
  const items = live.flatMap((s) => s.cues.map((c) => ({ ...c, of: s.clipId }))).filter((c) => c.text.trim() && c.end > c.start).sort(byStart);
  const made: Clip[] = [];
  let lastEf = 0;
  for (const it of items) {
    const sf = Math.max(frameOf(Math.max(0, it.start), fps), lastEf);
    const ef = Math.max(frameOf(it.end, fps), minEnd(sf, fps));
    if (frameUs(ef, fps) > MAX_DURATION_US) break;
    const text = it.text.trim().slice(0, TEXT_MAX);
    made.push({ id: nextId(), kind: "text", start: frameUs(sf, fps), dur: frameUs(ef, fps) - frameUs(sf, fps), text, style: styleForText(look.style, text), captionOf: it.of, ...(look.transform ? { transform: look.transform } : {}) });
    lastEf = ef;
  }
  if (!made.length) return fail("No spoken words were found in that clip.");
  if (clipCount(base) + made.length > MAX_CLIPS) return fail(`A project holds at most ${MAX_CLIPS} clips, and these captions would pass that. Caption fewer clips, or delete some first.`);
  const free = (t: Track) => made.every((m) => t.clips.every((c) => c.start + c.dur <= m.start || c.start >= m.start + m.dur));
  let track = base.tracks.find((t) => t.kind === "text" && !t.locked && t.name === CAPTION_TRACK && free(t)) ?? null;
  if (!track) {
    base = withoutTracks(base, dropped.emptied);
    const r = addTrack(base, "text", { name: CAPTION_TRACK });
    if (!r.ok) return r;
    base = r.doc;
    track = findTrack(base, r.ids[0]!);
    if (!track) return fail("The Captions track couldn't be made.");
  } else base = withoutTracks(base, dropped.emptied, track.id);
  const target = track.id;
  const out = { ...base, tracks: base.tracks.map((t) => (t.id === target ? { ...t, clips: [...t.clips, ...made].sort(byStart) } : t)) };
  return checked(out, made.map((m) => m.id));
}

/** How many caption clips the timeline holds (of these clips, or of any). */
export const captionCount = (doc: ProjectDoc, clipIds?: readonly string[]) => allClips(doc).filter((c) => isCaptionOf(c, clipIds ? new Set(clipIds) : null)).length;

/** Takes captions off (of these clips, or all of them), with the Captions tracks that leaves empty. */
export function removeCaptions(doc: ProjectDoc, clipIds?: readonly string[]): Result {
  const dropped = dropCaptions(doc, clipIds ? new Set(clipIds) : null);
  if ("error" in dropped) return fail(dropped.error);
  if (!dropped.removed) return fail("There are no captions to remove.");
  return checked(withoutTracks(dropped.doc, dropped.emptied), []);
}

/** A new look for the captions already on the timeline: no listening again, so it costs nothing. */
export function restyleCaptions(doc: ProjectDoc, look: CaptionLook, clipIds?: readonly string[]): Result {
  const of = clipIds ? new Set(clipIds) : null;
  const ids: string[] = [];
  let locked = false;
  const tracks = doc.tracks.map((t) => {
    if (!t.clips.some((c) => isCaptionOf(c, of))) return t;
    if (t.locked) {
      locked = true;
      return t;
    }
    return {
      ...t,
      clips: t.clips.map((c) => {
        if (!isCaptionOf(c, of)) return c;
        ids.push(c.id);
        const next: Clip = { ...c, style: styleForText(look.style, c.text ?? "") };
        if (look.transform) next.transform = look.transform;
        else delete next.transform;
        return next;
      }),
    };
  });
  if (!ids.length) return fail(locked ? LOCKED : "There are no captions to restyle. Make captions first.");
  return checked({ ...doc, tracks }, ids);
}

/* ------------------------------------------------------------------ quiet parts */

/** Ranges in time order, overlaps joined. */
export function mergeRanges(ranges: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const r of [...ranges].filter((x) => x.end > x.start).sort(byStart)) {
    const last = out.at(-1);
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ start: r.start, end: r.end });
  }
  return out;
}

export const rangesTotalUs = (ranges: readonly Range[]) => mergeRanges(ranges).reduce((n, r) => n + (r.end - r.start), 0);

/**
 * Cuts the given stretches (timeline microseconds) out of one clip and closes the gaps: the clip is split at each
 * edge, the middle is deleted with ripple, so the clips after it on its track move left. One Result. `ids` are the
 * pieces that are left. A stretch too close to an edge to leave a piece there runs to that edge.
 */
export function applySilence(doc: ProjectDoc, clipId: string, ranges: readonly Range[]): Result {
  const f = findClip(doc, clipId);
  if (!f) return fail(GONE);
  if (f.track.locked) return fail(LOCKED);
  if (f.clip.kind !== "video" && f.clip.kind !== "audio") return fail("Pick a video or sound clip.");
  const fps = doc.canvas.fps;
  const sf = frameOf(f.clip.start, fps);
  const ef = frameOf(f.clip.start + f.clip.dur, fps);
  const min = minEnd(0, fps);
  const clamp = (n: number) => Math.min(ef, Math.max(sf, n));
  // In frames, each cut at least one clip-length long and leaving at least one clip-length between it and its neighbours.
  const cuts: Range[] = [];
  for (const r of mergeRanges(ranges.map((x) => ({ start: clamp(frameOf(x.start, fps)), end: clamp(frameOf(x.end, fps)) })))) {
    const c = { start: r.start - sf < min ? sf : r.start, end: ef - r.end < min ? ef : r.end };
    const last = cuts.at(-1);
    if (last && c.start - last.end < min) last.end = Math.max(last.end, c.end);
    else if (c.end - c.start >= min) cuts.push(c);
  }
  if (!cuts.length) return fail("There is nothing to cut here.");
  if (cuts[0]!.start <= sf && cuts[0]!.end >= ef) return fail("That would cut the whole clip. Delete the clip instead.");
  let out = doc;
  const kept: string[] = [];
  let keepsFirst = true;
  // Last cut first, so the times of the earlier ones still hold. The left piece always keeps the clip's id.
  for (const cut of [...cuts].reverse()) {
    if (cut.end < ef) {
      const r = splitClip(out, clipId, frameUs(cut.end, fps));
      if (!r.ok) return r;
      out = r.doc;
      kept.unshift(r.ids[0]!);
    }
    let victim = clipId;
    if (cut.start > sf) {
      const r = splitClip(out, clipId, frameUs(cut.start, fps));
      if (!r.ok) return r;
      out = r.doc;
      victim = r.ids[0]!;
    } else keepsFirst = false;
    const d = deleteClips(out, [victim], { ripple: true });
    if (!d.ok) return d;
    out = d.doc;
  }
  if (keepsFirst) kept.unshift(clipId);
  return checked(out, kept);
}

/* ------------------------------------------------------------------ auto reframe */

/**
 * Frames one clip piece by piece: split where the framing changes, then each piece gets its fit and crop. One
 * Result; `ids` are the pieces in time order. The pieces must still lie inside the clip (it was scanned as saved).
 */
export function applyReframe(doc: ProjectDoc, clipId: string, pieces: readonly ReframePiece[]): Result {
  const f = findClip(doc, clipId);
  if (!f) return fail(GONE);
  if (f.track.locked) return fail(LOCKED);
  if (f.clip.kind !== "video") return fail("Auto reframe works on video clips.");
  const list = [...pieces].filter((p) => p.dur > 0).sort(byStart);
  if (!list.length) return fail("There is nothing to reframe in that clip.");
  const tol = frameUs(1, doc.canvas.fps);
  const last = list.at(-1)!;
  if (list[0]!.start < f.clip.start - tol || last.start + last.dur > f.clip.start + f.clip.dur + tol) return fail("That clip changed since it was scanned. Scan it again.");
  let out = doc;
  const ids: string[] = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i]!;
    let target = clipId;
    if (i > 0) {
      const r = splitClip(out, clipId, p.start);
      // A change of framing too close to an edge to cut there: that piece keeps its neighbour's framing.
      if (!r.ok) continue;
      out = r.doc;
      target = r.ids[0]!;
    }
    const u = updateClip(out, target, { fit: p.fit, crop: p.crop });
    if (!u.ok) return u;
    out = u.doc;
    ids.unshift(target);
  }
  return checked(out, ids);
}

/** What the pieces do, in plain words, for the panel. */
export function reframeSummary(pieces: readonly ReframePiece[]): string {
  const crop = pieces.filter((p) => p.fit === "cover").length;
  const whole = pieces.length - crop;
  const parts = [crop ? `${crop} cropped to fill the frame` : "", whole ? `${whole} shown whole` : ""].filter(Boolean);
  return `${pieces.length} ${pieces.length === 1 ? "piece" : "pieces"}: ${parts.join(", ")}.`;
}

/* ------------------------------------------------------------------ brand kit */

export const BRAND_COLORS_MAX = 6;
const Font = z.custom<FontName>(isFont, "Pick a font Outlly ships.");

export const BrandKit = z
  .object({
    colors: z.array(Hex).max(BRAND_COLORS_MAX, `A brand kit holds at most ${BRAND_COLORS_MAX} colours.`),
    headingFont: Font,
    bodyFont: Font,
    /** A photo in the library (PNG with a clear background works best). Null = no logo. */
    logoMediaId: z.string().min(1).max(64).nullable(),
  })
  .strict();
export type BrandKit = z.infer<typeof BrandKit>;
export const EMPTY_BRAND: BrandKit = { colors: [], headingFont: FONTS[0], bodyFont: FONTS[0], logoMediaId: null };

/** A stored kit row read back; anything unreadable falls back to the empty kit's value. */
export function brandFromRow(row: { colors: string; headingFont: string; bodyFont: string; logoMediaId: string | null } | null | undefined): BrandKit {
  if (!row) return EMPTY_BRAND;
  let colors: string[] = [];
  try {
    const raw: unknown = JSON.parse(row.colors);
    if (Array.isArray(raw)) colors = raw.filter((c): c is string => typeof c === "string" && Hex.safeParse(c).success).slice(0, BRAND_COLORS_MAX);
  } catch {
    colors = [];
  }
  return { colors: colors.map((c) => c.toLowerCase()), headingFont: isFont(row.headingFont) ? row.headingFont : FONTS[0], bodyFont: isFont(row.bodyFont) ? row.bodyFont : FONTS[0], logoMediaId: row.logoMediaId };
}

export const brandIsEmpty = (k: BrandKit) => !k.colors.length && !k.logoMediaId && k.headingFont === FONTS[0] && k.bodyFont === FONTS[0];

/** The kit's font and first colour on the given text clips (captions and titles alike). One Result. */
export function applyBrand(doc: ProjectDoc, ids: readonly string[], kit: BrandKit, role: "heading" | "body" = "heading"): Result {
  let out = doc;
  const done: string[] = [];
  for (const id of ids) {
    const f = findClip(out, id);
    if (!f || f.clip.kind !== "text") continue;
    const cur = f.clip.style ?? DEFAULT_TEXT;
    const style = styleForText({ ...cur, font: role === "body" ? kit.bodyFont : kit.headingFont, ...(kit.colors[0] ? { color: kit.colors[0] } : {}), ...(cur.bg && kit.colors[1] ? { bg: kit.colors[1] } : {}) }, f.clip.text ?? "");
    const r = updateClip(out, id, { style });
    if (!r.ok) return r;
    out = r.doc;
    done.push(id);
  }
  if (!done.length) return fail("Select a text clip first.");
  return checked(out, done);
}

/** The share of the canvas a logo takes, and its gap from the corner. */
export const LOGO_SCALE = 0.16;
const LOGO_GAP = 0.04;

/** The kit's logo in the top right corner for the whole timeline, on its own track above the pictures. */
export function addLogo(doc: ProjectDoc, logoMediaId: string): Result {
  const r = addFileClip(doc, { id: logoMediaId, kind: "image", duration: null }, { at: 0 });
  if (!r.ok) return r;
  const id = r.ids[0]!;
  const { width: W, height: H } = doc.canvas;
  const gap = Math.round(Math.min(W, H) * LOGO_GAP);
  const placed = updateClip(r.doc, id, { name: "Logo", transform: { x: Math.round((W * (1 - LOGO_SCALE)) / 2 - gap), y: -Math.round((H * (1 - LOGO_SCALE)) / 2 - gap), scale: LOGO_SCALE, rotation: 0 } });
  if (!placed.ok) return placed;
  const end = docDurationUs(doc);
  const f = findClip(placed.doc, id);
  if (!f || end <= f.clip.start + f.clip.dur) return placed;
  const long = trimEnd(placed.doc, id, end);
  return long.ok ? { ...long, ids: [id] } : placed;
}

/* ------------------------------------------------------------------ templates */

export const TEMPLATE_V = 1 as const;
export const TEMPLATES_MAX = 50;
export const TEMPLATE_SLOTS_MAX = 50;

/** Where a video or photo sat in the project a template was made from: its place and framing, without the file. */
const Slot = z
  .object({
    trackId: z.string().regex(ID_RE),
    kind: z.enum(["video", "image"]),
    start: z.number().int().min(0).max(MAX_DURATION_US),
    dur: z.number().int().min(MIN_CLIP_US).max(MAX_DURATION_US),
    fit: z.enum(FITS).optional(),
    transform: Transform.optional(),
    crop: Crop.optional(),
    opacity: z.number().min(0).max(1).optional(),
    adjust: Adjust.optional(),
  })
  .strict();
export type TemplateSlot = z.infer<typeof Slot>;

const TemplateShape = z.object({ v: z.literal(TEMPLATE_V), doc: z.unknown(), slots: z.array(Slot).max(TEMPLATE_SLOTS_MAX) }).strict();
export type TemplateData = { v: typeof TEMPLATE_V; doc: ProjectDoc; slots: TemplateSlot[] };
export type TemplateResult = { ok: true; data: TemplateData } | { ok: false; error: string };

export const TemplateName = z.string().trim().min(1, "Give the template a name.").max(NAME_MAX, `A name is at most ${NAME_MAX} characters.`);

/** A stored or sent template, checked: its timeline holds only text and colour clips. */
export function parseTemplate(raw: unknown): TemplateResult {
  let v = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return { ok: false, error: "That template isn't readable." };
    }
  }
  const shape = TemplateShape.safeParse(v);
  if (!shape.success) return { ok: false, error: shape.error.issues[0]?.message ?? "That template isn't valid." };
  const doc = parseDoc(shape.data.doc);
  if (!doc.ok) return { ok: false, error: doc.error };
  if (allClips(doc.doc).some((c) => c.kind !== "text" && c.kind !== "color")) return { ok: false, error: "A template holds text and colour clips only." };
  return { ok: true, data: { v: TEMPLATE_V, doc: doc.doc, slots: shape.data.slots } };
}

/**
 * A project's layout and text styles without its files: the canvas, every title and colour clip where it is, and
 * a slot for each video or photo (its place and framing). Captions, sound and markers stay behind: they belong to
 * the footage, not to the look.
 */
export function templateFromDoc(doc: ProjectDoc): TemplateResult {
  const slots: TemplateSlot[] = [];
  const tracks: Track[] = [];
  for (const t of doc.tracks) {
    if (t.kind === "audio") continue;
    const media = t.clips.filter((c) => c.kind === "video" || c.kind === "image");
    const keep = [...t.clips].filter((c) => (c.kind === "text" && !c.captionOf) || c.kind === "color").sort(byStart);
    if (!media.length && !keep.length) continue;
    for (const c of media) {
      slots.push({
        trackId: t.id, kind: c.kind === "image" ? "image" : "video", start: c.start, dur: c.dur,
        ...(c.fit ? { fit: c.fit } : {}), ...(c.transform ? { transform: c.transform } : {}), ...(c.crop ? { crop: c.crop } : {}), ...(c.opacity !== undefined ? { opacity: c.opacity } : {}), ...(c.adjust ? { adjust: c.adjust } : {}),
      });
    }
    // A transition needs the clip before it to still be there and touching.
    const clips = keep.map((c, i) => {
      if (!c.transition) return c;
      const prev = keep[i - 1];
      if (prev && c.start - (prev.start + prev.dur) <= MIN_CLIP_US && c.transition.dur <= prev.dur) return c;
      return omit(c, "transition");
    });
    tracks.push({ ...omit(t, "locked"), clips });
  }
  const out: ProjectDoc = { v: doc.v, canvas: doc.canvas, tracks: tracks.length ? tracks : newDoc(doc.canvas.aspect, doc.canvas.fps).tracks };
  const data = { v: TEMPLATE_V, doc: out, slots: slots.sort(byStart).slice(0, TEMPLATE_SLOTS_MAX) };
  return parseTemplate(data);
}

/** What a template holds, for its card. */
export function templateFacts(data: TemplateData): { texts: number; slots: number; durationMs: number } {
  const texts = allClips(data.doc).filter((c) => c.kind === "text").length;
  const end = Math.max(docDurationUs(data.doc), ...data.slots.map((s) => s.start + s.dur), 0);
  return { texts, slots: data.slots.length, durationMs: Math.round(end / 1000) };
}

/**
 * A new timeline from a template. With a file, it takes the first slot of its kind (else the first slot): that
 * slot's track, start and framing. A photo lasts as long as the slot; a video keeps its own length as far as the
 * track has room, and is cut where the next clip on that track starts. With no slots the file goes at the start.
 * Without a file the titles stand alone.
 */
export function docFromTemplate(data: TemplateData, file?: SourceFile | null): Result {
  const base = data.doc;
  if (!file) return checked(base, []);
  const slot = data.slots.find((s) => s.kind === file.kind) ?? data.slots[0];
  if (!slot) {
    const r = addFileClip(base, { id: file.id, kind: file.kind, duration: file.duration }, { at: 0 });
    return r.ok ? checked(r.doc, r.ids) : r;
  }
  const next = (findTrack(base, slot.trackId)?.clips ?? []).filter((c) => c.start >= slot.start).reduce((m, c) => Math.min(m, c.start), Infinity);
  const room = Math.max(slot.dur, next - slot.start);
  const fileUs = file.kind === "video" && file.duration && file.duration > 0 ? Math.round(file.duration * US) : null;
  const dur = file.kind === "image" ? slot.dur : Math.min(fileUs ?? slot.dur, room, MAX_DURATION_US - slot.start);
  // A colour clip of that length finds the place (track, frame grid, a free id); the file then takes it over.
  const held = addColorClip(base, "#000000", { at: slot.start, dur, trackId: slot.trackId });
  if (!held.ok) return held;
  const id = held.ids[0]!;
  const body = file.kind === "image" ? { kind: "image" as const, mediaId: file.id } : { kind: "video" as const, mediaId: file.id, in: 0, speed: 1, volume: 1 };
  const doc: ProjectDoc = { ...held.doc, tracks: held.doc.tracks.map((t) => ({ ...t, clips: t.clips.map((c): Clip => (c.id === id ? { id: c.id, start: c.start, dur: c.dur, ...body } : c)) })) };
  const u = updateClip(doc, id, { fit: slot.fit ?? null, transform: slot.transform ?? null, crop: slot.crop ?? null, opacity: slot.opacity ?? null, adjust: slot.adjust ?? null });
  return u.ok ? checked(u.doc, [id]) : u;
}
