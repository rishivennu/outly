import { INPUT_FORMAT, isUrl, protocolsFor } from "../clipper/render-core";
import type { InputFormat } from "./export-core";

/**
 * R1564: the Editor's working copies of a library file, as pure numbers and ffmpeg arguments (lib/editor/media.ts
 * runs them).
 *
 * PROXY     an MP4 for the preview: H.264, the short side at most 720 (never larger than the source), a keyframe
 *           every second so a scrub lands fast, AAC sound when the source has sound. The timeline still measures
 *           the ORIGINAL: the proxy has the same length and the same frame times, only fewer pixels.
 * STRIP     one JPEG sheet of small frames for the timeline. Frame i (from 0) shows the file about i x `every`
 *           seconds in. It sits in column i % cols, row floor(i / cols); every frame is w x h pixels, so its top
 *           left corner is (col x w, row x h). At most STRIP_FRAMES_MAX frames, so `every` grows with the length.
 * WAVEFORM  JSON { rate, peaks }: `rate` peaks a second (WAVE_RATE), each the loudest sample of its slice of the
 *           mono mix, 0 (silence) to 255 (full scale).
 */

export const PROXY_SHORT = 720;
export const PROXY_CRF = 26;
export const STRIP_W = 160;
export const STRIP_COLS = 10;
export const STRIP_FRAMES_MAX = 120;
export const WAVE_RATE = 100;
/** The sound is read at this rate for the peaks: 80 samples a peak. */
export const WAVE_SAMPLE_RATE = 8000;
export const PROXY_ATTEMPTS_MAX = 3;
export const PROXY_STALL_MS = 3 * 60_000;

export type StripInfo = { cols: number; rows: number; frames: number; every: number; w: number; h: number };
export type MediaInfo = {
  kind: "video" | "image" | "audio";
  /** As shown: after the file's own rotation. */
  width: number | null;
  height: number | null;
  /** Seconds. */
  duration: number | null;
  fps: number | null;
  /** Degrees the file says it is turned by (0, 90, 180, 270). `width` and `height` already account for it. */
  rotation: number;
  hasAudio: boolean;
  hasAlpha?: boolean;
  strip: StripInfo | null;
};

export const kindOfMime = (mime: string): MediaInfo["kind"] => (mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : "video");

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));

/** The proxy's frame: the short side PROXY_SHORT at most, never more than the source, both sides even. */
export function proxySize(width: number, height: number): { width: number; height: number } {
  const short = Math.min(width, height);
  const k = Math.min(1, PROXY_SHORT / Math.max(1, short));
  return { width: even(width * k), height: even(height * k) };
}

/** How the sheet of frames is laid out for a file of this length and shape. */
export function stripLayout(durationSec: number, width: number, height: number): StripInfo {
  const d = Math.max(0.04, durationSec);
  const every = Math.max(1, Math.ceil((d / STRIP_FRAMES_MAX) * 100) / 100);
  const frames = Math.max(1, Math.min(STRIP_FRAMES_MAX, Math.ceil(d / every)));
  const cols = Math.min(frames, STRIP_COLS);
  return { cols, rows: Math.ceil(frames / cols), frames, every, w: STRIP_W, h: even((STRIP_W * height) / Math.max(1, width)) };
}

/** Where frame `i` sits on the sheet, in pixels. */
export const stripCell = (s: StripInfo, i: number) => ({ x: (i % s.cols) * s.w, y: Math.floor(i / s.cols) * s.h, w: s.w, h: s.h });
/** The frame that shows the file at `sec`. */
export const stripFrameAt = (s: StripInfo, sec: number) => Math.min(s.frames - 1, Math.max(0, Math.round(sec / s.every)));

const head = ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-nostats"];
const open = (input: string, format: InputFormat) => ["-protocol_whitelist", protocolsFor(input), ...(isUrl(input) ? ["-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []), "-f", format, "-i", input];

export const mediaProbeArgs = (input: string, format: InputFormat) => [
  "-v", "error", "-protocol_whitelist", protocolsFor(input), "-f", format, ...(isUrl(input) ? ["-rw_timeout", "30000000"] : []),
  "-show_entries", "stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration,start_time:stream_tags=rotate:stream_side_data=rotation:format=duration,size,format_name", "-of", "json", input,
];

type ProbeStream = { codec_type?: string; tags?: { rotate?: string }; side_data_list?: { rotation?: number | string }[] };
/** The turn a video file asks for, as 0, 90, 180 or 270 degrees clockwise. */
export function rotationOf(j: { streams?: unknown[] }): number {
  const v = (j.streams as ProbeStream[] | undefined)?.find((s) => s.codec_type === "video");
  if (!v) return 0;
  const side = v.side_data_list?.map((d) => Number(d.rotation)).find((n) => Number.isFinite(n) && n !== 0);
  /* The display matrix turns counter-clockwise, the old `rotate` tag clockwise. */
  const deg = side !== undefined ? -side : Number(v.tags?.rotate ?? 0);
  const r = ((Math.round((Number.isFinite(deg) ? deg : 0) / 90) * 90) % 360 + 360) % 360;
  return r;
}

/** The proxy: `-progress pipe:1` so the caller can show how far it is. */
export function proxyArgs(input: string, format: InputFormat, out: string, o: { width: number; height: number; hasAudio: boolean }): string[] {
  const s = proxySize(o.width, o.height);
  return [
    ...head, "-progress", "pipe:1", ...open(input, format), "-map", "0:v:0", ...(o.hasAudio ? ["-map", "0:a:0"] : ["-an"]),
    "-vf", `scale=${s.width}:${s.height}:flags=bilinear,setsar=1,format=yuv420p`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", String(PROXY_CRF), "-profile:v", "main", "-force_key_frames", "expr:gte(t,n_forced*1)", "-sc_threshold", "0",
    ...(o.hasAudio ? ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"] : []),
    "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn", "-movflags", "+faststart", "-f", "mp4", out,
  ];
}

/** The sheet of frames, read from the proxy (a local MP4 this code just made). */
export function stripArgs(proxy: string, out: string, s: StripInfo): string[] {
  return [...head, ...open(proxy, INPUT_FORMAT), "-an", "-vf", `fps=1/${s.every},scale=${s.w}:${s.h}:flags=bilinear,tile=${s.cols}x${s.rows}`, "-frames:v", "1", "-q:v", "5", "-f", "image2", out];
}

/** The sound as raw 16-bit mono samples in a file, for `peaksOf`. */
export function waveArgs(input: string, format: InputFormat, out: string): string[] {
  return [...head, ...open(input, format), "-vn", "-map", "0:a:0", "-ac", "1", "-ar", String(WAVE_SAMPLE_RATE), "-c:a", "pcm_s16le", "-f", "s16le", out];
}

/**
 * Peaks from raw 16-bit little-endian mono samples. Feed it the file in pieces of any size; it carries the odd byte and
 * the part of a slice a piece ends inside.
 */
export function peakReader(perPeak = WAVE_SAMPLE_RATE / WAVE_RATE) {
  const peaks: number[] = [];
  let carry: number | null = null;
  let max = 0;
  let n = 0;
  const sample = (lo: number, hi: number) => {
    const v = (hi << 8) | lo;
    const s = Math.abs(v >= 0x8000 ? v - 0x10000 : v);
    if (s > max) max = s;
    if (++n >= perPeak) {
      peaks.push(Math.min(255, Math.round((max / 32768) * 255)));
      max = 0;
      n = 0;
    }
  };
  return {
    push(chunk: Uint8Array) {
      let i = 0;
      if (carry !== null && chunk.length) {
        sample(carry, chunk[0]!);
        carry = null;
        i = 1;
      }
      for (; i + 1 < chunk.length; i += 2) sample(chunk[i]!, chunk[i + 1]!);
      if (i < chunk.length) carry = chunk[i]!;
    },
    end(): number[] {
      if (n > 0) peaks.push(Math.min(255, Math.round((max / 32768) * 255)));
      return peaks;
    },
  };
}

export const proxyKeys = (ownerId: string, mediaId: string) => ({ proxy: `editor/proxy/${ownerId}/${mediaId}.mp4`, strip: `editor/strip/${ownerId}/${mediaId}.jpg`, wave: `editor/wave/${ownerId}/${mediaId}.json` });

/** What GET /api/editor/media/[id] answers. */
export type EditorMediaView = {
  id: string;
  kind: MediaInfo["kind"];
  width: number | null;
  height: number | null;
  duration: number | null;
  fps: number | null;
  rotation: number;
  hasAudio: boolean;
  /** The original file. */
  url: string | null;
  /** The light copy for the preview; null until it is ready (and for photos and sound, which need none). */
  proxyUrl: string | null;
  stripUrl: string | null;
  strip: StripInfo | null;
  waveformUrl: string | null;
  /** none (the server makes no working copies here) | queued | running | ready | failed. */
  status: "none" | "queued" | "running" | "ready" | "failed";
  error: string | null;
};
