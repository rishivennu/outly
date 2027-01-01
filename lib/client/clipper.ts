"use client";
import { api, ApiError } from "./api";
import { audioChunks, drawCue, postChunk, readyFont, recorderType, sampleText, type AudioChunk } from "./captions";
import { uploadVideo } from "./upload-manager";
import { throttledProgress } from "./progress";
import { runChunks } from "../captions/run";
import { cueAt, type Cue } from "../captions/cues";
import { cleanWords, type Word } from "../captions/subtitle-engine";
import { drawFor } from "../clipper/reframe-core";
import { OUT_H, OUT_W } from "../clipper/settings-core";
import { HEARTBEAT_MS, clipFileName, cuesWithin } from "../clipper/executor-core";
import type { ClipView, JobDetail, JobView } from "../clipper/jobs";
import { release, renderClipOnDevice } from "./clipper-device";
import { makePart, type PartPlan } from "./clipper-split";

/**
 * R1322: the browser executor. The creator's tab transcribes the source (lib/client/captions.ts chunks, the same
 * /api/ai/transcribe the Caption Studio uses), reports through /api/clipper/jobs/:id/stage, asks the server to
 * detect, and later renders approved clips to a 1080x1920 canvas it records and uploads as Media.
 */

export type Progress = (p: number, parts?: { done: number; total: number }) => void;

const stage = (jobId: string, body: unknown) => api<{ job: JobView }>(`/api/clipper/jobs/${jobId}/stage`, { method: "POST", json: body });

/** Read a file's or URL's duration and size without uploading it. */
export function probeVideo(src: string | File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((res, rej) => {
    const v = document.createElement("video");
    const url = typeof src === "string" ? src : URL.createObjectURL(src);
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      const out = { duration: Number.isFinite(v.duration) ? v.duration : 0, width: v.videoWidth, height: v.videoHeight };
      if (typeof src !== "string") URL.revokeObjectURL(url);
      res(out);
    };
    v.onerror = () => {
      if (typeof src !== "string") URL.revokeObjectURL(url);
      rej(new Error("Couldn't read that video. Try an MP4 or MOV."));
    };
    v.src = url;
  });
}

/**
 * Transcribe + detect for a job, from the top: start, chunks in parallel (3 at a time, retries inside runChunks),
 * one transcript post, one detect call. Throws ApiError or Error; the caller reports `fail` with the message.
 */
/** R1326: what the detect call said about how the moments were found, for the studio's notice. */
export interface DetectOutcome { detector: "ai" | "rules"; budget: { allowed: boolean; reason: "ok" | "calls" | "money"; line: string } | null }

type TranscribeOpts = { signal: AbortSignal; onProgress: Progress; lang?: string; onJob?: (j: JobView) => void };

export async function runJob(job: JobView, src: string | Blob, o: TranscribeOpts & { onDetect?: (d: DetectOutcome) => void }): Promise<JobDetail> {
  const { job: started } = await stage(job.id, { event: "start", executor: "browser" });
  o.onJob?.(started);
  if (started.stage === "transcribe") await transcribeJob(job, src, o);
  if (o.signal.aborted) throw new DOMException("Cancelled", "AbortError");
  o.onProgress(1);
  const d = await api<{ job: JobView } & DetectOutcome>(`/api/clipper/jobs/${job.id}/detect`, { method: "POST" });
  o.onJob?.(d.job);
  o.onDetect?.({ detector: d.detector, budget: d.budget ?? null });
  return api<JobDetail>(`/api/clipper/jobs/${job.id}?transcript=1`);
}

/**
 * R1590: a Sequential Split or Manual job up to its parts: started, and transcribed only when something needs the
 * words (subtitles, post captions or hashtags). No detection runs: the creator's split points are the parts. Returns
 * the job with its transcript when there is one.
 */
export async function prepareJob(job: JobView, src: string | Blob, o: TranscribeOpts & { transcribe: boolean }): Promise<JobDetail> {
  const { job: started } = await stage(job.id, { event: "start", executor: "browser" });
  o.onJob?.(started);
  if (o.transcribe && started.status === "running" && started.stage === "transcribe") await transcribeJob(job, src, o, true);
  if (o.signal.aborted) throw new DOMException("Cancelled", "AbortError");
  o.onProgress(1);
  return api<JobDetail>(`/api/clipper/jobs/${job.id}?transcript=1`);
}

/** `quietOk` (R1590): a split with no speech is still split, with no words, instead of failing. */
async function transcribeJob(job: JobView, src: string | Blob, o: TranscribeOpts, quietOk = false): Promise<void> {
  {
    o.onProgress(0);
    // Decoding a long soundtrack can take a while and reports nothing by itself, so the job keeps its heartbeat
    // meanwhile (R1322 review #12); otherwise another tab would see it as stalled.
    const beatNow = (progress: number) => stage(job.id, { event: "heartbeat", progress, executor: "browser" }).catch(() => {});
    const decodeBeat = setInterval(() => void beatNow(0), HEARTBEAT_MS);
    let all: AudioChunk[];
    try {
      all = await audioChunks(src, o.signal);
    } finally {
      clearInterval(decodeBeat);
    }
    const talking = all.map((c, i) => [c, i] as const).filter(([c]) => !c.silent);
    if (!talking.length && quietOk) {
      const t = await stage(job.id, { event: "transcribed", words: [], engine: "browser-chunks", durationSec: job.durationSec ?? undefined });
      o.onJob?.(t.job);
      return;
    }
    if (!talking.length) throw new Error("The video has no sound we could hear, so there is nothing to clip by speech.");
    const words: Word[] = [];
    let language = "";
    let lastBeat = Date.now();
    let landed = 0;
    let shown = 0;
    const beat = async (done: number) => {
      if (Date.now() - lastBeat < HEARTBEAT_MS) return;
      lastBeat = Date.now();
      await beatNow(Math.min(0.99, done / talking.length));
    };
    const run = `clip-${job.id}-${Date.now().toString(36)}`;
    // R1633: a part heard on this device can take most of a minute (longer the first time), so the job keeps its heartbeat meanwhile.
    const partBeat = setInterval(() => void beat(landed), HEARTBEAT_MS);
    const out = await runChunks(
      talking.map(([, i]) => i),
      (i, signal) =>
        postChunk(all[i] as AudioChunk, { ref: job.mediaId ?? job.id, run, lang: o.lang, parts: talking.length }, signal, (n) => {
          if (n.part && !signal.aborted) o.onProgress((shown = Math.max(shown, Math.min(0.99, (landed + Math.min(0.95, n.part)) / talking.length))), { done: landed, total: talking.length });
        }),
      {
        signal: o.signal,
        onResult: (_, a) => {
          words.push(...a.words);
          if (!language && a.language) language = a.language;
        },
        onDone: (_, done, total) => {
          landed = done;
          o.onProgress(Math.min(0.99, done / total), { done, total });
          void beat(done);
        },
      },
    ).finally(() => clearInterval(partBeat));
    if (o.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (out.fatal) throw new ApiError(out.fatal.status, out.fatal.message, out.fatal.code);
    if (!out.results.size) throw new ApiError(out.failed[0]?.error.status ?? 502, out.failed[0]?.error.message ?? "Transcription didn't come back.", out.failed[0]?.error.code);
    const clean = cleanWords(words, 0, job.durationSec ?? Infinity);
    const t = await stage(job.id, { event: "transcribed", words: clean, language: language || undefined, engine: out.failed.length ? "browser-chunks-partial" : "browser-chunks", durationSec: job.durationSec ?? undefined });
    o.onJob?.(t.job);
  }
}

/** R1590: the parts the creator set (a split's cover, or manual ranges in their order) become the job's clips. */
export const setParts = (jobId: string, parts: { start: number; end: number; title?: string }[]) =>
  api<{ job: JobView; clips: ClipView[]; created: number; kept: number; trashed: number }>(`/api/clipper/jobs/${jobId}/parts`, { method: "POST", json: { parts } });

/** Tell the server the tab gave up, with the reason the creator sees. */
export const failJob = (jobId: string, error: string) => stage(jobId, { event: "fail", error: error.slice(0, 500) }).catch(() => null);

/* ------------------------------------------------------------------ render */

export interface RenderOpts {
  cues: Cue[] | null;
  style: "pop" | "box" | "clean";
  pos: "bottom" | "middle" | "top";
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
  font?: string;
}

/**
 * One clip to a 1080x1920 MP4: the source plays its range once, each frame is drawn through the reframe plan
 * (crop window or pillarbox over a blurred copy), the clip's lines are burned when asked. Real time: a 30 s clip
 * takes about 30 s. The recorder is the same MP4 recorder the Caption Studio uses.
 */
export async function renderClip(src: string, clip: ClipView, name: string, o: RenderOpts): Promise<File> {
  const type = recorderType();
  // R1578: the loop below runs on every frame; the screen hears about it four times a second.
  const progress = throttledProgress(o.onProgress);
  if (!type) throw new Error("This browser can't record MP4 video. Use the latest Chrome, Edge or Safari.");
  if (o.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.playsInline = true;
  video.muted = false;
  video.preload = "auto";
  const releaseVideo = () => {
    video.pause();
    video.onended = video.onerror = video.onseeked = video.onstalled = null;
    video.removeAttribute("src");
    video.load();
  };
  try {
    await new Promise<void>((res, rej) => {
      video.onloadedmetadata = () => res();
      video.onerror = () => rej(new Error("Couldn't open the video to render the clip."));
      o.signal?.addEventListener("abort", () => rej(new DOMException("Cancelled", "AbortError")), { once: true });
      video.src = src;
    });
  } catch (e) {
    releaseVideo();
    throw e;
  }
  const w = video.videoWidth || 1920;
  const h = video.videoHeight || 1080;
  const d = drawFor(w, h, clip.reframe);
  const lines = o.cues ? cuesWithin(o.cues, clip) : null;
  // The first burned frame must not fall back to a system font (R1322 review #13).
  if (lines?.length) await readyFont(o.font, sampleText(lines));
  const canvas = document.createElement("canvas");
  canvas.width = OUT_W;
  canvas.height = OUT_H;
  const ctx = canvas.getContext("2d")!;
  const stream = canvas.captureStream(30);
  const ac = new AudioContext();
  const cleanup = () => {
    releaseVideo();
    stream.getTracks().forEach((t) => t.stop());
    ac.close().catch(() => {});
  };
  const aborted = () => !!o.signal?.aborted;
  const paint = () => {
    if (d.backdrop) {
      ctx.filter = "blur(36px)";
      const scale = Math.max(OUT_W / w, OUT_H / h);
      ctx.drawImage(video, (OUT_W - w * scale) / 2, (OUT_H - h * scale) / 2, w * scale, h * scale);
      ctx.filter = "none";
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.fillRect(0, 0, OUT_W, OUT_H);
    } else if (d.dw < OUT_W || d.dh < OUT_H) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, OUT_W, OUT_H);
    }
    ctx.drawImage(video, d.sx, d.sy, d.sw, d.sh, d.dx, d.dy, d.dw, d.dh);
    if (lines) {
      const c = cueAt(lines, video.currentTime - clip.start);
      if (c) drawCue(ctx, c.text, OUT_W, OUT_H, o.style, o.pos, { font: o.font });
    }
  };
  const seek = (t: number) =>
    new Promise<void>((res) => {
      video.onseeked = () => res();
      video.currentTime = t;
    });
  const total = clip.end - clip.start;
  const parts: Blob[] = [];
  let rec: MediaRecorder | null = null;
  let stopped: Promise<void> = Promise.resolve();
  let failure: Error | null = null;
  try {
    try {
      const dest = ac.createMediaStreamDestination();
      ac.createMediaElementSource(video).connect(dest);
      dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    } catch {
      /* silent clip */
    }
    rec = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: 8_000_000 });
    const r = rec;
    r.ondataavailable = (e) => e.data.size && parts.push(e.data);
    stopped = new Promise<void>((res) => (r.onstop = () => res()));
    await ac.resume().catch(() => {});
    await seek(clip.start);
    paint();
    r.start(1000);
    await video.play();
    // The frame loop stops on the clip's end, on Stop (even while the video buffers, when no frame callback would
    // come), on a media error, and when nothing has moved for a long while (R1322 review #14).
    await new Promise<void>((res) => {
      let lastTime = -1;
      let still = 0;
      const finish = () => {
        clearInterval(watch);
        res();
      };
      const watch = setInterval(() => {
        if (aborted()) return finish();
        if (video.currentTime === lastTime) {
          if (++still >= 20) {
            failure = new Error("The video stopped loading while it rendered. Check your connection and try again.");
            return finish();
          }
        } else {
          lastTime = video.currentTime;
          still = 0;
        }
      }, 1000);
      video.onerror = () => {
        failure = new Error("The video could not be played to the end.");
        finish();
      };
      video.onended = () => {
        paint();
        finish();
      };
      const step = () => {
        if (aborted() || video.ended || video.currentTime >= clip.end || failure) return finish();
        paint();
        progress(Math.min(0.99, Math.max(0, video.currentTime - clip.start) / total));
        "requestVideoFrameCallback" in video ? (video as unknown as { requestVideoFrameCallback: (cb: () => void) => void }).requestVideoFrameCallback(step) : requestAnimationFrame(step);
      };
      step();
    });
  } finally {
    if (rec && rec.state !== "inactive") rec.stop();
    if (rec) await stopped;
    cleanup();
  }
  if (aborted()) throw new DOMException("Cancelled", "AbortError");
  if (failure) throw failure;
  o.onProgress?.(1);
  return new File(parts, clipFileName(name, clip, type.ext), { type: type.mime.split(";")[0] });
}

/** Where a clip is made in the browser: on the device (R1582, the render worker) or by the tab recorder. */
export type MadeWhere = "device" | "tab";
export type ExportClipOpts = RenderOpts & {
  onPhase?: (p: "render" | "upload", where?: MadeWhere) => void;
  /** "tab" skips the device and records in the tab, as before R1582. */
  prefer?: MadeWhere;
  /** Name the browser as the job's executor (the tab executor does; a server-rendered job keeps its own). */
  executor?: boolean;
  /** A fresh source link when the signed one runs out mid-render. */
  relink?: () => Promise<string>;
  /** R1590: the mode, switches and device read for this clip: copy, plain encode or full drawing, at the source's quality. */
  part?: PartPlan;
};

/** The tab recorder makes 9:16 only and no split screen. */
const tabCan = (c: Pick<ClipView, "aspect" | "reframe">) => c.aspect === "9:16" && c.reframe.mode !== "split";

/**
 * R1582: the clip made in this browser. On the device first (any aspect, split screen, faster than real time on most
 * computers); when the device can't, by the tab recorder if it can make this clip; otherwise the device's reason.
 */
async function renderInBrowser(src: string, clip: ClipView, sourceName: string, o: ExportClipOpts): Promise<{ file: File; where: MadeWhere; width: number; height: number; duration?: number; done: () => void }> {
  if (o.part && o.prefer !== "tab") {
    try {
      o.onPhase?.("render", "device");
      const r = await makePart(src, clip, sourceName, o.part, { cues: o.cues, style: o.style, pos: o.pos, font: o.font, onProgress: o.onProgress, signal: o.signal, relink: o.relink });
      return { file: r.file, where: "device", width: r.width, height: r.height, duration: r.duration, done: r.done };
    } catch (e) {
      if ((e as Error)?.name === "AbortError" || o.signal?.aborted) throw e;
      // The tab recorder only makes a 9:16 picture with subtitles; branding, music and cut pauses need the device.
      const e2 = o.part.config.enhance;
      if (!tabCan(clip) || clip.frame === "original" || (!o.part.config.raw && (e2.branding || e2.music || e2.silenceRemoval))) throw e;
      console.warn("[clipper] made in this tab instead of on the device:", (e as Error)?.message ?? e);
    }
    o.onPhase?.("render", "tab");
    const file = await renderClip(src, clip, sourceName, o);
    return { file, where: "tab", width: OUT_W, height: OUT_H, done: () => {} };
  }
  if (o.prefer !== "tab") {
    try {
      o.onPhase?.("render", "device");
      const source = await probeVideo(src);
      const r = await renderClipOnDevice(src, clip, sourceName, { source, cues: o.cues, style: o.style, pos: o.pos, font: o.font, onProgress: o.onProgress, signal: o.signal, relink: o.relink });
      return { file: r.file, where: "device", width: r.width, height: r.height, done: () => release(r) };
    } catch (e) {
      if ((e as Error)?.name === "AbortError" || o.signal?.aborted) throw e;
      if (!tabCan(clip)) throw e;
      // The tab recorder takes over; the reason stays visible for support (R1582 QA hid a missing file this way).
      console.warn("[clipper] made in this tab instead of on the device:", (e as Error)?.message ?? e);
    }
  }
  o.onPhase?.("render", "tab");
  const file = await renderClip(src, clip, sourceName, o);
  return { file, where: "tab", width: OUT_W, height: OUT_H, done: () => {} };
}

/** Render, upload as Media, report. Returns the clip as the server now has it. */
export async function exportClip(src: string, clip: ClipView, sourceName: string, o: ExportClipOpts): Promise<ClipView> {
  const executor = o.executor === false ? {} : { executor: "browser" };
  await api(`/api/clipper/clips/${clip.id}/render`, { method: "POST", json: { status: "rendering", ...executor } });
  const report = (body: unknown) => api<{ clip: ClipView }>(`/api/clipper/clips/${clip.id}/render`, { method: "POST", json: body });
  try {
    o.onPhase?.("render");
    const made = await renderInBrowser(src, clip, sourceName, o);
    let up: Awaited<ReturnType<typeof uploadVideo<{ id: string }>>>;
    try {
      o.onPhase?.("upload", made.where);
      up = await uploadVideo<{ id: string }>(made.file, (p) => o.onProgress?.(p), o.signal, { source: "clip", resumeKey: `clip:${clip.id}:${clip.updatedAt}`, cancelOnAbort: true });
    } finally {
      made.done();
    }
    await api(`/api/media/${up.media.id}`, { method: "PATCH", json: { duration: Math.round((made.duration ?? clip.end - clip.start) * 100) / 100, width: made.width, height: made.height } }).catch(() => null);
    try {
      return (await report({ status: "rendered", mediaId: up.media.id, ...executor })).clip;
    } catch (e) {
      // The clip was edited while it rendered: the file is for an older cut, so it goes to the bin (R1322 review #21).
      if (e instanceof ApiError && e.status === 409) await api(`/api/media/${up.media.id}`, { method: "DELETE" }).catch(() => null);
      throw e;
    }
  } catch (e) {
    // Stop is reported too, so the clip never stays "Exporting" (R1322 review #4).
    const stoppedByUser = (e as Error)?.name === "AbortError";
    const error = stoppedByUser ? "Stopped." : (e instanceof ApiError ? e.message : (e as Error)?.message) || "The render stopped.";
    await report({ status: "failed", error: error.slice(0, 500), ...executor }).catch(() => null);
    throw e;
  }
}

/* ------------------------------------------------------------------ R1363: server renders */

/** The calls the review screen makes against the R1361 routes. Each resolves when the server took the change. */
export const clipActions = {
  keep: (clipId: string, kept: boolean) => api(`/api/clipper/clips/${clipId}/keep`, { method: "POST", json: { kept } }),
  rejectCandidate: (candidateId: string) => api(`/api/clipper/candidates/${candidateId}`, { method: "POST", json: { action: "reject" } }),
  discard: (clipId: string) => api(`/api/clipper/clips/${clipId}`, { method: "DELETE" }),
  /** A suggestion becomes a clip and is rendered, without being kept. */
  renderCandidate: (candidateId: string) => api(`/api/clipper/candidates/${candidateId}`, { method: "POST", json: { action: "render" } }),
  approveCandidate: (candidateId: string) => api(`/api/clipper/candidates/${candidateId}`, { method: "POST", json: { action: "approve" } }),
  render: (clipId: string) => api(`/api/clipper/clips/${clipId}/render`, { method: "POST", json: { action: "start" } }),
  regenerate: (clipId: string, what: "copy" | "moment") => api(`/api/clipper/clips/${clipId}/regenerate`, { method: "POST", json: { what } }),
  retryFailed: (jobId: string) => api(`/api/clipper/jobs/${jobId}/render`, { method: "POST", json: { action: "retry_failed" } }),
  patch: (clipId: string, body: Record<string, unknown>) => api<{ clip: ClipView }>(`/api/clipper/clips/${clipId}`, { method: "PATCH", json: body }),
};

/** A poll read: no transcript, never from a cache. */
export const readJob = (jobId: string, signal?: AbortSignal) => api<JobDetail>(`/api/clipper/jobs/${jobId}`, { cache: "no-store", signal });

/** Only one clip plays at a time: a video that starts pauses every other clip video on the page. */
export function pauseOthers(el: HTMLVideoElement) {
  document.querySelectorAll<HTMLVideoElement>("video[data-clip-video]").forEach((v) => {
    if (v !== el && !v.paused) v.pause();
  });
}
