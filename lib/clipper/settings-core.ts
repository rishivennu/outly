import type { CaptionPos, CaptionStyle } from "../captions/cues";
import { PLATFORMS, type Platform } from "../domain";
import { DEFAULT_SPLIT, defaultEnhancements, effectiveEnhancements, enhancementsOf, isClipMode, OUTPUT_ASPECTS, splitOf, type ClipMode, type Enhancements, type OutputAspect, type SplitSettings } from "./modes-core";

/**
 * R1321: the Shorts Clipper's limits, settings and job state machine. Pure: every number the API, the executor and
 * the screens agree on lives here, so a limit is never two different values in two files.
 */

/** v1 runs in the browser tab (canvas + MediaRecorder, real-time render): long files are refused until the worker exists. */
export const MAX_SOURCE_SEC = 2 * 3600;
export const MAX_SOURCE_BYTES = 2 * 1024 ** 3;
/**
 * R1508: a Short the Clipper makes runs 45 to 55 seconds of whole sentences, about 50. The detector never pads a
 * moment to reach it and never stretches a video that is shorter: fewer clips, or none, said plainly.
 */
export const SHORT_MIN_SEC = 45;
export const SHORT_MAX_SEC = 55;
export const SHORT_TARGET_SEC = 50;
/** R1508: a video shorter than one Short has nothing to cut (it was 20 s while clips could be 15 s). */
export const MIN_SOURCE_SEC = SHORT_MIN_SEC;
/** A range the creator sets by hand (Pick a range, trim in the editor) may be 8 to 90 s; only detected moments keep the Short's window. */
export const CLIP_MIN_SEC = 8;
export const CLIP_MAX_SEC = 90;
export const TARGET_MIN = 1;
export const TARGET_MAX = 10;
export const DEFAULT_TARGET = 5;
/** The detector may propose more than the target so the creator has a choice; never more than this. */
export const CANDIDATES_MAX = 12;
/** A job whose executor has not reported for this long is stalled; the screen offers to resume it. */
export const STALL_MS = 5 * 60_000;
/** Jobs per owner that may be queued or running at once (v1: one tab, one job). */
export const ACTIVE_JOBS_MAX = 2;

export const JOB_STATUSES = ["queued", "running", "ready", "failed", "cancelled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
/** R1361: `render` sits between detect and review while the server renders the top moments. */
export const STAGES = ["transcribe", "detect", "render", "review", "done"] as const;
/**
 * R1511: a job made from a YouTube link waits at "fetch" (no video yet) while the clip worker fetches and stores the
 * video, then moves to transcribe like an upload. It is not on the bar (its own progress is the fetch's), and no
 * browser may start it.
 */
export const FETCH_STAGE = "fetch" as const;
export type Stage = (typeof STAGES)[number] | typeof FETCH_STAGE;
export const EXECUTORS = ["browser", "worker"] as const;
export type Executor = (typeof EXECUTORS)[number];
export const CANDIDATE_STATUSES = ["suggested", "approved", "rejected"] as const;
export const CLIP_STATUSES = ["draft", "approved", "published", "discarded"] as const;
export type ClipStatus = (typeof CLIP_STATUSES)[number];
export const RENDER_STATUSES = ["pending", "rendering", "rendered", "failed"] as const;
export type RenderStatus = (typeof RENDER_STATUSES)[number];
export const RENDER_PHASES = ["queued", "analysing", "rendering", "uploading"] as const;
export type RenderPhase = (typeof RENDER_PHASES)[number];
/** R1361: what the job screen calls the step a job is in (JobView.phase). */
export const JOB_PHASES = ["fetching", "uploading", "analysing", "transcribing", "detecting", "ranking", "rendering", "uploading_clips", "ready", "failed", "cancelled"] as const;
export type JobPhase = (typeof JOB_PHASES)[number];
/** R1361: a server-rendering clip with no heartbeat this long is presumed dead (deploy, crash) and is re-queued. */
export const RENDER_STALL_MS = 3 * 60_000;
/** R1361: server render attempts per clip before it is failed for good (a retry by the creator starts again at 0). */
export const RENDER_ATTEMPTS_MAX = 3;

export const ASPECTS = ["9:16", "1:1", "16:9"] as const;
export type Aspect = (typeof ASPECTS)[number];
export const DEFAULT_ASPECT: Aspect = "9:16";
export const isAspect = (v: unknown): v is Aspect => typeof v === "string" && (ASPECTS as readonly string[]).includes(v);
export const aspectOf = (v: unknown): Aspect => (isAspect(v) ? v : DEFAULT_ASPECT);
/** R1361: output size for an aspect; `long` is the long side (1920 -> 1080x1920, 1080x1080, 1920x1080). Always even. */
export const outSize = (a: Aspect, long = 1920): { w: number; h: number } => {
  const L = Math.max(2, Math.round(long / 2) * 2);
  const S = Math.max(2, Math.round((L * 9) / 16 / 2) * 2);
  return a === "9:16" ? { w: S, h: L } : a === "16:9" ? { w: L, h: S } : { w: S, h: S };
};
/** The in-tab executor's canvas (9:16 at 1920). */
export const OUT_W = 1080;
export const OUT_H = 1920;

export interface ClipSettings {
  /** How many clips the creator wants (1..10). */
  target: number;
  minSec: number;
  maxSec: number;
  /** Platforms the clips are meant for; decides the length sweet spot and the copy's hashtags line. */
  platforms: Platform[];
  aspect: Aspect;
  subtitle: { style: CaptionStyle; pos: CaptionPos; burn: boolean };
  /** Spoken language hint for transcription ("" = detect). */
  language: string;
  /** R1590: how the video is cut (AI moments, the whole video in parts, or ranges set by hand). */
  mode: ClipMode;
  /** R1590: the AI extras that apply to this job (already the effective ones: Raw Split is all off). */
  enhance: Enhancements;
  /** R1590: Raw Split, only cuts. */
  raw: boolean;
  /** R1590: the parts keep the source's own frame, or become 9:16. */
  output: OutputAspect;
  /** R1590: the split as the creator set it (the parts themselves are the clips). */
  split: SplitSettings;
  /** R1590: Your branding, the words in a corner ("" = none). */
  brandText: string;
  /** R1590: Background music: a Media Library track the creator owns or has a licence for, and its level. */
  music: { mediaId: string; volume: number } | null;
}

export const DEFAULT_SETTINGS: ClipSettings = {
  target: DEFAULT_TARGET,
  minSec: SHORT_MIN_SEC,
  maxSec: SHORT_MAX_SEC,
  platforms: ["instagram", "youtube", "tiktok"],
  aspect: "9:16",
  subtitle: { style: "pop", pos: "bottom", burn: true },
  language: "",
  mode: "ai",
  enhance: defaultEnhancements("ai"),
  raw: false,
  output: "9:16",
  split: { ...DEFAULT_SPLIT },
  brandText: "",
  music: null,
};

const num = (v: unknown, lo: number, hi: number, d: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};
const STYLES: readonly CaptionStyle[] = ["pop", "box", "clean"];
const POSITIONS: readonly CaptionPos[] = ["bottom", "middle", "top"];

/** Anything posted or stored -> complete, clamped settings. Unknown keys are dropped; a bad value takes the default. */
export function settingsOf(input: unknown): ClipSettings {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const sub = (o.subtitle && typeof o.subtitle === "object" ? o.subtitle : {}) as Record<string, unknown>;
  const minSec = num(o.minSec, CLIP_MIN_SEC, CLIP_MAX_SEC - 2, DEFAULT_SETTINGS.minSec);
  const maxSec = Math.max(minSec + 2, num(o.maxSec, CLIP_MIN_SEC, CLIP_MAX_SEC, DEFAULT_SETTINGS.maxSec));
  const platforms = Array.isArray(o.platforms) ? (o.platforms.filter((p): p is Platform => typeof p === "string" && (PLATFORMS as readonly string[]).includes(p)) as Platform[]) : [];
  // R1590: a job from before the modes is an AI job with every extra its settings had (subtitles as `burn` said).
  const mode: ClipMode = isClipMode(o.mode) ? o.mode : "ai";
  const raw = mode === "split" && o.raw === true;
  const given = o.enhance && typeof o.enhance === "object";
  const burnWas = typeof sub.burn === "boolean" ? sub.burn : true;
  const enhance = effectiveEnhancements(mode, given ? enhancementsOf(o.enhance, mode) : { ...defaultEnhancements(mode), subtitles: mode === "ai" ? burnWas : defaultEnhancements(mode).subtitles }, raw);
  // Raw Split only cuts: a 9:16 crop is a reframe, so it keeps the original frame.
  const output: OutputAspect = raw ? "original" : (OUTPUT_ASPECTS as readonly string[]).includes(o.output as string) ? (o.output as OutputAspect) : mode === "split" ? "original" : "9:16";
  let style: CaptionStyle = STYLES.includes(sub.style as CaptionStyle) ? (sub.style as CaptionStyle) : DEFAULT_SETTINGS.subtitle.style;
  // Animated subtitles are the bold "pop" lines; switched off, a pop style becomes plain lines.
  if (given && !enhance.animatedCaptions && style === "pop") style = "clean";
  if (given && enhance.animatedCaptions && enhance.subtitles) style = "pop";
  const mu = (o.music && typeof o.music === "object" ? o.music : null) as Record<string, unknown> | null;
  const musicId = mu && typeof mu.mediaId === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(mu.mediaId) ? mu.mediaId : null;
  const vol = Number(mu?.volume);
  return {
    target: num(o.target, TARGET_MIN, TARGET_MAX, DEFAULT_TARGET),
    minSec,
    maxSec: Math.min(CLIP_MAX_SEC, maxSec),
    platforms: platforms.length ? [...new Set(platforms)] : DEFAULT_SETTINGS.platforms,
    aspect: aspectOf(o.aspect),
    subtitle: {
      style,
      pos: POSITIONS.includes(sub.pos as CaptionPos) ? (sub.pos as CaptionPos) : DEFAULT_SETTINGS.subtitle.pos,
      burn: given || mode !== "ai" ? enhance.subtitles : burnWas,
    },
    language: typeof o.language === "string" ? o.language.trim().slice(0, 12) : "",
    mode,
    enhance,
    raw,
    output,
    split: splitOf(o.split),
    brandText: enhance.branding && typeof o.brandText === "string" ? o.brandText.replace(/\s+/g, " ").trim().slice(0, 40) : "",
    music: enhance.music && musicId ? { mediaId: musicId, volume: Number.isFinite(vol) ? Math.min(0.6, Math.max(0.05, Math.round(vol * 100) / 100)) : 0.18 } : null,
  };
}

/** R1361: a clip's subtitle plan. `cues` (seconds from the clip start) only once the creator edited the lines by hand. */
export interface SubtitlePlan {
  style: CaptionStyle;
  pos: CaptionPos;
  burn: boolean;
  cues?: { start: number; end: number; text: string }[];
}
export const SUBTITLE_CUES_MAX = 400;

/**
 * Stored or posted subtitle JSON -> a plan; hand-edited cues are cleaned, ordered and kept inside [0, length].
 * No line left (all removed, or all cut away by a trim) means no own lines: the plan has no `cues` and the transcript's
 * lines are used again. The clip view cannot tell an empty own list from none, so the editor showed the transcript's
 * lines for a clip that then rendered with no subtitles (R1366). No subtitles at all is `burn: false`.
 */
export function subtitleOf(input: unknown, length = CLIP_MAX_SEC): SubtitlePlan {
  const base = settingsOf({ subtitle: input }).subtitle;
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (!Array.isArray(o.cues)) return base;
  const L = Math.max(0, length);
  const cues = o.cues
    .slice(0, SUBTITLE_CUES_MAX)
    .map((c) => {
      const r = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
      const start = Math.max(0, Math.min(L, Number(r.start)));
      const end = Math.max(0, Math.min(L, Number(r.end)));
      const text = String(r.text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
      return { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text };
    })
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && c.text)
    .sort((x, y) => x.start - y.start);
  return cues.length ? { ...base, cues } : base;
}

export function parseSettings(raw: string | null | undefined): ClipSettings {
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return settingsOf(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** R1508: a source shorter than one Short, said with its own length; it is never stretched to make a clip. */
export const shortSourceLine = (sec: number) =>
  `That video is ${Math.max(1, Math.floor(sec))} seconds long, under the ${SHORT_MIN_SEC} seconds a clip here needs: it is already a short. Post it as it is.`;

/** Why a source cannot be clipped, or null. The same words the upload step shows before any work starts. */
/** R1590: a split or manual video only needs room for two of the shortest parts. */
export const SPLIT_SOURCE_MIN_SEC = 10;

export function sourceProblem(m: { duration?: number | null; sizeBytes?: number | bigint | null; size?: number | null; mimeType?: string | null; status?: string | null }, mode: "ai" | "split" | "manual" = "ai"): string | null {
  if (m.mimeType && !m.mimeType.startsWith("video/")) return "The Clipper needs a video. Pick a video file.";
  // R1366: "processing" is a file that is fully stored while the server probe runs. The probe can also put a ready row back to
  // "processing" for a moment, right when the screen creates the job after an upload, so only uploading and failed are refused.
  if (m.status && m.status !== "ready" && m.status !== "uploaded" && m.status !== "processing") return "That video is still uploading or failed. Wait for it to finish, or pick another.";
  const bytes = Number(m.sizeBytes ?? m.size ?? 0);
  if (bytes > MAX_SOURCE_BYTES) return `That file is over ${MAX_SOURCE_BYTES / 1024 ** 3} GB. The Clipper takes up to ${MAX_SOURCE_BYTES / 1024 ** 3} GB for now.`;
  const d = m.duration;
  if (typeof d === "number" && d > MAX_SOURCE_SEC) return `That video is over ${MAX_SOURCE_SEC / 3600} hours. The Clipper takes up to ${MAX_SOURCE_SEC / 3600} hours for now.`;
  if (typeof d === "number" && d > 0 && d < (mode === "ai" ? MIN_SOURCE_SEC : SPLIT_SOURCE_MIN_SEC)) return mode === "ai" ? shortSourceLine(d) : `That video is ${Math.max(1, Math.floor(d))} seconds long, too short to split into parts.`;
  return null;
}

/* ------------------------------------------------------------------ state machine */

export type JobEvent = "start" | "transcribed" | "detected" | "parted" | "render" | "rendered" | "reviewed" | "fail" | "cancel" | "retry";

/** The job's next (status, stage) for an event, or null when the event is not allowed from where the job is. */
export function nextState(cur: { status: string; stage: string }, event: JobEvent): { status: JobStatus; stage: Stage } | null {
  const status = cur.status as JobStatus;
  const stage = cur.stage as Stage;
  if (status === "cancelled") return null;
  // R1511: only the fetch moves a job out of "fetch"; the tab neither starts nor reports on it.
  if (stage === FETCH_STAGE && event !== "fail" && event !== "retry" && event !== "cancel") return null;
  switch (event) {
    case "start":
      // A second "start" on a running job is a no-op (same state); moveJob leaves progress and error alone for it.
      return status === "queued" || (status === "failed" && stage !== "done") ? { status: "running", stage: stage === "done" ? "review" : stage } : status === "running" ? { status, stage } : null;
    case "transcribed":
      return status === "running" && stage === "transcribe" ? { status: "running", stage: "detect" } : null;
    case "detected":
      return status === "running" && stage === "detect" ? { status: "ready", stage: "review" } : null;
    case "parted":
      // R1590: a split or hand-set job made its parts itself: straight from listening (or from no listening at all) to review.
      return status === "running" && (stage === "transcribe" || stage === "detect") ? { status: "ready", stage: "review" } : null;
    case "render":
      // R1361: detection done and a server renderer is here: the top moments render before review.
      return status === "running" && stage === "detect" ? { status: "running", stage: "render" } : null;
    case "rendered":
      return status === "running" && stage === "render" ? { status: "ready", stage: "review" } : null;
    case "reviewed":
      return status === "ready" && stage === "review" ? { status: "ready", stage: "done" } : null;
    case "fail":
      return status === "running" || status === "queued" ? { status: "failed", stage } : null;
    case "retry":
      return status === "failed" ? { status: "queued", stage } : null;
    case "cancel":
      return status === "queued" || status === "running" || status === "failed" ? { status: "cancelled", stage } : null;
  }
}

export const isActive = (status: string) => status === "queued" || status === "running";
export const isStalled = (j: { status: string; heartbeatAt: Date | string | null; updatedAt: Date | string }, now: number = Date.now()) => {
  if (j.status !== "running") return false;
  const last = j.heartbeatAt ? new Date(j.heartbeatAt).getTime() : new Date(j.updatedAt).getTime();
  return now - last > STALL_MS;
};

/** Overall progress 0..1 across the stages, for one bar. */
export function overallProgress(stage: string, progress: number): number {
  if (stage === FETCH_STAGE) return 0;
  const i = Math.max(0, STAGES.indexOf(stage as (typeof STAGES)[number]));
  const weights = [0.7, 0.1, 0.15, 0.05, 0];
  const before = weights.slice(0, i).reduce((a, b) => a + b, 0);
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return Math.min(1, Math.round((before + weights[i] * p) * 1000) / 1000);
}

/** What the screen says for a job's state. */
export function stageWords(j: { status: string; stage: string; error?: string | null; progress?: number }): string {
  if (j.status === "cancelled") return "Cancelled";
  if (j.status === "failed") return j.error ? `Stopped: ${j.error}` : "Stopped";
  if (j.stage === FETCH_STAGE) return j.status === "queued" ? "Waiting for the server to fetch the video" : (j.progress ?? 0) > 0 ? "Fetching the video from YouTube" : "Asking YouTube for the video";
  if (j.status === "queued") return "Waiting to start";
  if (j.status === "ready") return j.stage === "done" ? "Clips reviewed" : "Moments found, ready to review";
  return j.stage === "transcribe" ? "Listening to the video" : j.stage === "detect" ? "Finding the moments" : j.stage === "render" ? "Making the clips" : "Working";
}

export interface ClipCounts {
  candidates: number;
  clips: number;
  rendered: number;
  rendering: number;
  failed: number;
  pending: number;
}

/** R1361: the job's phase from its row, its source upload and its clips' real render states. */
export function phaseOf(j: { status: string; stage: string; progress?: number }, c: Pick<ClipCounts, "rendering" | "pending"> & { uploading?: number }, sourceUploading = false): JobPhase {
  if (j.status === "cancelled") return "cancelled";
  if (j.status === "failed") return "failed";
  if (j.status === "ready") return "ready";
  if (j.stage === FETCH_STAGE) return "fetching";
  if (sourceUploading) return "uploading";
  if (j.status === "queued") return "analysing";
  if (j.stage === "transcribe") return "transcribing";
  if (j.stage === "detect") return (j.progress ?? 0) >= 0.5 ? "ranking" : "detecting";
  if (j.stage === "render") return c.uploading && c.uploading >= c.rendering + c.pending ? "uploading_clips" : "rendering";
  return "ready";
}
