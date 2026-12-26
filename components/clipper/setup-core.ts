/**
 * R1590: the Clipper's setup in plain functions: what the screen says about a picked video, which modes it can take,
 * where the split points start, the job settings a choice becomes, and the steps a series run shows. Pure and
 * client-safe, so the tests read the same rules the screen does.
 */
import {
  PARTS_MIN,
  PART_MIN_SEC,
  effectiveEnhancements,
  estimateClips,
  mergeBoundaries,
  needsTranscript,
  partCountFor,
  pausesOf,
  perPartSec,
  rangeProblem,
  sceneCutsOf,
  smartCuts,
  type Boundary,
  type ClipMode,
  type ClipPrefs,
  type ModeConfig,
  type Range,
  type SplitSettings,
} from "@/lib/clipper/modes-core";
import { BROWSER_MAX_BYTES, BROWSER_MAX_SEC, mmss } from "@/lib/clipper/executor-core";
import { MAX_SOURCE_SEC, MIN_SOURCE_SEC, SPLIT_SOURCE_MIN_SEC, shortSourceLine } from "@/lib/clipper/settings-core";

export type PickedVideo = { name: string; size: number; type: string; duration: number; width: number; height: number };

/* ------------------------------------------------------------------ the picked video */

/** Why no mode can take this file, or null. Checked right after the pick, before anything is uploaded. */
export function pickProblem(v: Pick<PickedVideo, "size" | "type" | "duration">): string | null {
  if (v.type && !v.type.startsWith("video/")) return "The Clipper needs a video. Pick a video file.";
  if (v.size > BROWSER_MAX_BYTES) return `The Clipper takes files up to ${Math.round((BROWSER_MAX_BYTES / 1024 ** 3) * 10) / 10} GB. A smaller export of the same video works.`;
  if (v.duration > MAX_SOURCE_SEC + 0.5) return `The Clipper takes videos up to ${MAX_SOURCE_SEC / 3600} hours. Trim it first, or export it in two halves.`;
  if (v.duration > 0 && v.duration < SPLIT_SOURCE_MIN_SEC) return `That video is ${Math.max(1, Math.floor(v.duration))} seconds long. The Clipper needs at least ${SPLIT_SOURCE_MIN_SEC}.`;
  return null;
}

/** Why a mode can't run on a video this long (with these switches, when given), or null. */
export function modeProblem(mode: ClipMode, duration: number, c?: ModeConfig): string | null {
  if (mode === "ai") {
    if (duration > 0 && duration < MIN_SOURCE_SEC) return shortSourceLine(duration);
    if (duration > BROWSER_MAX_SEC) return `AI Viral Clips listens to videos up to ${BROWSER_MAX_SEC / 60} minutes. Split this one into parts, or clip it by hand.`;
    return null;
  }
  if (mode === "split" && duration > 0 && duration < PARTS_MIN * PART_MIN_SEC) return `A split needs at least ${PARTS_MIN * PART_MIN_SEC} seconds of video.`;
  if (c && needsTranscript(c) && duration > BROWSER_MAX_SEC)
    return `Subtitles, post captions and hashtags need every word, and the Clipper listens to videos up to ${BROWSER_MAX_SEC / 60} minutes. Turn those off to cut a longer video.`;
  return null;
}

/**
 * Why this browser can't make these clips, or null. Parts that keep the original frame, and branding, music or cut
 * pauses, are made by the device's render worker; without one only the tab recorder is left, which makes 9:16 only.
 */
export function deviceProblem(c: ModeConfig, deviceOk: boolean): string | null {
  if (c.mode === "ai" || deviceOk) return null;
  const e = c.enhance;
  if (c.output === "original" || e.branding || e.music || e.silenceRemoval)
    return "This browser can't make videos on the device, which the original frame, branding, music and silence removal need. Open Outlly in a recent Chrome, Edge or Safari, or pick 9:16 without those.";
  return null;
}

export function sizeWords(bytes: number): string {
  if (!(bytes > 0)) return "";
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${Math.round(gb * 10) / 10} GB`;
  const mb = bytes / 1024 ** 2;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${Math.round(mb * 10) / 10} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "4K", "1080p": the short side, the way people say it. */
export function qualityWords(width: number, height: number): string {
  const s = Math.min(width, height);
  if (!(s > 0)) return "";
  if (s >= 2100) return "4K";
  if (s >= 1400) return "1440p";
  if (s >= 1060) return "1080p";
  if (s >= 700) return "720p";
  return `${s}p`;
}

export function shapeWords(width: number, height: number): string {
  if (!(width > 0 && height > 0)) return "";
  const r = width / height;
  return r > 1.1 ? "Landscape" : r < 0.9 ? "Vertical" : "Square";
}

export const resolutionWords = (width: number, height: number) => (width > 0 && height > 0 ? `${width} × ${height}` : "");

/** "48 s", "1 min 12 s", "10 min". */
export function lengthWords(sec: number): string {
  const t = Math.max(0, Math.round(sec));
  if (t < 60) return `${t} s`;
  const m = Math.floor(t / 60);
  const s = t % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** "1:23.4": a time on the timeline, to a tenth of a second. */
export function clockTenths(sec: number): string {
  const t = Math.max(0, Math.round(sec * 10) / 10);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const whole = Math.floor(s + 1e-9);
  const tenth = Math.round((s - whole) * 10) % 10;
  return `${m}:${String(whole).padStart(2, "0")}${tenth ? `.${tenth}` : ""}`;
}

/** "1:23.4", "83.4" or "1:02:03" -> seconds; null when it isn't a time. */
export function parseClock(text: string): number | null {
  const t = text.trim();
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(t)) return null;
  const parts = t.split(":").map(Number);
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return Number.isFinite(sec) ? Math.round(sec * 1000) / 1000 : null;
}

/** About how many clips, for the upload summary: "About 9 clips", "10 parts", "You choose". */
export function estimateWords(mode: ClipMode, duration: number, o: { split?: SplitSettings; ranges?: number } = {}): string {
  const n = estimateClips(mode, duration, o);
  if (mode === "ai") return n ? `Up to ${n} clip${n === 1 ? "" : "s"}` : "No clips: too short";
  if (mode === "split") return `${n} part${n === 1 ? "" : "s"}`;
  return n ? `${n} clip${n === 1 ? "" : "s"}` : "You choose";
}

/* ------------------------------------------------------------------ choices -> settings */

/** The switches and frame a mode runs with: Raw Split is only cuts, in the original frame. */
export function configOf(prefs: ClipPrefs, mode: ClipMode): ModeConfig {
  const raw = mode === "split" && prefs.raw;
  return { mode, enhance: effectiveEnhancements(mode, prefs.enhance[mode], raw), raw, output: raw ? "original" : prefs.output[mode] };
}

/** The job settings a choice becomes (the server cleans them again, settingsOf). */
export function settingsFor(prefs: ClipPrefs, mode: ClipMode): Record<string, unknown> {
  const c = configOf(prefs, mode);
  const e = c.enhance;
  return {
    mode,
    enhance: e,
    raw: c.raw,
    output: c.output,
    split: prefs.split,
    aspect: "9:16",
    subtitle: { style: e.animatedCaptions ? "pop" : "clean", pos: "bottom", burn: e.subtitles },
    brandText: e.branding ? prefs.brandText : "",
    music: e.music && prefs.music.mediaId ? { mediaId: prefs.music.mediaId, volume: prefs.music.volume } : null,
  };
}

/** What a choice is still missing before it can run, or null. */
export function choiceProblem(prefs: ClipPrefs, mode: ClipMode): string | null {
  const e = configOf(prefs, mode).enhance;
  if (e.branding && !prefs.brandText.trim()) return "Type the name or handle for your branding, or turn branding off.";
  if (e.music && !prefs.music.mediaId) return "Pick a track for the background music, or turn music off.";
  return null;
}

/* ------------------------------------------------------------------ split points */

export type ScanLike = { keyframes: readonly number[] | null; levels: ArrayLike<number> | null; hz: number } | null;

/** The places a split may move to, from the device's read: pauses in the sound and scene changes in the picture. */
export function boundariesOf(scan: ScanLike): Boundary[] {
  if (!scan) return [];
  return mergeBoundaries(scan.levels ? pausesOf(scan.levels, scan.hz) : [], scan.keyframes ? sceneCutsOf(scan.keyframes) : []);
}

/** The split points the timeline starts from: even, or moved to the nearest pause, scene change and key frame. */
export function planCuts(duration: number, split: SplitSettings, scan: ScanLike): number[] {
  const n = partCountFor(duration, split);
  if (n < 2) return [];
  return split.smart ? smartCuts(duration, n, { boundaries: boundariesOf(scan), keyframes: scan?.keyframes ?? [], smart: true }) : smartCuts(duration, n, { smart: false });
}

/** "10 parts, about 48 s each" or "10 parts, 44 s to 52 s". */
export function partsLine(parts: readonly { start: number; end: number }[]): string {
  if (!parts.length) return "No parts";
  const lens = parts.map((p) => p.end - p.start);
  const lo = Math.min(...lens);
  const hi = Math.max(...lens);
  const n = `${parts.length} part${parts.length === 1 ? "" : "s"}`;
  if (Math.round(hi) - Math.round(lo) <= 1) return `${n}, about ${lengthWords((lo + hi) / 2)} each`;
  return `${n}, ${lengthWords(lo)} to ${lengthWords(hi)}`;
}

/** The even length per part the settings give, for the estimate beside the inputs. */
export const evenLength = (duration: number, split: SplitSettings) => perPartSec(duration, partCountFor(duration, split));

/* ------------------------------------------------------------------ manual ranges */

let rangeN = 0;
export const newRangeId = () => `r${Date.now().toString(36)}${(rangeN++).toString(36)}`;

/** A new clip starting at the playhead, `len` seconds long, inside the video. */
export function rangeAt(duration: number, at: number, len = 30): { start: number; end: number } {
  const start = Math.max(0, Math.min(at, Math.max(0, duration - PART_MIN_SEC)));
  return { start: Math.round(start * 10) / 10, end: Math.round(Math.min(duration, start + len) * 10) / 10 };
}

/** Why the chosen clips can't be exported, or null. Clips are numbered by their place in the list. */
export function rangesProblem(ranges: readonly Range[], chosen: ReadonlySet<string>, duration: number): string | null {
  if (!ranges.some((r) => chosen.has(r.id))) return ranges.length ? "Pick at least one clip to export." : "Add a clip on the timeline first.";
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i]!;
    if (!chosen.has(r.id)) continue;
    const why = rangeProblem(r, duration);
    if (why) return `Clip ${i + 1}: ${why}`;
  }
  return null;
}

/* ------------------------------------------------------------------ the run */

export type SeriesStage = "upload" | "read" | "transcribe" | "split" | "parts";
export type SeriesStep = "done" | "active" | "next" | "stopped";

export const seriesLabels = (listen: boolean, mode: ClipMode): readonly string[] => ["Upload", listen ? "Listen" : "Read", mode === "manual" ? "Set clips" : "Split", mode === "manual" ? "Make clips" : "Make parts"];

const STAGE_AT: Record<SeriesStage, number> = { upload: 0, read: 1, transcribe: 1, split: 2, parts: 3 };

export function seriesSteps(stage: SeriesStage, stopped = false): SeriesStep[] {
  const at = STAGE_AT[stage];
  return [0, 1, 2, 3].map((i) => (i < at ? "done" : i === at ? (stopped ? "stopped" : "active") : "next"));
}

/** The whole run on one bar: the upload is the first 30%, listening a quarter when it runs, the parts the rest. */
export function seriesProgress(stage: SeriesStage, p: number, listen: boolean): number {
  const q = Math.min(1, Math.max(0, p));
  const read = listen ? 0.25 : 0.05;
  if (stage === "upload") return 0.3 * q;
  if (stage === "read" || stage === "transcribe") return 0.3 + read * q;
  if (stage === "split") return 0.3 + read;
  return 0.3 + read + (0.7 - read) * q;
}

/** The headline while parts are made: "Making Part 03 of 10". */
export function makingWords(mode: ClipMode, n: { done: number; total: number; name?: string }): string {
  const noun = mode === "manual" ? "clip" : "part";
  if (!n.total) return `Making the ${noun}s`;
  if (n.done >= n.total) return `All ${n.total} ${noun}s are made`;
  return `Making ${n.name ?? `${noun} ${n.done + 1}`} of ${n.total}`;
}

export const timeRangeWords = (start: number, end: number) => `${mmss(start)} to ${mmss(end)}`;
