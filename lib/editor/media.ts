import "server-only";
import { createReadStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { EditorProxy, Media } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { storage } from "../storage";
import { ffmpegTools } from "../media/probe";
import { canReachMedia } from "../media/reach";
import { PREVIEW_TTL_S, signedOrNull } from "../media/preview";
import { mediaView } from "../services";
import { probeJson, runTool } from "../clipper/ffmpeg-run";
import { failureReason, fpsNumber, scrubTail, sourceInfo } from "../clipper/render-core";
import { formatForMime, type MediaFact } from "./export-core";
import {
  PROXY_ATTEMPTS_MAX, PROXY_STALL_MS, WAVE_RATE, kindOfMime, mediaProbeArgs, peakReader, proxyArgs, proxyKeys, rotationOf, stripArgs, stripLayout, waveArgs,
  type EditorMediaView, type MediaInfo,
} from "./media-core";

/**
 * R1564: the Editor's working copies of a library file (lib/editor/media-core.ts says what each one is), made by
 * ffmpeg on the server and kept next to the original in storage under `editor/`.
 *
 * One EditorProxy row per file. It is queued when a project first uses the file (lib/editor/projects.ts) and when
 * the Editor asks for a file that has none (GET /api/editor/media/[id]). Where the work runs follows the Clipper's
 * render mode: "inline" (a developer's machine) does it in this process, one file at a time; "job" (production)
 * wakes the render worker, which drains the queue (app/api/internal/clipper/worker); "off" leaves the row queued
 * and the Editor plays the original. A row whose worker went quiet is queued again by the sweep, three tries at most.
 *
 * The copies are not library files: they have no Media row, do not count against storage, and go when their file does.
 */

const PROXY_TIMEOUT_MS = 30 * 60_000;
const SIDE_TIMEOUT_MS = 5 * 60_000;
const BEAT_EVERY_MS = 10_000;
/** A photo larger than this is not read into memory just to learn its size. */
const IMAGE_READ_MAX = 64 * 1024 * 1024;

/** A reason a person can act on; anything else is logged and shown as a plain "try again". */
export class MediaProblem extends Error {
  /** True when trying again cannot help (the file is gone, or is a kind ffmpeg is not given). */
  final: boolean;
  constructor(message: string, final = true) {
    super(message);
    this.final = final;
  }
}

const absolute = (u: string) => (/^https?:\/\//i.test(u) ? u : `${env.APP_URL.replace(/\/$/, "")}${u}`);

/** Where ffmpeg reads a stored file from: this server's disk when it is there, else a signed address. */
export async function sourceFor(key: string, ttlSec: number): Promise<string> {
  const local = storage.localPath?.(key);
  if (local && existsSync(local)) return local;
  return absolute(
    await storage.signedUrl(key, ttlSec).catch(() => {
      throw new MediaProblem("The file is gone or can't be read.");
    }),
  );
}

async function readAll(key: string): Promise<Buffer> {
  const { stream, size } = await storage.read(key);
  if (size > IMAGE_READ_MAX) {
    stream.destroy();
    throw new MediaProblem("That picture is too large to use in the Editor.");
  }
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

type Stored = Pick<Media, "id" | "storageKey" | "mimeType" | "duration" | "width" | "height">;

/** What a file is, read from the file itself (the library's own numbers are a fallback, never the source). */
export async function readInfo(m: Stored, ffprobe: string | null): Promise<Omit<MediaInfo, "strip">> {
  const kind = kindOfMime(m.mimeType);
  if (kind === "image") {
    const sharp = (await import("sharp")).default;
    const meta = await sharp(await readAll(m.storageKey)).metadata();
    const turned = (meta.orientation ?? 1) >= 5;
    const w = meta.width ?? m.width ?? null;
    const h = meta.height ?? m.height ?? null;
    return { kind, width: turned ? h : w, height: turned ? w : h, duration: null, fps: null, rotation: 0, hasAudio: false, hasAlpha: !!meta.hasAlpha };
  }
  const format = formatForMime(m.mimeType);
  if (!format) throw new MediaProblem("This kind of file can't be used in the Editor yet.");
  if (!ffprobe) throw new MediaProblem("This server can't read video files right now.", false);
  const input = await sourceFor(m.storageKey, 600);
  const p = await probeJson(ffprobe, mediaProbeArgs(input, format), 60_000);
  if (!p.json) {
    console.warn("[editor-media] probe", m.id, scrubTail(p.run.stderrTail.slice(-400)));
    throw new MediaProblem("The file can't be read. It may be damaged; upload it again.", p.run.timedOut ? false : true);
  }
  const d = Number(p.json.format?.duration);
  const duration = Number.isFinite(d) && d > 0 ? d : (m.duration ?? null);
  const hasAudio = (p.json.streams ?? []).some((s) => s.codec_type === "audio");
  if (kind === "audio") {
    if (!hasAudio) throw new MediaProblem("That file has no sound in it.");
    return { kind, width: null, height: null, duration, fps: null, rotation: 0, hasAudio: true };
  }
  const v = sourceInfo(p.json);
  if (!v) throw new MediaProblem("That file has no picture in it.");
  const fps = fpsNumber(v.fps);
  return { kind, width: v.width, height: v.height, duration: v.duration ?? duration, fps: fps > 0 ? Math.round(fps * 1000) / 1000 : null, rotation: rotationOf(p.json), hasAudio: v.hasAudio };
}

/** The same facts as the export planner wants them (lib/editor/export-core.ts). */
export function factOf(m: Pick<Media, "mimeType">, info: Pick<MediaInfo, "kind" | "width" | "height" | "duration" | "hasAudio" | "hasAlpha">): MediaFact {
  return { kind: info.kind, width: info.width ?? 0, height: info.height ?? 0, durationUs: info.duration === null ? null : Math.round(info.duration * 1_000_000), hasAudio: info.hasAudio, hasAlpha: info.hasAlpha, format: formatForMime(m.mimeType) ?? undefined };
}

export function parseInfo(raw: string): MediaInfo | null {
  try {
    const j = JSON.parse(raw) as Partial<MediaInfo>;
    return j && typeof j === "object" && (j.kind === "video" || j.kind === "image" || j.kind === "audio") ? ({ width: null, height: null, duration: null, fps: null, rotation: 0, hasAudio: false, strip: null, ...j } as MediaInfo) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ one line for ffmpeg */

let tail: Promise<unknown> = Promise.resolve();
/** The Editor's ffmpeg work in this process runs one job at a time, in the order it was asked for. */
export function editorLane<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.catch(() => {});
  return run;
}
/** Resolves once everything asked for so far has run (tests). */
export const laneIdle = () => tail.then(() => {});

async function putFile(key: string, file: string, type: string) {
  if (storage.putFile) return storage.putFile(key, file, type);
  const body = storage.localPath ? (Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>) : await readFile(file);
  return storage.put(key, body, type);
}

async function peaksOf(file: string): Promise<number[]> {
  const r = peakReader();
  for await (const c of createReadStream(file)) r.push(c as Buffer);
  return r.end();
}

/* ------------------------------------------------------------------ making the copies */

/** Makes one file's copies. False when the row was not this call's to take (someone else has it, or it is done). */
export async function runProxy(id: string): Promise<boolean> {
  const took = await db.editorProxy.updateMany({ where: { id, status: "queued" }, data: { status: "running", attempts: { increment: 1 }, heartbeatAt: new Date(), error: null } });
  if (!took.count) return false;
  const row = await db.editorProxy.findUnique({ where: { id } });
  if (!row) return false;
  const work = mkdtempSync(join(tmpdir(), "editor-proxy-"));
  const keys = proxyKeys(row.ownerId, row.mediaId);
  let last = Date.now();
  const beat = () => {
    if (Date.now() - last < BEAT_EVERY_MS) return;
    last = Date.now();
    void db.editorProxy.updateMany({ where: { id, status: "running" }, data: { heartbeatAt: new Date() } }).catch(() => {});
  };
  try {
    const m = await db.media.findFirst({ where: { id: row.mediaId, userId: row.ownerId, deletedAt: null } });
    if (!m || m.originalGoneAt) throw new MediaProblem("The file is no longer in your library.");
    if (m.status !== "ready") throw new MediaProblem("The file hasn't finished uploading.", false);
    const tools = await ffmpegTools();
    const base = await readInfo(m, tools.ffprobe);
    const info: MediaInfo = { ...base, strip: null };
    const made: { proxyKey?: string; stripKey?: string; waveKey?: string } = {};
    if (base.kind !== "image") {
      const format = formatForMime(m.mimeType)!;
      if (!tools.ffmpeg) throw new MediaProblem("This server can't read video files right now.", false);
      const input = await sourceFor(m.storageKey, Math.ceil(PROXY_TIMEOUT_MS / 1000) + 300);
      let sound = input;
      let soundFormat = format;
      if (base.kind === "video") {
        const out = join(work, "proxy.mp4");
        const r = await runTool(tools.ffmpeg, proxyArgs(input, format, out, { width: base.width!, height: base.height!, hasAudio: base.hasAudio }), { timeoutMs: PROXY_TIMEOUT_MS, onProgress: beat, oomFirst: true });
        if (r.code !== 0 || !existsSync(out)) {
          console.warn("[editor-media] proxy", m.id, scrubTail(r.stderrTail.slice(-600)));
          throw new MediaProblem(failureReason(r.stderrTail, { timedOut: r.timedOut, code: r.code }), false);
        }
        await putFile(keys.proxy, out, "video/mp4");
        made.proxyKey = keys.proxy;
        sound = out;
        soundFormat = "mov";
        const strip = stripLayout(base.duration ?? 1, base.width!, base.height!);
        const sheet = join(work, "strip.jpg");
        const s = await runTool(tools.ffmpeg, stripArgs(out, sheet, strip), { timeoutMs: SIDE_TIMEOUT_MS, oomFirst: true });
        if (s.code === 0 && existsSync(sheet)) {
          await storage.put(keys.strip, await readFile(sheet), "image/jpeg");
          made.stripKey = keys.strip;
          info.strip = strip;
        } else console.warn("[editor-media] strip", m.id, scrubTail(s.stderrTail.slice(-400)));
        beat();
      }
      if (base.hasAudio) {
        const raw = join(work, "wave.raw");
        const w = await runTool(tools.ffmpeg, waveArgs(sound, soundFormat, raw), { timeoutMs: SIDE_TIMEOUT_MS, onProgress: beat, oomFirst: true });
        if (w.code === 0 && existsSync(raw)) {
          await storage.put(keys.wave, Buffer.from(JSON.stringify({ rate: WAVE_RATE, peaks: await peaksOf(raw) })), "application/json");
          made.waveKey = keys.wave;
        } else console.warn("[editor-media] waveform", m.id, scrubTail(w.stderrTail.slice(-400)));
      }
    }
    await db.editorProxy.updateMany({ where: { id, status: "running" }, data: { status: "ready", proxyKey: made.proxyKey ?? null, stripKey: made.stripKey ?? null, waveKey: made.waveKey ?? null, info: JSON.stringify(info), error: null, heartbeatAt: new Date() } });
    return true;
  } catch (e) {
    const known = e instanceof MediaProblem;
    if (!known) console.error("[editor-media] proxy", row.mediaId, scrubTail(String((e as Error)?.message ?? e).slice(-600)));
    const again = !(known && e.final) && row.attempts < PROXY_ATTEMPTS_MAX;
    await db.editorProxy
      .updateMany({ where: { id, status: "running" }, data: { status: again ? "queued" : "failed", error: known ? e.message : "The preview copy couldn't be made. Try again.", heartbeatAt: new Date() } })
      .catch(() => {});
    return true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Runs every queued file here, oldest first, until none is left or `deadline` passes. Returns how many it ran. */
export async function drainProxies(deadline = Date.now() + 10 * 60_000): Promise<number> {
  let n = 0;
  const seen = new Map<string, number>();
  for (;;) {
    if (Date.now() > deadline) return n;
    const skip = [...seen].filter(([, tries]) => tries >= PROXY_ATTEMPTS_MAX).map(([id]) => id);
    const next = await db.editorProxy.findFirst({ where: { status: "queued", ...(skip.length ? { id: { notIn: skip } } : {}) }, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], select: { id: true } });
    if (!next) return n;
    seen.set(next.id, (seen.get(next.id) ?? 0) + 1);
    if (await editorLane(() => runProxy(next.id))) n++;
  }
}

/** Starts the queued work wherever this deployment runs ffmpeg. Never throws; never waits for the work. */
export async function kickEditor(reason: string): Promise<void> {
  // Tests run the queue themselves (drainProxies, drainExports), so no work outlives the test that started it.
  if (env.NODE_ENV === "test") return;
  try {
    const { hostMode, isWorkerProcess, requestWorker } = await import("../clipper/worker");
    const mode = hostMode();
    if (mode === "inline") void import("./export").then((m) => m.drainEditor()).catch((e) => console.error("[editor] inline drain", scrubTail(String((e as Error)?.message ?? e))));
    else if (mode === "job" && !isWorkerProcess()) void requestWorker(reason).catch(() => null);
  } catch (e) {
    console.error("[editor] kick", scrubTail(String((e as Error)?.message ?? e)));
  }
}

/** A row for each of these files that has none yet (the owner's own, live files only), then the work is started. */
export async function queueProxies(ownerId: string, mediaIds: readonly string[]): Promise<number> {
  const ids = [...new Set(mediaIds)].slice(0, 200);
  if (!ids.length) return 0;
  const have = new Set((await db.editorProxy.findMany({ where: { mediaId: { in: ids } }, select: { mediaId: true } })).map((r) => r.mediaId));
  const fresh = ids.filter((i) => !have.has(i));
  if (!fresh.length) return 0;
  const mine = await db.media.findMany({ where: { id: { in: fresh }, userId: ownerId, deletedAt: null, status: "ready", originalGoneAt: null }, select: { id: true } });
  let n = 0;
  for (const m of mine) {
    // Two saves at once: the second insert meets the unique mediaId and is dropped.
    await db.editorProxy.create({ data: { mediaId: m.id, ownerId } }).then(() => n++, () => {});
  }
  if (n) await kickEditor("editor");
  return n;
}

/* ------------------------------------------------------------------ what the Editor asks for */

const gone = () => new HttpError(404, "We couldn't find that file.", "NOT_FOUND");

async function reachable(ownerId: string, mediaId: string): Promise<Media> {
  const m = await db.media.findFirst({ where: { id: mediaId, userId: ownerId, deletedAt: null } });
  // A file filed under a workspace this person may not enter answers the same 404 as one that does not exist.
  if (!m || !(await canReachMedia(ownerId, m))) throw gone();
  return m;
}

const view = async (m: Media, row: EditorProxy | null, status: EditorMediaView["status"]): Promise<EditorMediaView> => {
  const info = row ? parseInfo(row.info) : null;
  const ready = row?.status === "ready";
  const [file, proxyUrl, stripUrl, waveformUrl] = await Promise.all([
    mediaView(m),
    ready && row.proxyKey ? signedOrNull(row.proxyKey, PREVIEW_TTL_S) : null,
    ready && row.stripKey ? signedOrNull(row.stripKey, PREVIEW_TTL_S) : null,
    ready && row.waveKey ? signedOrNull(row.waveKey, PREVIEW_TTL_S) : null,
  ]);
  const kind = info?.kind ?? kindOfMime(m.mimeType);
  return {
    id: m.id,
    kind,
    width: info?.width ?? m.width ?? null,
    height: info?.height ?? m.height ?? null,
    duration: info?.duration ?? m.duration ?? null,
    fps: info?.fps ?? null,
    rotation: info?.rotation ?? 0,
    hasAudio: info ? info.hasAudio : kind !== "image",
    url: file.url || null,
    proxyUrl,
    stripUrl,
    strip: ready && stripUrl ? (info?.strip ?? null) : null,
    waveformUrl,
    status,
    error: row?.status === "failed" ? (row.error ?? "The preview copy couldn't be made. Try again.") : null,
  };
};

/** One file as the Editor needs it. Asking for a file with no copies yet queues them. */
export async function editorMedia(ownerId: string, mediaId: string): Promise<EditorMediaView> {
  const m = await reachable(ownerId, mediaId);
  let row = await db.editorProxy.findUnique({ where: { mediaId } });
  if (!row && m.status === "ready" && !m.originalGoneAt) {
    await queueProxies(ownerId, [mediaId]);
    row = await db.editorProxy.findUnique({ where: { mediaId } });
  } else if (row?.status === "queued") await kickEditor("editor");
  return view(m, row, row ? (row.status as EditorMediaView["status"]) : "none");
}

/** Makes a file's copies again: after a failure, or when the file was replaced. */
export async function retryProxy(ownerId: string, mediaId: string): Promise<EditorMediaView> {
  const m = await reachable(ownerId, mediaId);
  const row = await db.editorProxy.findUnique({ where: { mediaId } });
  if (!row) return editorMedia(ownerId, mediaId);
  if (row.status === "running" || row.status === "queued") {
    await kickEditor("editor");
    return view(m, row, row.status as EditorMediaView["status"]);
  }
  await db.editorProxy.updateMany({ where: { id: row.id, status: { in: ["failed", "ready"] } }, data: { status: "queued", attempts: 0, error: null, heartbeatAt: null } });
  await kickEditor("editor");
  return view(m, await db.editorProxy.findUnique({ where: { mediaId } }), "queued");
}

/* ------------------------------------------------------------------ housekeeping */

async function dropCopies(row: Pick<EditorProxy, "id" | "proxyKey" | "stripKey" | "waveKey">) {
  for (const k of [row.proxyKey, row.stripKey, row.waveKey]) if (k) await storage.remove(k).catch(() => {});
  await db.editorProxy.deleteMany({ where: { id: row.id } });
}

/**
 * The sweep (cron and the queue sweeper): a row whose worker went quiet is queued again (three tries, then failed),
 * queued work is started, and the copies of files that left the library are deleted.
 */
export async function sweepProxies(now = new Date()): Promise<{ requeued: number; failed: number; removed: number }> {
  const quiet = new Date(now.getTime() - PROXY_STALL_MS);
  const stuck = await db.editorProxy.findMany({ where: { status: "running", OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: quiet } }] }, select: { id: true, attempts: true }, take: 100 });
  let requeued = 0;
  let failed = 0;
  for (const s of stuck) {
    const spent = s.attempts >= PROXY_ATTEMPTS_MAX;
    const r = await db.editorProxy.updateMany({
      where: { id: s.id, status: "running", OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: quiet } }] },
      data: spent ? { status: "failed", error: "The preview copy couldn't be made. Try again." } : { status: "queued", heartbeatAt: null },
    });
    if (r.count) spent ? failed++ : requeued++;
  }
  // Once a day each row is looked at: is its file still in the library?
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const old = await db.editorProxy.findMany({ where: { updatedAt: { lt: dayAgo }, status: { in: ["ready", "failed"] } }, orderBy: { updatedAt: "asc" }, take: 100 });
  let removed = 0;
  if (old.length) {
    const live = new Set((await db.media.findMany({ where: { id: { in: old.map((r) => r.mediaId) }, deletedAt: null, originalGoneAt: null }, select: { id: true } })).map((m) => m.id));
    for (const r of old) {
      if (live.has(r.mediaId)) continue;
      await dropCopies(r);
      removed++;
    }
    const kept = old.filter((r) => live.has(r.mediaId)).map((r) => r.id);
    if (kept.length) await db.editorProxy.updateMany({ where: { id: { in: kept } }, data: { updatedAt: now } });
  }
  if (requeued || (await db.editorProxy.count({ where: { status: "queued" } })) > 0) await kickEditor("editor");
  return { requeued, failed, removed };
}
