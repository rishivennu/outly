import "server-only";
import { randomUUID } from "node:crypto";
import { cpSync, createReadStream, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { GeneratedClip, Prisma } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { withFfmpeg } from "../media/ffmpeg-gate";
import { ffmpegTools } from "../media/probe";
import { storage, type StorageDriver } from "../storage";
import { purgeMedia, restoreMedia, trashMedia } from "../storage/lifecycle";
import { QuotaError, reserveUpload, sizeColumns } from "../storage/quota";
import type { Cue } from "../captions/cues";
import { cuesWithin } from "./executor-core";
import { encodeOrFallback, encoderFor } from "./encoder";
import { probeJson, readHwm, readMemory, runTool } from "./ffmpeg-run";
import { layoutOf, outSize, reframeOf, type Shot } from "./reframe-core";
import {
  MB,
  MEM_CHECK_MS,
  MEM_SHORT_REASON,
  MEM_WAIT_NOTE,
  OOM_REASON,
  OwnerLane,
  buildAss,
  failureReason,
  fallbackShots,
  judgeOutput,
  memoryStep,
  overLimit,
  reusedShots,
  type ShotCache,
  probeArgs,
  renderArgs,
  renderTimeoutMs,
  scrubTail,
  sourceInfo,
  stepDown,
  thumbArgs,
  type Encoder,
  type MemSample,
  type RenderSpec,
  type SourceInfo,
} from "./render-core";
import { RENDER_ATTEMPTS_MAX, aspectOf, subtitleOf } from "./settings-core";
import { renderer } from "./tools";

/**
 * R1361: the server render. One clip at a time per process (production has half a CPU): claim the clip, read the
 * source where it lives (a local path, or a signed URL ffmpeg reads with range requests, never a full download),
 * frame it (auto-reframe when asked), burn the subtitles, validate the file, store it with a thumbnail as the
 * creator's Media, and mark the clip rendered only when nothing about the cut changed meanwhile.
 * Cycle 3: it only runs where CLIPPER_RENDER_MODE is "inline"; it waits for free memory before it starts, is
 * stopped before the container runs out, and steps down a size on the next attempt.
 */

export const FONTS_DIR = resolve(process.cwd(), "lib/clipper/fonts");
const PROGRESS_EVERY_MS = 3_000;
const ALIVE_EVERY_MS = 30_000;
/** A rendered clip over this is refused (a 90 s 720x1280 clip at the capped bitrate is about 30 MB). */
export const MAX_CLIP_BYTES = 150 * 1024 * 1024;
/** How often a clip waiting for memory looks again. */
const MEM_RECHECK_MS = 15_000;
/** Clips one creator may hold in this process's line; the rest stay queued in the database for the sweep. */
export const LANE_PER_OWNER_MAX = 24;

export type RenderOutcome = { ok: true; mediaId: string } | { ok: false; reason: string; stale?: boolean; skipped?: boolean; retry?: boolean };

class RenderFail extends Error {
  constructor(public reason: string, public detail: string = "", public oom = false) {
    super(reason);
  }
}

const absolute = (u: string) => (/^https?:\/\//i.test(u) ? u : `${env.APP_URL.replace(/\/$/, "")}${u}`);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "clip";
const mb = (n: number | null | undefined) => (n == null ? null : Math.round(n / MB));

/** Every string in an event's data without URLs or server paths: the owner reads these through the events route. */
export function scrubbed(v: unknown): unknown {
  if (typeof v === "string") return scrubTail(v);
  if (Array.isArray(v)) return v.map(scrubbed);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubbed(x)]));
  return v;
}

/** Under the 4000 characters an event keeps, so a stored cache is never cut mid-JSON. */
const SHOT_CACHE_MAX = 3500;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

async function lastShots(clipId: string): Promise<ShotCache | null> {
  const e = await db.clipEvent.findFirst({ where: { clipId, type: "reframe_shots" }, orderBy: [{ at: "desc" }, { id: "desc" }], select: { data: true } }).catch(() => null);
  try {
    return e?.data ? (JSON.parse(e.data) as ShotCache) : null;
  } catch {
    return null;
  }
}

/**
 * The finished clip into storage without holding it in memory: a bucket driver (R2, S3) streams the file with its
 * exact length, the local driver pipes it to disk. Only a driver with neither (Supabase) gets one Buffer of it,
 * bounded by MAX_CLIP_BYTES, which the render checks before this.
 */
export async function uploadClip(s: Pick<StorageDriver, "put" | "putFile" | "localPath">, key: string, file: string): Promise<{ size: number }> {
  if (s.putFile) return s.putFile(key, file, "video/mp4", MAX_CLIP_BYTES);
  const body = s.localPath ? (Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>) : await readFile(file);
  return s.put(key, body, "video/mp4", MAX_CLIP_BYTES);
}

async function clipEvent(c: Pick<GeneratedClip, "id" | "jobId" | "ownerId">, type: string, data: unknown) {
  await db.clipEvent.create({ data: { jobId: c.jobId, clipId: c.id, ownerId: c.ownerId, type, data: JSON.stringify(scrubbed(data)).slice(0, 4000) } }).catch(() => {});
}

/** R1623: the creator hears once the last clip in line is settled, never once per clip. Not awaited for its answer, never fatal. */
const tellClips = (c: Pick<GeneratedClip, "jobId" | "ownerId">) => import("../notify-moments").then((m) => m.clipSettled(c.jobId, c.ownerId)).catch(() => null);

/**
 * A render nobody needs any more (superseded by a new one, made stale by an edit, or of a rejected clip) is deleted
 * for good at once, file and row, so it stops counting against storage. A file a post uses stays where it is.
 */
export async function binMedia(ownerId: string, mediaId: string | null | undefined) {
  if (!mediaId) return false;
  try {
    const r = await purgeMedia(ownerId, mediaId, new Date(), { note: "rerender", actor: "system" });
    return !r.alreadyGone;
  } catch (e) {
    if (!(e instanceof HttpError)) console.error("[clip-render] purge", mediaId, e);
    return false;
  }
}

/** The long side for this clip's next render: one step smaller after a render of it ran short of memory. */
async function longSideFor(clipId: string): Promise<number> {
  const last = await db.clipEvent.findFirst({ where: { clipId, type: { in: ["render_oom", "render_rendered"] } }, orderBy: [{ at: "desc" }, { id: "desc" }], select: { type: true, data: true } });
  if (last?.type !== "render_oom") return env.CLIPPER_OUT_LONG;
  const next = Number((safeJson(last.data) as { next?: unknown } | null)?.next);
  return Number.isFinite(next) && next >= 640 ? Math.min(next, env.CLIPPER_OUT_LONG) : env.CLIPPER_OUT_LONG;
}

/** Memory seen while ffmpeg ran: the container's working set and ffmpeg's own peak, for the event. */
class MemWatch {
  start: MemSample | null = readMemory();
  peak = this.start?.workingSet ?? null;
  hwm: number | null = null;
  check = (pid: number) => {
    const m = readMemory();
    if (m) this.peak = Math.max(this.peak ?? 0, m.workingSet);
    const h = readHwm(pid);
    if (h !== null) this.hwm = Math.max(this.hwm ?? 0, h);
    return overLimit(m);
  };
  view(long: number) {
    return { long, limitMb: mb(this.start?.limit), startWorkingSetMb: mb(this.start?.workingSet), peakWorkingSetMb: mb(this.peak), ffmpegHwmMb: mb(this.hwm) };
  }
}

/**
 * R1508: what ffprobe said about a source, kept a while in this process. Every clip of a job reads the same stored
 * file (a key is never written twice), so the second to fifth clip skip a probe over the network.
 */
const PROBE_KEEP_MS = 30 * 60_000;
const PROBE_KEEP_MAX = 16;
const probes = new Map<string, { at: number; info: SourceInfo }>();
const probeKey = (m: { id: string; storageKey: string; size: number; sizeBytes?: bigint | null }) => `${m.id}|${m.storageKey}|${m.sizeBytes ?? m.size}`;
function keptProbe(key: string): SourceInfo | null {
  const k = probes.get(key);
  if (!k || Date.now() - k.at > PROBE_KEEP_MS) return null;
  return k.info;
}
function keepProbe(key: string, info: SourceInfo) {
  probes.delete(key);
  probes.set(key, { at: Date.now(), info });
  while (probes.size > PROBE_KEEP_MAX) probes.delete(probes.keys().next().value!);
}

/** Renders one clip now. Never throws: every failure lands on the clip as renderStatus "failed" with a short reason. */
export async function renderClipNow(clipId: string): Promise<RenderOutcome> {
  if ((await renderer()) === "none") return { ok: false, reason: "This server does not render clips.", skipped: true };
  const tools = await ffmpegTools().catch(() => ({ ffmpeg: null, ffprobe: null }));
  if (!tools.ffmpeg || !tools.ffprobe) return { ok: false, reason: "This server cannot render clips (ffmpeg is not installed).", skipped: true };
  const c0 = await db.generatedClip.findUnique({ where: { id: clipId } });
  if (!c0 || c0.status === "discarded" || c0.deletedAt || (c0.renderStatus !== "pending" && c0.renderStatus !== "failed")) return { ok: false, reason: "Nothing to render.", skipped: true };
  const long = await longSideFor(c0.id);
  const now = new Date();
  // The claim: only a pending or failed clip, unchanged since it was read, becomes "rendering". Two workers (or a
  // click and the sweep) racing for the same clip: one wins, the other skips.
  const won = await db.generatedClip.updateMany({
    where: { id: c0.id, renderStatus: c0.renderStatus, updatedAt: c0.updatedAt, status: { not: "discarded" }, deletedAt: null },
    data: { renderStatus: "rendering", renderPhase: "analysing", renderProgress: 0, renderHeartbeatAt: now, renderError: null, renderAttempts: { increment: 1 } },
  });
  if (!won.count) return { ok: false, reason: "Another render has this clip.", skipped: true };
  const c = c0;
  const attempt = c0.renderAttempts + 1;
  // What this render is of. The final write only lands while the clip still says exactly this.
  const cap = { start: c.start, end: c.end, aspect: c.aspect, reframe: c.reframe, subtitle: c.subtitle };
  const work = mkdtempSync(join(tmpdir(), "outlly-clip-"));
  const ac = new AbortController();
  const mem = new MemWatch();
  let lastWrite = 0;
  const beat = async (data: Record<string, unknown>, force = false) => {
    const t = Date.now();
    if (!force && t - lastWrite < PROGRESS_EVERY_MS) return;
    lastWrite = t;
    await db.generatedClip.updateMany({ where: { id: c.id, renderStatus: "rendering" }, data: { ...data, renderHeartbeatAt: new Date(t) } }).catch(() => {});
  };
  const alive = setInterval(() => void beat({}, true), ALIVE_EVERY_MS);
  let made: { mediaId: string; keys: string[] } | null = null;
  // R1508: wall ms of each stage of this render (the event and the log line carry them).
  const stages: Record<string, number> = {};
  let lapAt = Date.now();
  const lap = (name: string) => {
    const n = Date.now();
    stages[name] = (stages[name] ?? 0) + (n - lapAt);
    lapAt = n;
  };
  try {
    const j = await db.clipJob.findUnique({ where: { id: c.jobId } });
    if (!j || j.status === "cancelled") throw new RenderFail("The clipper job was cancelled.");
    const src = j.mediaId ? await db.media.findFirst({ where: { id: j.mediaId, userId: c.ownerId } }) : null;
    if (!src || src.deletedAt || src.status === "uploading" || src.status === "failed") throw new RenderFail("The source video is gone or cannot be read.");
    const local = storage.localPath?.(src.storageKey);
    const duration = Math.round((c.end - c.start) * 1000) / 1000;
    const timeoutMs = renderTimeoutMs(duration);
    // A signed URL only has to outlive this render (the timeout covers analysis, render and the thumbnail).
    const input = local && existsSync(local) ? local : absolute(await storage.signedUrl(src.storageKey, Math.ceil(timeoutMs / 1000) + 300).catch(() => { throw new RenderFail("The source video is gone or cannot be read."); }));
    const pk = probeKey(src);
    let info = keptProbe(pk);
    if (!info) {
      const probed = await probeJson(tools.ffprobe, probeArgs(input));
      info = probed.json ? sourceInfo(probed.json) : null;
      if (!info) throw new RenderFail(probed.json ? "The source video is in a format the renderer cannot read." : failureReason(probed.run.stderrTail), probed.run.stderrTail);
      keepProbe(pk, info);
    }
    lap("probe");
    if (info.duration && c.start >= info.duration - 0.2) throw new RenderFail("The clip's times are outside the video.");
    if (info.duration && c.end > info.duration + 0.5) throw new RenderFail("The clip's times are outside the video.");
    const end = info.duration ? Math.min(c.end, info.duration) : c.end;
    const dur = Math.round((end - c.start) * 1000) / 1000;
    const aspect = aspectOf(c.aspect);
    const plan = reframeOf(safeJson(c.reframe));
    let shots: Shot[];
    let note: string | null = null;
    const here = { src: src.id, aspect, start: c.start, end };
    const reused = plan.mode === "auto" ? reusedShots(await lastShots(c.id), here) : null;
    if (reused) {
      shots = reused.shots;
      note = reused.note;
    } else if (plan.mode === "auto") {
      try {
        const m = await import("./auto-reframe");
        const r = await m.autoShots({ ffmpeg: tools.ffmpeg, input, start: c.start, end, width: info.width, height: info.height, aspect, signal: ac.signal });
        shots = r.shots;
        note = r.note || null;
        const cache: ShotCache = { ...here, shots: shots.map((s) => ({ from: r3(s.from), to: r3(s.to), layout: s.layout })), note };
        if (JSON.stringify(cache).length <= SHOT_CACHE_MAX) await clipEvent(c, "reframe_shots", cache);
      } catch (e) {
        console.error("[clip-render] auto-reframe", c.id, e);
        const fb = fallbackShots(info.width, info.height, aspect, dur);
        shots = fb.shots;
        note = fb.note;
      }
    } else shots = [{ from: 0, to: dur, layout: layoutOf(plan) }];
    lap("reframe");
    await beat({ renderPhase: "rendering", renderProgress: 0, ...(note !== null ? { reframeNote: note.slice(0, 200) } : {}) }, true);

    const { w: W, h: H } = outSize(aspect, long);
    const sub = subtitleOf(safeJson(c.subtitle), dur);
    let cues: Cue[] = sub.cues ?? [];
    if (!sub.cues && sub.burn) {
      const t = await db.clipTranscript.findUnique({ where: { jobId: c.jobId }, select: { cues: true } });
      cues = cuesWithin((safeJson(t?.cues) as Cue[] | null) ?? [], { start: c.start, end });
    }
    const ass = buildAss(sub, cues, W, H, aspect, dur);
    cpSync(FONTS_DIR, join(work, "fonts"), { recursive: true });
    if (ass) writeFileSync(join(work, "subs.ass"), ass, "utf8");
    const spec: RenderSpec = { input, output: "clip.mp4", src: info, start: c.start, end, aspect, shots, ass: ass ? "subs.ass" : null, fontsDir: "fonts" };
    const encode = { long, preset: env.CLIPPER_X264_PRESET, crf: env.CLIPPER_X264_CRF };
    const ffmpeg = tools.ffmpeg;
    const ffprobe = tools.ffprobe;
    const encodeWith = async (encoder: Encoder) => {
      const plan = renderArgs({ ...spec, encode: { ...encode, encoder } });
      const res = await runTool(ffmpeg, plan.args, {
        cwd: work,
        timeoutMs,
        signal: ac.signal,
        oomFirst: true,
        watch: { everyMs: MEM_CHECK_MS, check: mem.check },
        onProgress: (sec) => void beat({ renderProgress: Math.min(0.99, Math.max(0, sec / Math.max(0.1, dur))) }),
      });
      return { plan, res };
    };
    const out = join(work, "clip.mp4");
    /** One encode, and (on a clean exit) the finished file read back and judged. */
    const encodeChecked = async (encoder: Encoder) => {
      const { plan, res } = await encodeWith(encoder);
      if (res.code !== 0 || res.watched) return { plan, res, check: null, bad: null };
      const check = await probeJson(ffprobe, probeArgs(out));
      const bad = check.json ? judgeOutput(check.json, { width: plan.width, height: plan.height, duration: plan.duration }) : "The rendered file could not be read back.";
      return { plan, res, check, bad };
    };
    // R1508: a GPU that answered the test encode can still refuse a real one (driver, memory, a session limit) or
    // write a file that fails the checks; either way this clip, and the rest of this process, use libx264.
    const first = await encoderFor(ffmpeg);
    const encoded = await encodeOrFallback(
      first,
      encodeChecked,
      (x) => (x.res.watched || x.res.timedOut || x.res.aborted ? null : x.res.code !== 0 ? `exit ${x.res.code}: ${scrubTail(x.res.stderrTail.slice(-400))}` : x.bad),
      async (why) => {
        console.warn(`[clip-render] ${c.id}: ${first} failed (${why}), rendering again with libx264`);
        await beat({ renderProgress: 0 }, true);
      },
    );
    const { plan: r, res: run } = encoded;
    lap("encode");
    if (run.watched) throw new RenderFail(OOM_REASON, run.stderrTail, true);
    if (run.code !== 0) throw new RenderFail(failureReason(run.stderrTail, { timedOut: run.timedOut, code: run.code }), run.stderrTail);
    if (encoded.bad) throw new RenderFail(encoded.bad, encoded.check?.run.stderrTail);
    const size = statSync(out).size;
    if (size > MAX_CLIP_BYTES) throw new RenderFail("The rendered file came out too big.");
    const thumb = await runTool(tools.ffmpeg, thumbArgs("clip.mp4", "thumb.jpg", r.duration, aspect), { cwd: work, timeoutMs: 60_000, oomFirst: true });
    const hasThumb = thumb.code === 0 && existsSync(join(work, "thumb.jpg"));
    if (!hasThumb) console.warn("[clip-render] thumbnail", c.id, scrubTail(thumb.stderrTail.slice(-400)));

    lap("check");
    await beat({ renderPhase: "uploading", renderProgress: 1 }, true);
    const id = randomUUID();
    const key = `clips/${c.ownerId}/${id}.mp4`;
    const thumbKey = hasThumb ? `thumbs/${c.ownerId}/clip-${id}.jpg` : null;
    let media: { id: string; userId: string };
    try {
      // Not an upload: the monthly upload allowance and the per-file upload cap do not apply; storage room does.
      // R1373: a clip is filed where its source video is (same uploader, same workspace).
      const filed = { uploadedById: src.uploadedById, workspaceKey: src.workspaceKey };
      media = await reserveUpload(
        c.ownerId,
        size,
        (tx) => tx.media.create({ data: { userId: c.ownerId, originalFilename: `${slug(c.title)}.mp4`, storageKey: key, mimeType: "video/mp4", ...sizeColumns(size), duration: r.duration, width: r.width, height: r.height, status: "uploading", ...filed } }),
        new Date(),
        { upload: false },
      );
    } catch (e) {
      if (e instanceof QuotaError) throw new RenderFail("Your storage is full. Free some space or upgrade, then render again.", e.message);
      throw e;
    }
    made = { mediaId: media.id, keys: [key, ...(thumbKey ? [thumbKey] : [])] };
    try {
      await uploadClip(storage, key, out);
      if (thumbKey) await storage.put(thumbKey, await readFile(join(work, "thumb.jpg")), "image/jpeg");
    } catch (e) {
      throw new RenderFail("The finished clip could not be uploaded to storage.", String((e as Error)?.message ?? e));
    }
    await db.media.update({ where: { id: media.id }, data: { status: "ready", ...(thumbKey ? { thumbnailKey: thumbKey } : {}) } });
    const keepMade = made;
    made = null;
    lap("upload");
    console.info(`[clip-render] ${c.id} rendered ${r.duration}s with ${r.encoder} in ${Object.entries(stages).map(([k, v]) => `${k} ${v}ms`).join(", ")}`);

    const done = await db.generatedClip.updateMany({
      where: { id: c.id, renderStatus: "rendering", status: { not: "discarded" }, deletedAt: null, ...cap },
      data: { renderStatus: "rendered", renderPhase: null, renderProgress: 1, renderError: null, renderedAt: new Date(), renderHeartbeatAt: new Date(), mediaId: media.id },
    });
    if (!done.count && (await keepDeletedRender(c, media.id, cap))) {
      if (c.mediaId && c.mediaId !== media.id) await binMedia(c.ownerId, c.mediaId);
      await clipEvent(c, "render_rendered", { mediaId: media.id, executor: "server", ms: run.ms, width: r.width, height: r.height, duration: r.duration, size, shots: shots.length, note, mem: mem.view(long), encoder: r.encoder, stages, deleted: true });
      return { ok: true, mediaId: media.id };
    }
    if (!done.count) {
      // Edited (or discarded) while it rendered: this file shows the old cut, or nobody will see it. It is deleted, the clip stays as the edit left it.
      await binMedia(c.ownerId, keepMade.mediaId);
      await db.generatedClip.updateMany({ where: { id: c.id, renderStatus: "rendering" }, data: { renderStatus: "pending", renderPhase: null, renderProgress: 0 } });
      await clipEvent(c, "render_stale", { mediaId: media.id });
      return { ok: false, reason: "The clip changed while it rendered.", stale: true };
    }
    if (c.mediaId && c.mediaId !== media.id) await binMedia(c.ownerId, c.mediaId);
    await clipEvent(c, "render_rendered", { mediaId: media.id, executor: "server", ms: run.ms, width: r.width, height: r.height, duration: r.duration, size, shots: shots.length, note, mem: mem.view(long), encoder: r.encoder, stages });
    await tellClips(c);
    return { ok: true, mediaId: media.id };
  } catch (e) {
    const fail = e instanceof RenderFail ? e : new RenderFail(/enospc|no space/i.test(String((e as Error)?.message)) ? "The server ran out of disk space while rendering." : "The render failed.", String((e as Error)?.stack ?? e));
    console.error(`[clip-render] ${c.id} failed: ${fail.reason}`, scrubTail(fail.detail.slice(-1500)));
    if (made) {
      await db.media.deleteMany({ where: { id: made.mediaId, status: "uploading" } }).catch(() => {});
      for (const k of made.keys) await storage.remove(k).catch(() => {});
    }
    const next = fail.oom ? stepDown(long) : null;
    if (fail.oom && next && attempt < RENDER_ATTEMPTS_MAX) {
      // Stopped before the container ran out: back in line at the next size down, without the creator doing anything.
      const back = await db.generatedClip.updateMany({ where: { id: c.id, renderStatus: "rendering" }, data: { renderStatus: "pending", renderPhase: "queued", renderProgress: 0, renderError: null, renderHeartbeatAt: new Date() } }).catch(() => ({ count: 0 }));
      await clipEvent(c, "render_oom", { error: fail.reason, executor: "server", next, attempt, mem: mem.view(long) });
      return { ok: false, reason: fail.reason, retry: back.count > 0 };
    }
    await db.generatedClip.updateMany({ where: { id: c.id, renderStatus: "rendering" }, data: { renderStatus: "failed", renderPhase: null, renderError: fail.reason.slice(0, 300) } }).catch(() => {});
    await clipEvent(c, fail.oom ? "render_oom" : "render_failed", { error: fail.reason, executor: "server", stderr: fail.detail.slice(-2500), ...(fail.oom ? { next: next ?? long, attempt } : {}), mem: mem.view(long) });
    await tellClips(c);
    return { ok: false, reason: fail.reason };
  } finally {
    clearInterval(alive);
    ac.abort();
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * R1476 review: a clip deleted from Clipper while it rendered keeps the finished file, in Trash with the clip, so its
 * Undo (or Keep in Storage) brings it back rendered. Only when the clip is otherwise unchanged (same cut, not
 * discarded); an edit still makes the file stale.
 */
export async function keepDeletedRender(c: GeneratedClip, mediaId: string, cap: Prisma.GeneratedClipWhereInput): Promise<boolean> {
  const at = new Date();
  const linked = await db.generatedClip.updateMany({
    where: { id: c.id, renderStatus: "rendering", status: { not: "discarded" }, deletedAt: { not: null }, ...cap },
    data: { renderStatus: "rendered", renderPhase: null, renderProgress: 1, renderError: null, renderedAt: at, renderHeartbeatAt: at, mediaId },
  });
  if (!linked.count) return false;
  const row = await db.generatedClip.findUnique({ where: { id: c.id }, select: { deletedAt: true } });
  await trashMedia(c.ownerId, mediaId, row?.deletedAt ?? at).catch((e) => console.error("[clip-render] trash deleted render", c.id, e));
  // An Undo that landed between the link and the trash finds the file still active; put it back if so.
  if (!(await db.generatedClip.count({ where: { id: c.id, deletedAt: { not: null } } }))) await restoreMedia(c.ownerId, mediaId).catch(() => null);
  return true;
}

function safeJson(s: string | null | undefined): unknown {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ the lane */

type Lane = { line: OwnerLane; running: string | null; onSettled?: (clipId: string) => Promise<void> };
const g = globalThis as unknown as { __clipLane?: Lane };
const lane = (): Lane => {
  const l = g.__clipLane;
  if (l && l.line instanceof OwnerLane) return l;
  return (g.__clipLane = { line: new OwnerLane(LANE_PER_OWNER_MAX), running: null });
};

/** Clips this process is rendering or holding in line (the sweep leaves them alone). */
export const inLane = (clipId: string) => lane().running === clipId || lane().line.has(clipId);

/**
 * Puts a clip in this process's render line and returns (the queue job ends, so the cron sweep's settle() never
 * waits on a long render). One render runs at a time, creators take turns, and the same clip twice is one entry.
 */
export async function queueRender(clipId: string, onSettled?: (clipId: string) => Promise<void>) {
  const l = lane();
  if (onSettled) l.onSettled = onSettled;
  if (inLane(clipId)) return;
  const c = await db.generatedClip.findUnique({ where: { id: clipId }, select: { ownerId: true } });
  if (!c) return;
  // Over the per-owner cap the clip stays pending + queued in the database; sweepRenders offers it again later.
  if (!l.line.add(c.ownerId, clipId)) return;
  void pump();
}

/** Waits for the memory to start one render, inside the ffmpeg gate so no other ffmpeg starts meanwhile. */
async function renderWhenRoom(id: string): Promise<RenderOutcome> {
  const need = env.CLIPPER_MEM_NEED_MB * MB;
  const since = Date.now();
  let noted = false;
  for (;;) {
    const seen = { step: "start" as ReturnType<typeof memoryStep> };
    const out = await withFfmpeg(async () => {
      seen.step = memoryStep(readMemory(), need, Date.now() - since);
      return seen.step === "start" ? renderClipNow(id) : null;
    });
    if (out) return out;
    if (seen.step === "give_up") {
      const n = await db.generatedClip.updateMany({ where: { id, renderStatus: "pending" }, data: { renderStatus: "failed", renderPhase: null, renderError: MEM_SHORT_REASON } });
      if (n.count) {
        const c = await db.generatedClip.findUnique({ where: { id }, select: { id: true, jobId: true, ownerId: true } });
        if (c) await clipEvent(c, "render_failed", { error: MEM_SHORT_REASON, executor: "server", waitedMs: Date.now() - since, mem: { needMb: env.CLIPPER_MEM_NEED_MB } });
      }
      return { ok: false, reason: MEM_SHORT_REASON };
    }
    if (!noted) {
      // The clip stays queued and keeps its attempts; the note is what the card shows meanwhile.
      noted = true;
      await db.generatedClip.updateMany({ where: { id, renderStatus: "pending" }, data: { renderError: MEM_WAIT_NOTE } }).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, MEM_RECHECK_MS));
    await db.generatedClip.updateMany({ where: { id, renderStatus: "pending" }, data: { renderHeartbeatAt: new Date() } }).catch(() => {});
  }
}

async function pump() {
  const l = lane();
  if (l.running) return;
  for (let id = l.line.take(); id; id = l.line.take()) {
    l.running = id;
    let again = false;
    try {
      const r = await renderWhenRoom(id);
      if (!r.ok && !r.skipped) console.warn(`[clip-render] ${id}: ${r.reason}`);
      again = !r.ok && !!r.retry;
    } catch (e) {
      console.error("[clip-render] lane", id, e);
    } finally {
      l.running = null;
    }
    if (again) {
      const c = await db.generatedClip.findUnique({ where: { id }, select: { ownerId: true } }).catch(() => null);
      if (c) l.line.add(c.ownerId, id);
      continue;
    }
    await l.onSettled?.(id).catch((e) => console.error("[clip-render] settle", id, e));
  }
}
