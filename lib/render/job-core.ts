import { US, type Clip, type ExportP, type ProjectDoc } from "@/lib/editor/doc-core";
import { AUDIO_KBPS, estimateBytes, type Codec, type Quality } from "@/lib/editor/export-core";
import { RATE } from "./mix-core";
import type { Lag, RenderMode } from "./modes-core";

/**
 * R1581: one export made on the device, as the page hands it to the render worker, and the messages between them.
 * Plain data only (it crosses postMessage), so both sides and the tests share it.
 */

export type MediaRef = {
  id: string;
  kind: "video" | "image" | "audio";
  /** A link the worker can read with CORS (the signed link, not the preview path). */
  url: string;
  name: string;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
};

export type RenderSpec = {
  doc: ProjectDoc;
  width: number;
  height: number;
  fps: number;
  frames: number;
  codec: Codec;
  quality: Quality;
  videoBps: number;
  audioBps: number;
  /** Ask the encoder for its hardware path (it may still use software; nothing here claims it did). */
  hw: boolean;
  /** Has a sound track: AAC when the browser makes it. */
  audio: boolean;
  media: Record<string, MediaRef>;
  /** The file's name in the device's private storage. */
  file: string;
  /** R1584: how hard the device works (lib/render/modes-core); Balanced when missing. */
  mode?: RenderMode;
};

/** R1584: one exact frame to ask the encoder about before offering it. */
export type CheckItem = { key: string; codec: Codec; width: number; height: number; fps: number; bitrate: number };

/** Text clips drawn on the page (an SVG needs the page), handed over as pictures by clip id. */
export type TextPics = Record<string, ImageBitmap>;

/** R1590: a source the Clipper's split reads: a signed link (renewed through "relink" by id) or the creator's own file. */
export type SplitSource = { kind: "url"; id: string; url: string } | { kind: "blob"; blob: Blob };

/** R1590: what one quick read of the source found: for smart split points, and to know if a part can be copied. */
export type ScanResult = {
  duration: number;
  width: number;
  height: number;
  /** Codec names (mediabunny's), or null with no such track. */
  video: string | null;
  audio: string | null;
  /** The tracks can go into an MP4 as they are, with no new encode. */
  copyable: boolean;
  /** Key frame times in seconds, in order; null when they couldn't be read. */
  keyframes: number[] | null;
  /** Loudness peaks (0..1), `hz` a second; null when not asked for or there is no sound. */
  levels: Float32Array | null;
  hz: number;
};

/** R1590: one part of the source made as its own MP4, copied from the original or encoded again at `video`. */
export type SplitSpec = {
  /** Its name in private storage. */
  file: string;
  src: SplitSource;
  start: number;
  end: number;
  /** Copy the original's packets: both cuts sit on key frames and nothing changes in the picture. */
  copy: boolean;
  /** The encoded size (even numbers) when the part is encoded again; null with `copy`. */
  video: { width: number; height: number; hw: boolean } | null;
  audioBps: number;
};

export type ToWorker =
  | { type: "probe" }
  /** R1590: read a source's key frames (and, when `levels`, its loudness) without decoding the picture. */
  | { type: "scan"; id: string; src: SplitSource; hz: number; levels: boolean }
  | { type: "scan-cancel"; id: string }
  /** R1590: make one part (a straight copy where it can be, else a frame-exact encode). Stopped with "cancel". */
  | { type: "split"; spec: SplitSpec }
  | { type: "bench" }
  /** R1582: `stills` are ready pictures for image files by media id (the Clipper's caption lines), used instead of fetching them. */
  | { type: "render"; spec: RenderSpec; texts: TextPics; stills?: TextPics }
  | { type: "cancel" }
  /** R1584: the encoder's own answer for exact frames (a project's shape and frames a second), by key. */
  | { type: "check"; id: number; items: CheckItem[] }
  /** R1584: how busy the page is, so the render rests more or less between frames. */
  | { type: "lag"; level: Lag }
  | { type: "sweep"; keep?: string }
  /** The person is done with a finished file: it leaves private storage now, not a day later. */
  | { type: "remove"; file: string }
  /** A fresh signed link for a file, when the worker asked for one. */
  | { type: "link"; id: string; url: string };

export type Stage = "preparing" | "rendering" | "finishing";
export const STAGE_TEXT: Record<Stage, string> = { preparing: "Getting the files ready", rendering: "Making the video", finishing: "Finishing the file" };

export type Probe = {
  webcodecs: boolean;
  offscreen: boolean;
  canvasFilter: boolean;
  opfs: boolean;
  encode: Record<Codec, Partial<Record<ExportP, { ok: boolean; hw: boolean }>>>;
  decode: { h264: boolean; h265: boolean; vp9: boolean; av1: boolean };
  audio: { aac: boolean; opus: boolean };
};

export type FromWorker =
  | { type: "probe"; probe: Probe }
  | { type: "bench"; fps: number | null }
  /** `rate` (R1584): frames a second over the last few seconds, once there is enough to tell. */
  /** `again` (R1584): the encoder stopped part-way and the render started over, a steadier way. */
  | { type: "progress"; stage: Stage; done: number; frames: number; rate?: number | null; again?: boolean }
  /** `workMs` (R1584): `ms` without the rests a mode took, so a gentle mode doesn't teach the device it is slow. */
  | { type: "done"; file: string; bytes: number; ms: number; frames: number; buffer?: ArrayBuffer; workMs?: number }
  | { type: "check"; id: number; answers: Record<string, { ok: boolean; hw: boolean }> }
  /**
   * `detail` is the raw reason behind a generic message, for the console only (R1582 QA: a split render stopped once with none).
   * `code` (R1584): "encoder" when the encoder refused this exact frame, "unexpected" when it stopped for no known reason.
   */
  | { type: "error"; message: string; detail?: string; code?: "encoder" | "unexpected" }
  | { type: "canceled" }
  /** R1590: the scan's answer (null and a reason when it failed), and how far it got meanwhile. */
  | { type: "scan"; id: string; result: ScanResult | null; message?: string }
  | { type: "scan-progress"; id: string; p: number }
  | { type: "split-progress"; file: string; p: number }
  | { type: "split-done"; file: string; bytes: number; ms: number; copied: boolean; width: number; height: number; buffer?: ArrayBuffer }
  /** The file's signed link ran out mid-render: the page answers with "link". */
  | { type: "relink"; id: string };

/**
 * R1584: the browser's own encoder or decoder gave up part-way. It names the error OperationError ("Encoding error.")
 * or EncodingError; seen once in about 50 exports on a busy desktop, at frame 288 of 300, with nothing wrong in the
 * project. The worker starts that render over, once, asking for the software encoder. Anything else is not retried.
 */
export const encoderTripped = (name: unknown): boolean => name === "OperationError" || name === "EncodingError";

/** The server's frame count: the first frame at or after the end (export-core planExport). */
export const frameCount = (durationUs: number, fps: number) => Math.ceil((durationUs * fps) / US - 1e-9);
/** Frame n sits at n / fps. */
export const frameUs = (n: number, fps: number) => Math.round((n * US) / fps);

/** Video bits a second, from the same guide that gives the size the export window shows. */
export function videoBitrate(s: { p: ExportP; codec: Codec; quality: Quality }, fps: number): number {
  return Math.max(250_000, Math.round(estimateBytes(s, fps, US) * 8 - AUDIO_KBPS * 1000));
}
export const AUDIO_BPS = AUDIO_KBPS * 1000;

/** mediabunny's names for the codecs. */
export const MB_CODEC: Record<Codec, "avc" | "hevc"> = { h264: "avc", h265: "hevc" };

/** The most packets each track writes, for a file that keeps its index at the start (one AAC packet is 1024 samples). */
export function packetCounts(frames: number, fps: number): { video: number; audio: number } {
  return { video: frames + 2, audio: Math.ceil(((frames / fps) * RATE) / 1024) + 64 };
}

/** How sharp a text clip's picture is drawn: the export's scale times its largest size, in whole steps (as the preview). */
export function textScale(c: Pick<Clip, "transform" | "keys">, k: number): number {
  let s = c.transform?.scale ?? 1;
  for (const key of c.keys ?? []) if (typeof key.scale === "number") s = Math.max(s, key.scale);
  return Math.round(k * Math.min(4, Math.max(1, Math.ceil(s - 0.05))) * 1000) / 1000;
}

/** The files the picture or the sound uses (hidden tracks show nothing; muted ones are still in the picture). */
export function usedMedia(doc: ProjectDoc): string[] {
  const ids = new Set<string>();
  for (const t of doc.tracks)
    for (const c of t.clips) {
      if (!c.mediaId) continue;
      if (c.kind === "audio" && t.muted) continue;
      if ((c.kind === "image" || c.kind === "video") && t.hidden && t.muted) continue;
      ids.add(c.mediaId);
    }
  return [...ids];
}

/** A name for the file in private storage: the project's, made safe, and the time, so two exports never meet. */
export function renderFileName(project: string, p: number, now: number): string {
  const base = project.normalize("NFKD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "video";
  return `${base}-${p}p-${now.toString(36)}.mp4`;
}

/** Files older than this are removed from the device's private storage when the next render starts or one is saved. */
export const KEEP_MS = 24 * 3600_000;
