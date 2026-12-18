import type { Cue } from "../captions/cues";
import { clampSize } from "../captions/size";
import { normalizeShots, outSize, SPLIT_Y, SPLIT_ZOOM, splitStacked, type Aspect, type Layout, type Shot } from "./reframe-core";
import type { SubtitlePlan } from "./settings-core";

/**
 * R1361: the server render, pure. Builds the ffmpeg argument list and filter graph for one clip from what ffprobe said
 * about the source, the range, the aspect, the shots (one framing per stretch) and the subtitles; parses ffmpeg's
 * progress and ffprobe's answers; judges the output. Nothing here runs a process (render.ts does), so every rule is
 * a unit test. Only options and filters that exist in ffmpeg 5.1 (Debian bookworm, production) are used.
 */

export interface SourceInfo {
  width: number;
  height: number;
  /** Frames per second as ffprobe gave it ("25/1", "30000/1001") or a number. */
  fps: string | number;
  hasAudio: boolean;
  duration: number | null;
}

/** R1508: the H.264 encoders a render may use. libx264 is the CPU one; the other two need a GPU (lib/clipper/encoder.ts). */
export const ENCODERS = ["libx264", "h264_nvenc", "h264_qsv"] as const;
export type Encoder = (typeof ENCODERS)[number];
export const X264_PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"] as const;

export interface EncodeOptions {
  /** Long side of the output (env CLIPPER_OUT_LONG). */
  long: number;
  /** libx264 preset (env CLIPPER_X264_PRESET). */
  preset: string;
  /** libx264 constant quality (env CLIPPER_X264_CRF); a GPU encoder takes the nearest quality of its own. */
  crf: number;
  threads: number;
  /** Peak video bitrate in kbit/s at 1080x1920; scaled down with the pixel count. */
  maxrateK: number;
  /** env CLIPPER_ENCODER, as lib/clipper/encoder.ts found it on this machine. */
  encoder: Encoder;
}

// R1361 bench (30 s clip, blur + subtitles, the heaviest graph): 720x1280 at 1 thread peaks at 241 MiB and costs
// 0.62-0.95 CPU-s per clip second (2 threads: 269 MiB, 0.87); 1080x1920 peaks at 335 MiB (2 threads 393), too much
// beside a 320 MB Node heap in 512 MB. One thread spends the least CPU on a 0.5 CPU share.
// R1508 bench (50 s of a 1080p talk to 1080x1920, 1 thread, SSIM against x264 slow crf 16): veryfast crf 22 took
// 44.5 CPU-s, 19.7 MB, SSIM 0.9902; superfast crf 24 took 29.5 CPU-s (34% less, 44% less wall), 23.9 MB, SSIM 0.9901
// (the same picture). ultrafast was 0.984 at 36 MB, faster 70 CPU-s for nothing seen, 2 threads 32% more CPU in total.
// Production renders on 1 CPU, where encoding was 1.4 to 1.6 s per clip second: superfast is the cheapest equal look.
export const ENCODE_DEFAULTS: EncodeOptions = { long: 1280, preset: "superfast", crf: 24, threads: 1, maxrateK: 6000, encoder: "libx264" };

/**
 * R1508: the video codec arguments for one encoder at the same target: a constant quality near `crf`, the same peak
 * bitrate and keyframe spacing, High profile, 4:2:0. NVENC "cq" and QSV "global_quality" sit a step or two above an
 * x264 crf for the same look (QSV measured SSIM 0.986 at 12.7 MB on an Intel iGPU, 6 s for the 50 s bench clip).
 */
export function videoCodecArgs(enc: Pick<EncodeOptions, "encoder" | "preset" | "crf" | "threads">, maxrateK: number, gop: number): string[] {
  const rate = ["-maxrate", `${maxrateK}k`, "-bufsize", `${maxrateK * 2}k`];
  const tail = ["-pix_fmt", "yuv420p", "-profile:v", "high", "-g", String(gop)];
  if (enc.encoder === "h264_nvenc") return ["-c:v", "h264_nvenc", "-preset", "p4", "-tune", "hq", "-rc", "vbr", "-cq", String(enc.crf + 1), "-b:v", "0", ...rate, ...tail];
  if (enc.encoder === "h264_qsv") return ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", String(enc.crf + 1), ...rate, ...tail];
  return ["-c:v", "libx264", "-preset", enc.preset, "-crf", String(enc.crf), ...rate, ...tail, "-threads", String(Math.max(1, enc.threads))];
}

export interface RenderSpec {
  input: string;
  output: string;
  src: SourceInfo;
  /** Seconds in the source. */
  start: number;
  end: number;
  aspect: Aspect;
  shots: Shot[];
  /** Path of the .ass file to burn (relative to ffmpeg's working folder), or null for no subtitles. */
  ass: string | null;
  /** Folder with the subtitle fonts (relative to ffmpeg's working folder). */
  fontsDir: string;
  encode?: Partial<EncodeOptions>;
}

export interface RenderPlan {
  args: string[];
  graph: string;
  width: number;
  height: number;
  fps: string;
  duration: number;
  encoder: Encoder;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const evenDown = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const r3 = (n: number) => Math.round(n * 1000) / 1000;
export const isUrl = (s: string) => /^https?:\/\//i.test(s);
/** The only protocols an input may use (ffmpeg 5.1 option, applies to the input it precedes). */
export const PROTOCOLS = "file,http,https,tcp,tls,crypto";
/** The protocols for one input: a URL gets only the network ones and a path only `file`, so nothing a URL lists can open a local file. */
export const protocolsFor = (input: string) => (isUrl(input) ? "http,https,tcp,tls,crypto" : "file");
/** Sources are MP4 or MOV only. Naming the demuxer stops ffmpeg sniffing a renamed playlist (HLS, concat) and opening what it lists. */
export const INPUT_FORMAT = "mov";

/** "30000/1001" | 25 -> frames per second as a number (0 when unknown). */
export function fpsNumber(f: string | number): number {
  if (typeof f === "number") return Number.isFinite(f) && f > 0 ? f : 0;
  const [a, b] = String(f).split("/").map(Number);
  const v = b ? a / b : a;
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Constant 30 fps, or the source's own rate when it is lower (kept exact, e.g. "25/1", "24000/1001"). */
export function outFps(f: string | number): string {
  const v = fpsNumber(f);
  if (!v || v >= 30 || v > 120) return "30";
  if (typeof f === "string" && /^\d+\/\d+$/.test(f)) return f;
  return String(r3(v));
}

/** A crop window of the output's shape inside a w x h source, centred on (x, y) as fractions; even pixels, never outside. */
export function cropWindow(w: number, h: number, outW: number, outH: number, x: number, y: number, zoom = 1): { cw: number; ch: number; cx: number; cy: number } {
  const target = outW / outH;
  let cw: number;
  let ch: number;
  if (w / h > target) {
    ch = evenDown(h * zoom);
    cw = evenDown(Math.min(w, ch * target));
  } else {
    cw = evenDown(w * zoom);
    ch = evenDown(Math.min(h, cw / target));
  }
  const cx = evenDown(clamp((w - cw) * clamp(x, 0, 1), 0, w - cw));
  const cy = evenDown(clamp((h - ch) * clamp(y, 0, 1), 0, h - ch));
  return { cw, ch, cx, cy };
}

/** Same shape (within 1%): nothing to crop or pad, the picture is only scaled. */
export const sameShape = (w: number, h: number, outW: number, outH: number) => Math.abs(w / h - outW / outH) / (outW / outH) < 0.01;

/** One stretch's framing: filters from [inp] to [out]. */
export function layoutGraph(inp: string, out: string, layout: Layout, w: number, h: number, W: number, H: number, tag: string): string {
  if (sameShape(w, h, W, H)) return `[${inp}]scale=${W}:${H}:flags=bicubic,setsar=1[${out}]`;
  if (layout.kind === "crop") {
    const c = cropWindow(w, h, W, H, layout.x, layout.y);
    return `[${inp}]crop=${c.cw}:${c.ch}:${c.cx}:${c.cy},scale=${W}:${H}:flags=bicubic,setsar=1[${out}]`;
  }
  if (layout.kind === "blur") {
    // The backdrop is blurred at a quarter size (cheap on 0.5 CPU) and darkened so the picture in front reads.
    const bw = even(W / 4);
    const bh = even(H / 4);
    return [
      `[${inp}]split=2[${tag}b][${tag}f]`,
      `[${tag}b]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=luma_radius=10:luma_power=2:chroma_radius=5:chroma_power=2,eq=brightness=-0.12:saturation=0.85,scale=${W}:${H},setsar=1[${tag}bg]`,
      `[${tag}f]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[${tag}fg]`,
      `[${tag}bg][${tag}fg]overlay=(W-w)/2:(H-h)/2:shortest=1[${out}]`,
    ].join(";");
  }
  // Split: two speaker crops, stacked for tall and square frames, side by side for wide ones.
  const stacked = splitStacked(W, H);
  const PW = stacked ? W : evenDown(W / 2);
  const PH = stacked ? evenDown(H / 2) : H;
  const a = cropWindow(w, h, PW, PH, layout.a, SPLIT_Y, SPLIT_ZOOM);
  const b = cropWindow(w, h, PW, PH, layout.b, SPLIT_Y, SPLIT_ZOOM);
  // The window's x is its left edge: centre it on the speaker.
  const left = (cx: number, cw: number, centre: number) => evenDown(clamp(w * clamp(centre, 0, 1) - cw / 2, 0, w - cw));
  return [
    `[${inp}]split=2[${tag}p][${tag}q]`,
    `[${tag}p]crop=${a.cw}:${a.ch}:${left(a.cx, a.cw, layout.a)}:${a.cy},scale=${PW}:${PH}:flags=bicubic,setsar=1[${tag}pa]`,
    `[${tag}q]crop=${b.cw}:${b.ch}:${left(b.cx, b.cw, layout.b)}:${b.cy},scale=${PW}:${PH}:flags=bicubic,setsar=1[${tag}pb]`,
    `[${tag}pa][${tag}pb]${stacked ? "vstack" : "hstack"}=inputs=2${stacked && PH * 2 !== H ? `,pad=${W}:${H}:0:0` : !stacked && PW * 2 !== W ? `,pad=${W}:${H}:0:0` : ""}[${out}]`,
  ].join(";");
}

/** Crop shots that differ only in where the window sits become one crop whose x and y move at the shot boundaries. */
function movingCrop(inp: string, out: string, shots: Shot[], w: number, h: number, W: number, H: number): string {
  const wins = shots.map((s) => {
    const l = s.layout as Extract<Layout, { kind: "crop" }>;
    return { to: s.to, ...cropWindow(w, h, W, H, l.x, l.y) };
  });
  const pick = (k: "cx" | "cy") => {
    let e = String(wins[wins.length - 1][k]);
    for (let i = wins.length - 2; i >= 0; i--) e = `if(lt(t,${r3(wins[i].to)}),${wins[i][k]},${e})`;
    return e;
  };
  return `[${inp}]crop=w=${wins[0].cw}:h=${wins[0].ch}:x='${pick("cx")}':y='${pick("cy")}',scale=${W}:${H}:flags=bicubic,setsar=1[${out}]`;
}

/** The whole video graph: constant frame rate, the shots' framings joined in order, subtitles, 4:2:0. */
export function videoGraph(spec: Pick<RenderSpec, "src" | "aspect" | "shots" | "ass" | "fontsDir">, W: number, H: number, fps: string, duration: number): string {
  const { width: w, height: h } = spec.src;
  const shots = normalizeShots(spec.shots, duration, { kind: "blur" });
  const parts: string[] = [`[0:v]setpts=PTS-STARTPTS,fps=${fps}[src]`];
  const allCrop = shots.every((s) => s.layout.kind === "crop");
  if (shots.length === 1) parts.push(layoutGraph("src", "lay", shots[0].layout, w, h, W, H, "s0"));
  else if (allCrop || sameShape(w, h, W, H)) parts.push(sameShape(w, h, W, H) ? layoutGraph("src", "lay", shots[0].layout, w, h, W, H, "s0") : movingCrop("src", "lay", shots, w, h, W, H));
  else {
    parts.push(`[src]split=${shots.length}${shots.map((_, i) => `[c${i}]`).join("")}`);
    shots.forEach((s, i) => {
      parts.push(`[c${i}]trim=start=${r3(s.from)}:end=${r3(s.to)},setpts=PTS-STARTPTS[t${i}]`);
      parts.push(layoutGraph(`t${i}`, `l${i}`, s.layout, w, h, W, H, `s${i}`));
    });
    parts.push(`${shots.map((_, i) => `[l${i}]`).join("")}concat=n=${shots.length}:v=1:a=0[lay]`);
  }
  const subs = spec.ass ? `ass=${spec.ass}:fontsdir=${spec.fontsDir},` : "";
  parts.push(`[lay]${subs}format=yuv420p[vout]`);
  return parts.join(";");
}

/** Every argument ffmpeg gets for one clip. Input seeking (-ss before -i) on a re-encode is frame accurate and keeps both streams starting at 0. */
export function renderArgs(spec: RenderSpec): RenderPlan {
  const enc = { ...ENCODE_DEFAULTS, ...spec.encode };
  const { w: W, h: H } = outSize(spec.aspect, enc.long);
  const start = Math.max(0, r3(spec.start));
  const duration = r3(spec.end - spec.start);
  const fps = outFps(spec.src.fps);
  const graph = videoGraph(spec, W, H, fps, duration);
  const audio = spec.src.hasAudio ? `;[0:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,apad[aout]` : "";
  const maxrate = Math.max(800, Math.round((enc.maxrateK * (W * H)) / (1080 * 1920)));
  const gop = Math.max(1, Math.round(fpsNumber(fps) * 2));
  const net = isUrl(spec.input) ? ["-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : [];
  // Defence in depth: whatever the input string says, ffmpeg opens only a file or plain/TLS HTTP for it.
  const args = [
    "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-nostats", "-progress", "pipe:1",
    "-filter_threads", String(Math.max(1, enc.threads)), "-filter_complex_threads", String(Math.max(1, enc.threads)),
    ...net, "-protocol_whitelist", protocolsFor(spec.input), "-ss", String(start), "-f", INPUT_FORMAT, "-i", spec.input,
    ...(spec.src.hasAudio ? [] : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]),
    "-filter_complex", graph + audio,
    "-map", "[vout]", "-map", spec.src.hasAudio ? "[aout]" : "1:a",
    "-t", String(duration),
    ...videoCodecArgs(enc, maxrate, gop),
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn", "-movflags", "+faststart",
    spec.output,
  ];
  return { args, graph: graph + audio, width: W, height: H, fps, duration, encoder: enc.encoder };
}

/**
 * The hard stop for one render of `duration` seconds. Measured (R1361): 720x1280 at 1 thread costs up to about
 * 0.95 CPU-seconds per clip second, so half a CPU needs about 2 s of wall time per clip second; the limit allows
 * four times that plus two minutes for the probe and a slow network read.
 */
export const renderTimeoutMs = (duration: number) => Math.round(120_000 + Math.max(1, duration) * 8_000);

/** Framing when auto-reframe is not available: the whole picture over a blurred copy, unless the shapes already match. */
export function fallbackShots(w: number, h: number, aspect: Aspect, duration: number): { shots: Shot[]; note: string } {
  const { w: W, h: H } = outSize(aspect);
  if (sameShape(w, h, W, H)) return { shots: [{ from: 0, to: duration, layout: { kind: "crop", x: 0.5, y: 0.5 } }], note: "The video already has this shape, so nothing was cropped." };
  return { shots: [{ from: 0, to: duration, layout: { kind: "blur" } }], note: "Auto framing was not available, so the whole picture sits over a blurred copy." };
}

/** What one successful auto-reframe found, stored with the clip (ClipEvent "reframe_shots"). Shot times are seconds from `start`. */
export interface ShotCache {
  src: string;
  aspect: string;
  start: number;
  end: number;
  shots: Shot[];
  note: string | null;
}

/** A trim this small keeps the framing found before: a fresh analysis would see the same faces, and on a busy server it can run out of time and fall back to the blurred whole picture. */
export const REUSE_EDGE_SEC = 2;

export function reusedShots(cache: ShotCache | null | undefined, now: { src: string; aspect: string; start: number; end: number }, edge = REUSE_EDGE_SEC): { shots: Shot[]; note: string | null } | null {
  if (!cache || cache.src !== now.src || cache.aspect !== now.aspect || !Array.isArray(cache.shots) || !cache.shots.length) return null;
  if (![cache.start, cache.end].every(Number.isFinite) || Math.abs(cache.start - now.start) > edge || Math.abs(cache.end - now.end) > edge) return null;
  const shift = cache.start - now.start;
  const moved = cache.shots.map((s) => ({ from: s.from + shift, to: s.to + shift, layout: s.layout }));
  return { shots: normalizeShots(moved, now.end - now.start, moved[0].layout), note: cache.note };
}

/** The frame for the thumbnail: about 1 s in, or a third of the way for very short clips. */
export const thumbAt = (duration: number) => r3(duration >= 3 ? 1 : Math.max(0, duration / 3));

export function thumbArgs(input: string, output: string, duration: number, aspect: Aspect): string[] {
  const { w, h } = outSize(aspect, 640);
  return ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-ss", String(thumbAt(duration)), "-protocol_whitelist", protocolsFor(input), "-f", INPUT_FORMAT, "-i", input, "-frames:v", "1", "-vf", `scale=${w}:${h}`, "-q:v", "3", output];
}

export const probeArgs = (input: string) => ["-v", "error", "-protocol_whitelist", protocolsFor(input), "-f", INPUT_FORMAT, ...(isUrl(input) ? ["-rw_timeout", "30000000"] : []), "-show_entries", "stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration,start_time:stream_tags=rotate:stream_side_data=rotation:format=duration,size,format_name", "-of", "json", input];

type ProbeJson = { streams?: Record<string, unknown>[]; format?: Record<string, unknown> };

/** ffprobe JSON -> what the render needs. A phone video stored sideways (rotation 90) is the other way up after ffmpeg's autorotate. */
export function sourceInfo(j: ProbeJson): SourceInfo | null {
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && Number(s.width) > 0 && Number(s.height) > 0);
  if (!v) return null;
  const side = (v.side_data_list as { rotation?: number }[] | undefined)?.find((d) => typeof d?.rotation === "number")?.rotation;
  const rot = Math.abs(Number(side ?? (v.tags as { rotate?: string } | undefined)?.rotate ?? 0)) % 180;
  const [w, h] = rot === 90 ? [Number(v.height), Number(v.width)] : [Number(v.width), Number(v.height)];
  const fps = typeof v.avg_frame_rate === "string" && fpsNumber(v.avg_frame_rate) > 0 ? v.avg_frame_rate : String(v.r_frame_rate ?? "30");
  const d = Number(j.format?.duration ?? v.duration);
  return { width: w, height: h, fps, hasAudio: streams.some((s) => s.codec_type === "audio"), duration: Number.isFinite(d) && d > 0 ? d : null };
}

/** Seconds done from one chunk of `-progress` output (the last out_time_us / out_time_ms in it), or null. */
export function progressSeconds(chunk: string): number | null {
  let us: number | null = null;
  for (const line of chunk.split(/\r?\n/)) {
    const m = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim());
    if (m) us = Number(m[1]);
  }
  return us === null ? null : us / 1e6;
}

/** Bytes below this for a clip of `duration` seconds mean ffmpeg wrote a stub, not a video. */
export const sizeFloor = (duration: number) => 20_000 + Math.round(duration * 2_000);

/** A plain reason when the rendered file is not what was asked for, or null when it is. */
export function judgeOutput(j: ProbeJson, want: { width: number; height: number; duration: number }): string | null {
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video");
  if (!v) return "The rendered file has no video.";
  if (Number(v.width) !== want.width || Number(v.height) !== want.height) return `The rendered file is ${v.width}x${v.height}, not ${want.width}x${want.height}.`;
  if (!streams.some((s) => s.codec_type === "audio")) return "The rendered file has no sound track.";
  const d = Number(j.format?.duration);
  if (!Number.isFinite(d) || Math.abs(d - want.duration) > 0.5) return `The rendered file is ${Number.isFinite(d) ? d.toFixed(1) : "?"} s long, not ${want.duration.toFixed(1)} s.`;
  const size = Number(j.format?.size);
  if (!Number.isFinite(size) || size < sizeFloor(want.duration)) return "The rendered file came out empty.";
  return null;
}

/** ffmpeg's stderr -> the short reason a creator reads (the full tail goes to the log and the ClipEvent). */
export function failureReason(stderr: string, o: { timedOut?: boolean; code?: number | null } = {}): string {
  const e = stderr.toLowerCase();
  if (o.timedOut) return "The render took too long and was stopped.";
  if (/no space left|enospc/.test(e)) return "The server ran out of disk space while rendering.";
  if (/(server returned 4\d\d|404 not found|403 forbidden|no such file|does not exist)/.test(e)) return "The source video is gone or cannot be read.";
  if (/(connection refused|timed out|end of file|i\/o error|network)/.test(e)) return "The source video could not be read over the network.";
  if (/(invalid data found|moov atom not found|could not find codec|unsupported|decoder .* not found)/.test(e)) return "The source video is in a format the renderer cannot read.";
  if (/cannot allocate memory|out of memory/.test(e)) return "The server ran out of memory while rendering.";
  return "The render failed.";
}

/* ------------------------------------------------------------------ subtitles (ASS) */

/**
 * Poppins Bold advance widths (units per 1000) for ASCII 32..126, from the font file in lib/clipper/fonts. The browser
 * measures the same face, so lines wrap where the Caption Studio's drawCue wraps them.
 */
const ADV = [212,392,411,904,658,870,798,221,477,477,534,628,287,580,282,453,652,376,571,605,677,650,637,535,648,615,284,347,551,696,541,538,1080,737,659,762,727,541,547,762,731,295,578,697,477,918,752,786,624,788,652,615,591,705,730,1052,715,671,596,510,802,510,709,780,291,679,679,605,679,616,360,679,674,295,294,618,295,1059,674,637,679,679,428,558,406,674,626,866,588,632,496,499,291,499,636];
/** libass sizes a face by its Windows ascent + descent; these turn a CSS pixel size (the em) into an ASS \fs. */
export const FS_PER_PX = { latin: (1135 + 627) / 1000, telugu: (995 + 483) / 1000 } as const;
export const FONT = { latin: "Poppins", telugu: "Noto Sans Telugu" } as const;
const TELUGU = /[\u0C00-\u0C7F]/;
const MARK = /\p{M}/u;

export function textWidth(s: string, px: number, tracking = -0.02): number {
  let u = 0;
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n++;
    if (c >= 32 && c <= 126) u += ADV[c - 32];
    else if (MARK.test(ch)) u += 0;
    else if (TELUGU.test(ch)) u += 700;
    else u += 640;
  }
  return (u / 1000) * px + Math.max(0, n - 1) * tracking * px;
}

/** Greedy wrap by measured width, never more than `maxLines` (the rest joins the last line, as drawCue does it). */
export function wrapText(text: string, maxWidth: number, px: number, maxLines = 2): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(" ").filter(Boolean)) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && textWidth(next, px) > maxWidth) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(" ")];
}

const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
};
/** ASS has no escape for braces; a backslash would start an override. */
const assText = (s: string) => s.replace(/[{}]/g, "").replace(/\\/g, "/");

/** Telugu runs switch to Noto Sans Telugu (Poppins has Latin and Devanagari, no Telugu) at the same em size. */
function runs(line: string, px: number): string {
  if (!TELUGU.test(line)) return assText(line);
  let out = "";
  let cur: "latin" | "telugu" | null = null;
  for (const ch of line) {
    const k: keyof typeof FONT = TELUGU.test(ch) || (cur === "telugu" && (MARK.test(ch) || ch === "\u200C" || ch === "\u200D")) ? "telugu" : "latin";
    if (k !== cur) {
      out += `{\\fn${FONT[k]}\\fs${Math.round(px * FS_PER_PX[k])}}`;
      cur = k;
    }
    out += assText(ch);
  }
  return out;
}

/** The safe frame for subtitles: 9:16 keeps clear of the bottom 15%, the top 10% and the right-hand button column. */
export function safeArea(aspect: Aspect, W: number, H: number) {
  return aspect === "9:16" ? { width: W * 0.7, top: H * 0.1, bottom: H * 0.85 } : { width: W * 0.84, top: H * 0.05, bottom: H * 0.95 };
}

const BOX_ALPHA = "47"; // rgba(0,0,0,0.72): ASS alpha is transparency, 255 * 0.28 = 71
const roundRect = (w: number, h: number, r: number) => {
  const q = (n: number) => Math.round(n);
  const k = r * 0.45;
  return `m ${q(r)} 0 l ${q(w - r)} 0 b ${q(w - k)} 0 ${q(w)} ${q(k)} ${q(w)} ${q(r)} l ${q(w)} ${q(h - r)} b ${q(w)} ${q(h - k)} ${q(w - k)} ${q(h)} ${q(w - r)} ${q(h)} l ${q(r)} ${q(h)} b ${q(k)} ${q(h)} 0 ${q(h - k)} 0 ${q(h - r)} l 0 ${q(r)} b 0 ${q(k)} ${q(k)} 0 ${q(r)} 0`;
};

/**
 * An .ass file for the clip's cues (seconds from the clip start) on a W x H frame, drawn like drawCue: Poppins Bold,
 * size a share of the short side, centre line at 16% / 50% / 78%, line height 1.22, pop = upper case lime with a
 * dark outline, clean = white with a thin outline, box = white on a 72% black rounded box per line. Each line is its
 * own event placed where drawCue puts it, so line spacing matches the preview. Null when nothing is burned.
 */
export function buildAss(plan: SubtitlePlan & { size?: number }, cues: Cue[], W: number, H: number, aspect: Aspect, duration: number): string | null {
  if (!plan.burn) return null;
  const list = cues.filter((c) => c.text.trim() && c.end > 0 && c.start < duration);
  if (!list.length) return null;
  const px = Math.round(Math.min(W, H) * (plan.style === "pop" ? 0.072 : 0.058) * (clampSize(plan.size) / 100));
  const lh = px * 1.22;
  const safe = safeArea(aspect, W, H);
  const fs = Math.round(px * FS_PER_PX.latin);
  const spacing = r3(-0.02 * px);
  const bord = plan.style === "pop" ? Math.max(1, r3(px * 0.09)) : plan.style === "clean" ? Math.max(1, r3(px * 0.05)) : 0;
  const primary = plan.style === "pop" ? "&H003DFFD9" : "&H00FFFFFF";
  const head = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cue,${FONT.latin},${fs},${primary},&H00FFFFFF,&H1A000000,&H00000000,-1,0,0,0,100,100,${spacing},0,1,${bord},0,5,0,0,0,1`,
    `Style: Box,${FONT.latin},${fs},&H${BOX_ALPHA}000000,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const ev: string[] = [];
  for (const c of list) {
    const text = (plan.style === "pop" ? c.text.toUpperCase() : c.text).replace(/\s+/g, " ").trim();
    const lines = wrapText(text, safe.width, px, 3);
    const block = lh * lines.length;
    const want = plan.pos === "top" ? H * 0.16 : plan.pos === "middle" ? H * 0.5 : H * 0.78;
    const cy = clamp(want, safe.top + block / 2, safe.bottom - block / 2);
    const t0 = assTime(Math.max(0, c.start));
    const t1 = assTime(Math.min(duration, c.end));
    lines.forEach((line, i) => {
      const y = Math.round(cy - block / 2 + lh * (i + 0.5));
      // drawCue's textBaseline "middle" is the em box's middle (0.35 em over the baseline in Poppins); libass's \an5 centres
      // the Windows ascent/descent box (0.254 em over it): this nudge puts the baseline where the canvas puts it.
      const yText = Math.round(y + px * 0.096);
      if (plan.style === "box") {
        const tw = textWidth(line, px);
        const padX = px * 0.45;
        const bw = tw + padX * 2;
        ev.push(`Dialogue: 0,${t0},${t1},Box,,0,0,0,,{\\an7\\pos(${Math.round(W / 2 - bw / 2)},${Math.round(y - lh / 2)})\\p1}${roundRect(bw, lh, px * 0.28)}{\\p0}`);
      }
      ev.push(`Dialogue: 1,${t0},${t1},Cue,,0,0,0,,{\\an5\\pos(${Math.round(W / 2)},${yText})}${runs(line, px)}`);
    });
  }
  return [...head, ...ev, ""].join("\n");
}

/* ------------------------------------------------------------------ where renders run, and memory (cycle 3) */

export type RenderMode = "off" | "inline" | "job";

/**
 * Unset means "off" in production: the web service idles at 370-440 MB of its 512 MB (Render metrics, 12-03) and a
 * render needs about 240 MB more, so rendering there would take the site down. "job" (R1366) = renders run on a
 * Render one-off job (lib/clipper/worker.ts); the web process never runs ffmpeg for a clip.
 */
export function renderModeOf(raw: string | undefined, nodeEnv: string | undefined): RenderMode {
  if (raw === "off" || raw === "inline" || raw === "job") return raw;
  return nodeEnv === "production" ? "off" : "inline";
}

/** Memory of the container this process runs in, in bytes. `limit` null = no limit known (not Linux, or unlimited). */
export interface MemSample {
  limit: number | null;
  /** Usage less the page cache the kernel can drop (inactive_file): what the OOM killer weighs. */
  workingSet: number;
}

const num = (s: string | undefined | null) => {
  const t = String(s ?? "").trim();
  const n = t ? Number(t) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
/** cgroup v1 reports "no limit" as a number near 2^63. */
const NO_LIMIT = 2 ** 60;

function statField(stat: string, key: string): number {
  const m = new RegExp(`^${key}\\s+(\\d+)\\s*$`, "m").exec(stat);
  return m ? Number(m[1]) : 0;
}

/** cgroup v2: memory.max ("max" or bytes), memory.current, memory.stat (inactive_file). */
export function cgroupV2(max: string | null, current: string | null, stat: string | null): MemSample | null {
  const cur = num(current);
  if (cur === null) return null;
  const lim = max?.trim() === "max" ? null : num(max);
  return { limit: lim !== null && lim > 0 && lim < NO_LIMIT ? lim : null, workingSet: Math.max(0, cur - statField(stat ?? "", "inactive_file")) };
}

/** cgroup v1: memory.limit_in_bytes, memory.usage_in_bytes, memory.stat (total_inactive_file). */
export function cgroupV1(limit: string | null, usage: string | null, stat: string | null): MemSample | null {
  const use = num(usage);
  if (use === null) return null;
  const lim = num(limit);
  return { limit: lim !== null && lim > 0 && lim < NO_LIMIT ? lim : null, workingSet: Math.max(0, use - statField(stat ?? "", "total_inactive_file")) };
}

export const MB = 1024 * 1024;
/** While ffmpeg runs, this much headroom under the limit is the line it is killed at, so the kernel never has to choose. */
export const MEM_KILL_MARGIN = 24 * MB;
export const MEM_CHECK_MS = 500;
/** How long a clip may wait for free memory before it fails in plain words. */
export const MEM_WAIT_MAX_MS = 15 * 60_000;
export const MEM_WAIT_NOTE = "Waiting for server capacity";
export const MEM_SHORT_REASON = "This server does not have enough free memory to render clips.";
export const OOM_REASON = "The render ran short of memory.";

/** Room to start one render: true when no limit is known (a no-op off Linux), else limit - working set >= need. */
export function roomToStart(m: MemSample | null, needBytes: number): boolean {
  if (!m || m.limit === null) return true;
  return m.limit - m.workingSet >= needBytes;
}

/** True when a running render must be stopped: working set within MEM_KILL_MARGIN of the limit. */
export function overLimit(m: MemSample | null, margin = MEM_KILL_MARGIN): boolean {
  return !!m && m.limit !== null && m.workingSet > m.limit - margin;
}

/** Peak resident memory of a process (VmHWM in /proc/<pid>/status), bytes; null when not there. */
export function vmHwm(status: string | null): number | null {
  const m = /^VmHWM:\s+(\d+)\s*kB/m.exec(status ?? "");
  return m ? Number(m[1]) * 1024 : null;
}

/** Long sides a render steps down through after running short of memory. */
export const SIZE_STEPS = [1920, 1280, 960, 854] as const;
/** The next smaller long side, or null when there is none. */
export function stepDown(long: number): number | null {
  const next = SIZE_STEPS.find((s) => s < long);
  return next ?? null;
}

/** ffmpeg's stderr without the signed URL or the server's paths, before it is stored or shown to anyone. */
export function scrubTail(s: string): string {
  return s
    .replace(/https?:\/\/[^\s"'<>]+/gi, "<url>")
    .replace(/(?:[A-Za-z]:)?(?:[\\/]{1,2}[^\s\\/"'<>:]+){2,}[\\/]?/g, "<path>");
}

/** What the lane does with a clip, given the memory now and how long the clip has waited for it. */
export function memoryStep(m: MemSample | null, needBytes: number, waitedMs: number): "start" | "wait" | "give_up" {
  if (roomToStart(m, needBytes)) return "start";
  return waitedMs >= MEM_WAIT_MAX_MS ? "give_up" : "wait";
}

/**
 * The render line, fair between creators: one queue per owner, served in turn (round-robin), at most `perOwner`
 * clips held per owner. A clip refused here stays pending + queued in the database and the sweep offers it again.
 */
export class OwnerLane {
  private order: string[] = [];
  private lists = new Map<string, string[]>();
  private ids = new Set<string>();
  constructor(readonly perOwner = 24) {}
  has(id: string) {
    return this.ids.has(id);
  }
  held(owner: string) {
    return this.lists.get(owner)?.length ?? 0;
  }
  get size() {
    return this.ids.size;
  }
  /** False when the clip is already in line or its owner holds `perOwner` already. */
  add(owner: string, id: string): boolean {
    if (this.ids.has(id)) return false;
    const list = this.lists.get(owner) ?? [];
    if (list.length >= this.perOwner) return false;
    list.push(id);
    this.ids.add(id);
    if (!this.lists.has(owner)) {
      this.lists.set(owner, list);
      this.order.push(owner);
    }
    return true;
  }
  /** The next clip: the first of the owner whose turn it is; that owner goes to the back of the line. */
  take(): string | null {
    const owner = this.order.shift();
    if (owner === undefined) return null;
    const list = this.lists.get(owner)!;
    const id = list.shift()!;
    this.ids.delete(id);
    if (list.length) this.order.push(owner);
    else this.lists.delete(owner);
    return id;
  }
}
