"use client";
import { api, ApiError } from "./api";
import { exportClip, prepareJob, readJob, setParts } from "./clipper";
import { partCapP, scanSource, type PartPlan } from "./clipper-split";
import { needsTranscript, type ModeConfig } from "../clipper/modes-core";
import type { ClipView, JobDetail, JobView } from "../clipper/jobs";
import type { SeriesStage } from "@/components/clipper/setup-core";

/**
 * R1590: a Sequential Split or Manual Clipping run in this tab, start to end: the job started (and listened to only
 * when subtitles, post captions or hashtags need the words), its parts set, then each part made on this device and
 * saved to the Media Library, one at a time. A part that fails is reported and the rest carry on; a part already made
 * is never made again, so running it again after a stop, a crash or a reload finishes what is left.
 */

export type SeriesEvent = { stage: SeriesStage; p: number; done: number; total: number; name: string | null };
export type SeriesFailure = { clipId: string; name: string; message: string };
export type SeriesOutcome = { detail: JobDetail; failed: SeriesFailure[]; made: number };

/** The parts chosen on the setup screen, kept in this browser until the server has them, so a stopped run can resume. */
const partsKey = (jobId: string) => `outlly:clipper-parts:${jobId}`;
export function keepChosenParts(jobId: string, parts: readonly { start: number; end: number }[]) {
  try {
    localStorage.setItem(partsKey(jobId), JSON.stringify(parts.map((p) => ({ start: p.start, end: p.end }))));
  } catch {
    /* private mode: a resume falls back to the settings */
  }
}
export function chosenParts(jobId: string): { start: number; end: number }[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(partsKey(jobId)) ?? "null") as unknown;
    if (!Array.isArray(v)) return null;
    const out = v.filter((p): p is { start: number; end: number } => !!p && Number.isFinite(p.start) && Number.isFinite(p.end));
    return out.length ? out : null;
  } catch {
    return null;
  }
}
const dropChosenParts = (jobId: string) => {
  try {
    localStorage.removeItem(partsKey(jobId));
  } catch {
    /* nothing kept */
  }
};

/** The mode, switches and frame a job was made with (the server cleaned them when it took the job). */
export function configOfJob(job: Pick<JobView, "settings">): ModeConfig {
  const s = job.settings;
  return { mode: s.mode, enhance: s.enhance, raw: s.raw, output: s.output };
}

/** The parts of a job in watching order, and the ones still to make. */
export function seriesClips(clips: readonly ClipView[]) {
  const parts = clips.filter((c) => c.seq !== null && c.status !== "discarded").sort((a, b) => a.seq! - b.seq!);
  return { parts, todo: parts.filter((c) => c.renderStatus !== "rendered") };
}

/** Needs the run to set parts (the server has none yet). */
export const needsParts = (job: Pick<JobView, "status" | "stage">) => job.status === "queued" || (job.status === "running" && (job.stage === "transcribe" || job.stage === "detect"));

export async function runSeries(o: {
  job: JobView;
  /** The creator's file while it is open here, else the source's signed link. */
  src: Blob | string;
  /** The device read's key (shared with the setup screen, so the file is read once). */
  scanKey: string;
  /** The parts to set; null when the job already has them. */
  parts: { start: number; end: number }[] | null;
  maxP: number;
  sourceName: string;
  source: { width: number; height: number; duration: number };
  signal: AbortSignal;
  onJob: (j: JobView) => void;
  onEvent: (e: SeriesEvent) => void;
  /** A fresh source link when the signed one runs out mid-run. */
  relink?: () => Promise<string>;
  /** Only these clips (a retry of some parts). */
  only?: readonly string[];
}): Promise<SeriesOutcome> {
  const config = configOfJob(o.job);
  const listen = needsTranscript(config);
  const stop = () => {
    if (o.signal.aborted) throw new DOMException("Cancelled", "AbortError");
  };
  let job = o.job;

  if (needsParts(job)) {
    const parts = o.parts ?? chosenParts(job.id);
    if (!parts?.length) throw new Error("The parts you set weren't kept in this browser. Start again from the video.");
    keepChosenParts(job.id, parts);
    o.onEvent({ stage: listen ? "transcribe" : "read", p: 0, done: 0, total: parts.length, name: null });
    await prepareJob(job, o.src, {
      transcribe: listen,
      signal: o.signal,
      onJob: (j) => {
        job = j;
        o.onJob(j);
      },
      onProgress: (p) => o.onEvent({ stage: listen ? "transcribe" : "read", p, done: 0, total: parts.length, name: null }),
    });
    stop();
    o.onEvent({ stage: "split", p: 0, done: 0, total: parts.length, name: null });
    const r = await setParts(job.id, parts);
    job = r.job;
    o.onJob(r.job);
    dropChosenParts(job.id);
  }
  stop();

  let detail = await readJob(job.id, o.signal);
  const { parts, todo: all } = seriesClips(detail.clips);
  const todo = o.only ? all.filter((c) => o.only!.includes(c.id)) : all;
  const total = parts.length;
  let done = total - all.length;
  o.onEvent({ stage: "parts", p: total ? done / total : 0, done, total, name: todo[0]?.title ?? null });
  if (!todo.length) return { detail, failed: [], made: 0 };

  // What every part shares: the device's limit, the device read, the music track.
  const [capP, scan, music] = await Promise.all([
    partCapP(o.maxP),
    scanSource(o.scanKey, typeof o.src === "string" ? { kind: "url", id: job.mediaId ?? job.id, url: o.src } : { kind: "blob", blob: o.src }, { levels: config.enhance.silenceRemoval, signal: o.signal, relink: o.relink }),
    musicFor(job, config),
  ]);
  stop();
  const plan: PartPlan = { config, scan, capP, source: o.source, file: typeof o.src === "string" ? null : o.src, mediaId: job.mediaId ?? "", brand: job.settings.brandText ?? "", music };
  const url = typeof o.src === "string" ? o.src : URL.createObjectURL(o.src);
  const failed: SeriesFailure[] = [];
  let made = 0;
  try {
    for (const c of todo) {
      stop();
      const base = done;
      o.onEvent({ stage: "parts", p: base / total, done: base, total, name: c.title });
      try {
        await exportClip(url, c, o.sourceName, {
          cues: c.subtitle.burn && !config.raw ? c.cues.map((q) => ({ start: q.start + c.start, end: q.end + c.start, text: q.text })) : null,
          style: c.subtitle.style,
          pos: c.subtitle.pos,
          signal: o.signal,
          relink: o.relink,
          part: plan,
          onProgress: (p) => o.onEvent({ stage: "parts", p: (base + Math.min(0.99, p)) / total, done: base, total, name: c.title }),
        });
        made++;
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || o.signal.aborted) throw e;
        // A full library is the plan's limit, not this part's fault: the rest would fail the same way.
        if (e instanceof ApiError && e.status === 402) throw e;
        failed.push({ clipId: c.id, name: c.title, message: e instanceof ApiError ? e.message : (e as Error)?.message || "This part stopped." });
      }
      done++;
    }
  } finally {
    if (typeof o.src !== "string") URL.revokeObjectURL(url);
  }
  o.onEvent({ stage: "parts", p: 1, done, total, name: null });
  detail = await readJob(job.id);
  return { detail, failed, made };
}

/** The background music's link and length, when the job has music on. */
async function musicFor(job: JobView, config: ModeConfig): Promise<PartPlan["music"]> {
  const m = job.settings.music;
  if (!config.enhance.music || config.raw || !m?.mediaId) return null;
  const r = await api<{ media: { url: string | null; duration: number | null } }>(`/api/media/${m.mediaId}`).catch(() => null);
  if (!r?.media.url || !(r.media.duration && r.media.duration > 0)) throw new Error("The background music track isn't in your Media Library any more. Pick another one, or turn music off.");
  return { url: r.media.url, duration: r.media.duration, volume: m.volume };
}
