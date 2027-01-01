"use client";
/**
 * In-browser caption pipeline. No ffmpeg: audio is decoded with Web Audio and sent in ~60 s WAV chunks that
 * overlap by a couple of seconds (lib/captions/timing.ts), so no word is cut at a seam; burning-in plays the
 * clip into a canvas, draws the cue on each frame and records the canvas plus the original audio with
 * MediaRecorder as MP4 (Chrome / Edge 126+, Safari).
 */
import { cueAt, wrapLines, type CaptionPos, type CaptionStyle, type Cue } from "@/lib/captions/cues";
import { captionFont, captionTracking, clampSize } from "@/lib/captions/size";
import { CHUNK_STEP, planChunks, type ChunkPlan } from "@/lib/captions/timing";
import { ChunkFailure } from "@/lib/captions/run";
import { throttledProgress } from "./progress";
import type { Source } from "mediabunny";
import type { Word } from "@/lib/captions/subtitle-engine";
import type { LineRules } from "@/lib/ai/transcribe";
import { directSrc } from "@/lib/client/media-src";
import { readDeviceHint, type DeviceHint } from "@/lib/captions/asr-pack";
import { deviceAsr, LONG_PACE, PACK_PATIENCE_MS, type DeviceNews } from "@/lib/client/on-device-asr";

const RATE = 16_000;
export const CHUNK_SECONDS = CHUNK_STEP;

function wav(samples: Float32Array, rate = RATE): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

/** `silent`: the part is digital silence (peak under about -54 dBFS), so there is nothing to send. */
export type AudioChunk = ChunkPlan & { blob: Blob; silent?: boolean };

/** Below this peak a part holds no sound anyone could caption; the model only invents words for it. */
export const SILENT_PEAK = 0.002;

export function peakOf(s: Float32Array) {
  let m = 0;
  for (let i = 0; i < s.length; i++) {
    const v = s[i] < 0 ? -s[i] : s[i];
    if (v > m) m = v;
  }
  return m;
}

/** R1596: what the ranged decoder reads from a file: mediabunny in the browser, a stand-in in tests. */
export type AudioReader = {
  duration: number;
  buffers(): AsyncIterable<{ buffer: Pick<AudioBuffer, "sampleRate" | "numberOfChannels" | "length" | "getChannelData">; timestamp: number }>;
  close(): void;
};

async function openAudioFrom(source: (mb: typeof import("mediabunny")) => Source): Promise<AudioReader | null> {
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: source(mb), formats: mb.ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) throw new Error("no decodable audio");
    const duration = await track.computeDuration();
    const sink = new mb.AudioBufferSink(track);
    return { duration, buffers: () => sink.buffers(), close: () => input.dispose() };
  } catch {
    input.dispose();
    return null;
  }
}

const openAudio = (blob: Blob) => openAudioFrom((mb) => new mb.BlobSource(blob));

/**
 * R1596: the soundtrack as 16 kHz mono, read from the file a range at a time (BlobSource slices it), so a long
 * video never sits in memory whole. Null when this browser can't decode it that way; the caller reads it whole.
 */
export async function rangedMono(blob: Blob, signal?: AbortSignal, open: (b: Blob) => Promise<AudioReader | null> = openAudio, until = Infinity): Promise<Float32Array | null> {
  const r = await open(blob).catch(() => null);
  if (!r) return null;
  try {
    if (!(r.duration > 0)) return null;
    const out = new Float32Array(Math.ceil(Math.min(r.duration, until) * RATE));
    for await (const { buffer: b, timestamp } of r.buffers()) {
      if (signal?.aborted) throw new DOMException("The read was stopped.", "AbortError");
      // R1600: a language probe needs the first seconds only; the rest of the file is never decoded.
      if (timestamp >= until) break;
      const step = b.sampleRate / RATE;
      const chans = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
      const from = Math.max(0, Math.round(Math.max(0, timestamp) * RATE));
      const n = Math.min(out.length - from, Math.floor(b.length / step));
      // R1596: each output sample is the mean of the input samples it covers: a cheap low-pass before dropping the rate.
      for (let k = 0; k < n; k++) {
        const a = Math.floor(k * step);
        const z = Math.max(a + 1, Math.min(b.length, Math.floor((k + 1) * step)));
        let sum = 0;
        for (const ch of chans) for (let i = a; i < z; i++) sum += ch[i];
        out[from + k] = sum / ((z - a) * chans.length);
      }
    }
    return out;
  } finally {
    r.close();
  }
}

/** R1600: how much of the soundtrack the language probe hears. */
export const PROBE_SECONDS = 30;

/**
 * R1600: the first PROBE_SECONDS of a file's sound as one WAV, for /api/ai/language. Null when this browser can't read
 * it in ranges or the part is silent: the creator then picks the language, nothing waits on it.
 */
export async function probeAudio(blob: Blob, signal?: AbortSignal, open: (b: Blob) => Promise<AudioReader | null> = openAudio): Promise<{ wav: Blob; seconds: number } | null> {
  const mono = await rangedMono(blob, signal, open, PROBE_SECONDS);
  if (!mono || !mono.length || peakOf(mono) < SILENT_PEAK) return null;
  return { wav: wav(mono), seconds: mono.length / RATE };
}

/** R1607c: probeAudio for a file already on Outlly, read from its link in ranges: only the first seconds are fetched. */
export const probeAudioAt = (url: string, signal?: AbortSignal) => probeAudio(new Blob(), signal, () => openAudioFrom((mb) => new mb.UrlSource(url)));

async function wholeMono(data: ArrayBuffer): Promise<Float32Array> {
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  const ctx: AudioContext = new Ctx();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(data);
  } catch {
    throw new Error(NO_SOUND);
  } finally {
    ctx.close().catch(() => {});
  }
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * RATE), RATE);
  const node = off.createBufferSource();
  node.buffer = decoded;
  node.connect(off.destination);
  node.start();
  return (await off.startRendering()).getChannelData(0);
}

const NO_SOUND = "This video has no sound track we can read, so there's nothing to transcribe. You can type captions instead.";

/** Cut 16 kHz mono into the overlapping ~60 s WAV chunks the transcriber takes. */
export function chunksOf(mono: Float32Array): AudioChunk[] {
  return planChunks(mono.length / RATE).map((p) => {
    const a = Math.round(p.offset * RATE);
    const slice = mono.subarray(a, Math.min(mono.length, a + Math.round(p.duration * RATE)));
    return { ...p, duration: slice.length / RATE, blob: wav(slice), silent: peakOf(slice) < SILENT_PEAK };
  });
}

/** Decode the video's soundtrack to 16 kHz mono and cut it into overlapping ~60 s WAV chunks. */
export async function audioChunks(src: string | Blob, signal?: AbortSignal): Promise<AudioChunk[]> {
  // 1151: a raw "Failed to fetch" (the browser refused to read the video back, or the network dropped) told the
  // creator nothing. Say what happened and what to do instead.
  const unreadable = "We couldn't read this video back to transcribe it. Reload the page and try again, or type your captions instead.";
  if (typeof src !== "string") {
    const mono = await rangedMono(src, signal).catch((e) => {
      if ((e as Error)?.name === "AbortError") throw e;
      return null;
    });
    if (mono) return chunksOf(mono);
    return chunksOf(await wholeMono(await src.arrayBuffer()));
  }
  // R1387: a fetch that follows the preview redirect to the bucket is refused there; read the signed link itself.
  const res = await fetch(await directSrc(src, signal), { signal }).catch((e) => {
    if ((e as Error)?.name === "AbortError") throw e;
    throw new Error(unreadable);
  });
  if (!res.ok) throw new Error(unreadable);
  return chunksOf(await wholeMono(await res.arrayBuffer()));
}

export type ChunkAnswer = { words: Word[]; language: string; lines?: LineRules };

/** R1633: runs whose words this device hears itself, and until when a part may wait for the one-time download. */
type DeviceRun = { hint: DeviceHint; lines?: LineRules; until: number };
const deviceRuns = new Map<string, DeviceRun>();
const RUNS_KEPT = 20;
/** More parts than this (a minute each) is a long video: only a quick device hears it all itself. */
const LONG_PARTS = 10;
const FEW = 0.4;

/**
 * One chunk -> its words. `run` ties the chunks of one press together, so the run is charged once.
 * R1633: the first chunk always goes to /api/ai/transcribe (the charge, the plan limit, the language and Whisper's words).
 * When its answer says this device may hear Telugu, Hindi or Tamil itself, the same chunk is heard again here, and the
 * run's other chunks are heard here first. A chunk the device can't do gets Whisper's words, as before.
 */
export async function postChunk(c: AudioChunk, q: { ref: string; run: string; lang?: string; parts?: number }, signal: AbortSignal, onNews?: (n: DeviceNews) => void, ears: Pick<ReturnType<typeof deviceAsr>, "hear" | "able"> = deviceAsr()): Promise<ChunkAnswer> {
  const known = deviceRuns.get(q.run);
  const maxPace = (q.parts ?? 0) > LONG_PARTS ? LONG_PACE : undefined;
  if (known) {
    const words = await ears.hear(c, known.hint, signal, { until: known.until, maxPace, onNews });
    if (words) return { words, language: known.hint.lang, lines: known.lines };
  }
  const qs = new URLSearchParams({ offset: String(c.offset), duration: String(c.duration), ref: q.ref, run: q.run, chunk: String(c.index) });
  if (q.lang && q.lang !== "auto") qs.set("lang", q.lang);
  if (!known && ears.able()) qs.set("device", "1");
  const r = await fetch(`/api/ai/transcribe?${qs}`, { method: "POST", body: c.blob, headers: { "content-type": "audio/wav" }, credentials: "same-origin", signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ChunkFailure(j.error ?? "Transcription didn't come back.", r.status, j.code ?? "", { ...j, retryAfter: Number(r.headers.get("retry-after")) || Number(j.retryAfter) || 0 });
  const heard: ChunkAnswer = { words: Array.isArray(j.words) ? j.words : [], language: typeof j.language === "string" ? j.language : "", lines: j.lines };
  const hint = known ? null : readDeviceHint(j.device);
  if (!hint) return heard;
  const run: DeviceRun = deviceRuns.get(q.run) ?? { hint, lines: heard.lines, until: Date.now() + PACK_PATIENCE_MS };
  deviceRuns.set(q.run, run);
  if (deviceRuns.size > RUNS_KEPT) deviceRuns.delete(deviceRuns.keys().next().value!);
  const words = await ears.hear(c, hint, signal, { until: run.until, maxPace, onNews });
  // A few words where Whisper heard many: music over the voice, most likely. Whisper's are kept for this part.
  return words && words.length >= heard.words.length * FEW ? { ...heard, words, language: hint.lang } : heard;
}

/** MP4 only: Reels and the upload checks need MP4, so a WebM-only browser gets the .srt download instead. */
export function recorderType(): { mime: string; ext: "mp4" } | null {
  if (typeof MediaRecorder === "undefined") return null;
  const tries: [string, "mp4"][] = [
    ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "mp4"],
    ["video/mp4;codecs=avc1,mp4a", "mp4"],
    ["video/mp4", "mp4"],
  ];
  for (const [mime, ext] of tries) if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  return null;
}

/** How the lines look: size in percent of the style's base (lib/captions/size.ts) and the loaded Poppins family name. */
export type CaptionLook = { size?: number; font?: string };

/** Draw one cue on a frame. Shared by the live preview canvas and the recorder. Poppins Bold, tracking -2% of the size. */
export function drawCue(ctx: CanvasRenderingContext2D, text: string, w: number, h: number, style: CaptionStyle, pos: CaptionPos, look: CaptionLook = {}) {
  const size = Math.round(Math.min(w, h) * (style === "pop" ? 0.072 : 0.058) * (clampSize(look.size) / 100));
  ctx.font = captionFont(size, look.font);
  if ("letterSpacing" in ctx) ctx.letterSpacing = captionTracking(size);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const words = style === "pop" ? text.toUpperCase() : text;
  const lines = wrapLines(words, w * 0.84, (s) => ctx.measureText(s).width);
  const lh = size * 1.22;
  const block = lh * lines.length;
  const cy = pos === "top" ? h * 0.16 : pos === "middle" ? h * 0.5 : h * 0.78;
  lines.forEach((line, i) => {
    const y = cy - block / 2 + lh * (i + 0.5);
    if (style === "box") {
      const tw = ctx.measureText(line).width;
      const px = size * 0.45;
      ctx.fillStyle = "rgba(0,0,0,0.72)";
      const x0 = w / 2 - tw / 2 - px;
      const r = size * 0.28;
      ctx.beginPath();
      (ctx as any).roundRect ? (ctx as any).roundRect(x0, y - lh / 2, tw + px * 2, lh, r) : ctx.rect(x0, y - lh / 2, tw + px * 2, lh);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(line, w / 2, y);
    } else {
      ctx.lineJoin = "round";
      ctx.lineWidth = Math.max(2, size * (style === "pop" ? 0.18 : 0.1));
      ctx.strokeStyle = "rgba(0,0,0,0.9)";
      ctx.strokeText(line, w / 2, y);
      ctx.fillStyle = style === "pop" ? "#d9ff3d" : "#fff";
      ctx.fillText(line, w / 2, y);
    }
  });
}

/**
 * A canvas does not wait for a web font: have the face in memory before the first captioned frame is recorded.
 * `text` is what will be drawn: Poppins is split into Latin, Latin Extended and Devanagari files, and only the
 * ones the text needs are fetched (without it only the Latin file loads, and an accented or Hindi line would
 * record in the fallback face).
 */
/** Wait for the caption font (with these characters) before the first frame is burned; a miss falls back silently. */
export async function readyFont(family?: string, text?: string) {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  await document.fonts.load(captionFont(32, family), text || undefined).catch(() => {});
}

/** The distinct characters of a track, for readyFont: short, and every script it uses is in it. */
export const sampleText = (cues: Cue[]) => [...new Set(cues.map((c) => c.text).join(""))].join("");

/**
 * Real-time render: the clip plays once (muted to the user) while the canvas records, so a 45 s clip takes ~45 s.
 * Returns a File ready to upload.
 */
export async function burnCaptions(
  src: string,
  cues: Cue[],
  opts: { style: CaptionStyle; pos: CaptionPos; name: string; onProgress?: (p: number) => void; signal?: AbortSignal } & CaptionLook,
): Promise<File> {
  const type = recorderType();
  if (!type) throw new Error("This browser can't record MP4 video. Use the latest Chrome, Edge or Safari, or download the .srt file instead.");
  // R1578: draw() runs on every frame; the screen hears about it four times a second.
  const progress = throttledProgress(opts.onProgress);
  await readyFont(opts.font, sampleText(cues));
  const video = document.createElement("video");
  video.src = await directSrc(src, opts.signal);
  video.crossOrigin = "anonymous";
  video.playsInline = true;
  video.preload = "auto";
  await new Promise<void>((res, rej) => {
    video.onloadedmetadata = () => res();
    video.onerror = () => rej(new Error("Couldn't open the video to add captions."));
  });
  const w = video.videoWidth || 1080;
  const h = video.videoHeight || 1920;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const stream = canvas.captureStream(30);
  // Route the clip's audio into the recording without playing it through the speakers.
  const ac = new AudioContext();
  const dest = ac.createMediaStreamDestination();
  try {
    ac.createMediaElementSource(video).connect(dest);
    dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  } catch {
    /* silent clip: record video only */
  }

  const rec = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: Math.min(12_000_000, Math.round(w * h * 30 * 0.12)) });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const stopped = new Promise<void>((res) => (rec.onstop = () => res()));

  let raf = 0;
  const draw = () => {
    ctx.drawImage(video, 0, 0, w, h);
    const c = cueAt(cues, video.currentTime);
    if (c) drawCue(ctx, c.text, w, h, opts.style, opts.pos, opts);
    progress(Math.min(0.99, video.currentTime / (video.duration || 1)));
    if (!video.ended && !video.paused) raf = "requestVideoFrameCallback" in video ? (video as any).requestVideoFrameCallback(draw) : requestAnimationFrame(draw);
  };

  const cleanup = () => {
    cancelAnimationFrame(raf);
    video.pause();
    stream.getTracks().forEach((t) => t.stop());
    ac.close().catch(() => {});
  };
  opts.signal?.addEventListener("abort", () => {
    if (rec.state !== "inactive") rec.stop();
    cleanup();
  });

  await ac.resume().catch(() => {});
  video.currentTime = 0;
  rec.start(1000);
  await video.play();
  draw();
  await new Promise<void>((res) => {
    video.onended = () => res();
    opts.signal?.addEventListener("abort", () => res());
  });
  ctx.drawImage(video, 0, 0, w, h);
  if (rec.state !== "inactive") rec.stop();
  await stopped;
  cleanup();
  if (opts.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  opts.onProgress?.(1);
  const base = opts.name.replace(/\.[^.]+$/, "") || "video";
  return new File(parts, `${base}-captions.${type.ext}`, { type: type.mime.split(";")[0] });
}

/**
 * Cut by ranges (FunClip's "clip by text" output): plays only the kept ranges in order and records them into
 * one MP4, captions burned in when `cues` is given. The recorder pauses during each seek so no frozen frames
 * are kept. Real time: a 20 s cut takes about 20 s.
 */
export async function cutClips(
  src: string,
  ranges: { start: number; end: number }[],
  opts: { cues?: Cue[]; style: CaptionStyle; pos: CaptionPos; name: string; onProgress?: (p: number) => void; signal?: AbortSignal } & CaptionLook,
): Promise<File> {
  const type = recorderType();
  if (!type) throw new Error("This browser can't record MP4 video. Use the latest Chrome, Edge or Safari.");
  if (opts.cues) await readyFont(opts.font, sampleText(opts.cues));
  const keep = [...ranges].filter((r) => r.end - r.start > 0.1).sort((a, b) => a.start - b.start);
  if (!keep.length) throw new Error("Pick at least one part of the video to keep.");
  const total = keep.reduce((t, r) => t + r.end - r.start, 0);
  const progress = throttledProgress(opts.onProgress);

  const video = document.createElement("video");
  video.src = await directSrc(src, opts.signal);
  video.crossOrigin = "anonymous";
  video.playsInline = true;
  video.preload = "auto";
  await new Promise<void>((res, rej) => {
    video.onloadedmetadata = () => res();
    video.onerror = () => rej(new Error("Couldn't open the video to cut it."));
  });
  const w = video.videoWidth || 1080;
  const h = video.videoHeight || 1920;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const stream = canvas.captureStream(30);
  const ac = new AudioContext();
  const dest = ac.createMediaStreamDestination();
  try {
    ac.createMediaElementSource(video).connect(dest);
    dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  } catch {
    /* silent clip */
  }
  const rec = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: Math.min(12_000_000, Math.round(w * h * 30 * 0.12)) });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const stopped = new Promise<void>((res) => (rec.onstop = () => res()));
  const cleanup = () => {
    video.pause();
    stream.getTracks().forEach((t) => t.stop());
    ac.close().catch(() => {});
  };
  const aborted = () => !!opts.signal?.aborted;
  const paint = () => {
    ctx.drawImage(video, 0, 0, w, h);
    const c = opts.cues ? cueAt(opts.cues, video.currentTime) : null;
    if (c) drawCue(ctx, c.text, w, h, opts.style, opts.pos, opts);
  };
  const seek = (t: number) =>
    new Promise<void>((res) => {
      video.onseeked = () => res();
      video.currentTime = t;
    });

  await ac.resume().catch(() => {});
  let done = 0;
  let started = false;
  try {
    for (let i = 0; i < keep.length && !aborted(); i++) {
      const r = keep[i];
      await seek(r.start);
      paint();
      if (!started) {
        rec.start(1000);
        started = true;
      } else rec.resume();
      await video.play();
      await new Promise<void>((res) => {
        // a part that runs to the end of the video: once playback ends no new frame is presented, so the frame callback
        // never fires again and the cut sat at 99% for ever. The ended event finishes it.
        video.onended = () => { paint(); res(); };
        const step = () => {
          paint();
          progress(Math.min(0.99, (done + Math.max(0, video.currentTime - r.start)) / total));
          if (aborted() || video.ended || video.currentTime >= r.end) return res();
          "requestVideoFrameCallback" in video ? (video as any).requestVideoFrameCallback(step) : requestAnimationFrame(step);
        };
        step();
      });
      video.onended = null;
      video.pause();
      if (rec.state === "recording") rec.pause();
      done += r.end - r.start;
    }
  } finally {
    if (started && rec.state !== "inactive") rec.stop();
    if (started) await stopped;
    cleanup();
  }
  if (aborted()) throw new DOMException("Cancelled", "AbortError");
  opts.onProgress?.(1);
  const base = opts.name.replace(/\.[^.]+$/, "") || "video";
  return new File(parts, `${base}-cut.${type.ext}`, { type: type.mime.split(";")[0] });
}
