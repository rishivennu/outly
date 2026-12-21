import "server-only";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { Media } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { storage } from "../storage";
import { isUrl } from "../clipper/render-core";
import { enqueue } from "../queue";
import { withFfmpeg } from "./ffmpeg-gate";
import { ffmpegTools, type ProbeResult } from "./probe";
import {
  BACKFILL_CURSOR_KEY, BACKFILL_PER_RUN, BACKFILL_WINDOW_MS, isJpeg, nextThumbKey, PROBE_TIMEOUT_MS, scrubLog, serverProbeArgs,
  serverThumbArgs, serverThumbAt, THUMB_SOURCE_TTL_S, THUMB_TIMEOUT_MS, thumbFailKey,
} from "./thumb-core";

const run = promisify(execFile);

/**
 * R1558: what ffmpeg reads for a stored file. The local disk driver gives a path; an object store (R2, S3, Supabase)
 * has no path, so ffmpeg reads a short signed link instead, as the clipper does (lib/clipper/render.ts).
 */
export async function sourceInput(key: string): Promise<string | null> {
  if (storage.localPath) {
    try {
      const p = storage.localPath(key);
      return existsSync(p) ? p : null;
    } catch {
      return null;
    }
  }
  const u = await storage.signedUrl(key, THUMB_SOURCE_TTL_S).catch(() => null);
  if (!u) return null;
  const abs = u.startsWith("/") ? `${env.APP_URL}${u}` : u;
  return isUrl(abs) ? abs : null;
}

const why = (e: unknown) => {
  const x = e as { code?: unknown; killed?: boolean; stderr?: unknown };
  if (x?.killed) return "timed out";
  const tail = typeof x?.stderr === "string" ? x.stderr : Buffer.isBuffer(x?.stderr) ? x.stderr.toString("utf8") : "";
  return scrubLog(tail.split("\n").filter(Boolean).pop() ?? String(x?.code ?? "ffmpeg failed"));
};

/** Duration and size of a stored video, or null when it can't be read (the browser's numbers stay). */
export async function probeStored(key: string): Promise<ProbeResult | null> {
  const { ffprobe } = await ffmpegTools();
  if (!ffprobe) return null;
  const input = await sourceInput(key);
  if (!input) return null;
  const { stdout } = await withFfmpeg(() => run(ffprobe, serverProbeArgs(input), { timeout: PROBE_TIMEOUT_MS, windowsHide: true }));
  const j = JSON.parse(stdout);
  const s = j.streams?.[0] ?? {};
  return { duration: Number(j.format?.duration) || undefined, width: s.width, height: s.height, codec: s.codec_name };
}

export type ThumbResult = { ok: true; key: string } | { ok: false; retry: boolean; why: string };

/** One frame of the stored video saved as its thumbnail. Never throws. */
export async function makeServerThumbnail(m: Pick<Media, "id" | "userId" | "storageKey" | "duration" | "thumbnailKey">): Promise<ThumbResult> {
  try {
    const { ffmpeg } = await ffmpegTools();
    if (!ffmpeg) return { ok: false, retry: false, why: "ffmpeg is not installed" };
    const input = await sourceInput(m.storageKey);
    if (!input) return { ok: false, retry: true, why: "source not readable" };
    const { stdout } = await withFfmpeg(() => run(ffmpeg, serverThumbArgs(input, serverThumbAt(m.duration)), { encoding: "buffer", timeout: THUMB_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }));
    if (!isJpeg(stdout)) return { ok: false, retry: true, why: "no frame came out" };
    const key = nextThumbKey(m.userId, m.id, m.thumbnailKey);
    await storage.put(key, stdout, "image/jpeg");
    // The browser may have sent its own poster meanwhile: that one stays.
    const won = await db.media.updateMany({ where: { id: m.id, thumbnailKey: null }, data: { thumbnailKey: key } });
    if (!won.count) {
      const now = await db.media.findUnique({ where: { id: m.id }, select: { thumbnailKey: true } });
      if (now?.thumbnailKey !== key) await storage.remove(key).catch(() => {});
    }
    return { ok: true, key };
  } catch (e) {
    return { ok: false, retry: true, why: why(e) };
  }
}

export async function markThumbFailed(mediaId: string) {
  const key = thumbFailKey(mediaId);
  const value = new Date().toISOString();
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } }).catch(() => {});
}

/**
 * R1558: videos from the last 60 days still without a picture (an upload whose poster never arrived, or one made
 * before the server could read object storage) get a VIDEO_THUMBNAIL job, BACKFILL_PER_RUN per run. A cursor walks
 * the window oldest first and wraps, so videos the server gave up on (thumbFailKey) never block the rest, and the
 * job id is fixed per video and day, so runs never pile up.
 */
export async function backfillThumbnails(now = new Date(), perRun = BACKFILL_PER_RUN) {
  const since = new Date(now.getTime() - BACKFILL_WINDOW_MS);
  const mark = await db.setting.findUnique({ where: { key: BACKFILL_CURSOR_KEY } });
  const cursor = mark?.value ? new Date(mark.value) : null;
  const from = cursor && !Number.isNaN(cursor.getTime()) && cursor > since ? cursor : since;
  const base = { thumbnailKey: null, status: "ready", originalGoneAt: null, deletedAt: null, mimeType: { startsWith: "video/" }, NOT: { storageKey: { startsWith: "sample/" } } };
  const rows = await db.media.findMany({ where: { ...base, createdAt: { gt: from, lte: now } }, select: { id: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: perRun * 5 });
  const failed = new Set((await db.setting.findMany({ where: { key: { in: rows.map((r) => thumbFailKey(r.id)) } }, select: { key: true } })).map((s) => s.key));
  const picked: string[] = [];
  let last: Date | null = null;
  for (const r of rows) {
    last = r.createdAt;
    if (failed.has(thumbFailKey(r.id))) continue;
    picked.push(r.id);
    if (picked.length >= perRun) break;
  }
  // Nothing after the cursor: start again from the far end of the window next run.
  const value = rows.length && last ? last.toISOString() : since.toISOString();
  await db.setting.upsert({ where: { key: BACKFILL_CURSOR_KEY }, create: { key: BACKFILL_CURSOR_KEY, value }, update: { value } });
  const day = Math.floor(now.getTime() / 86_400_000);
  for (const id of picked) await enqueue("VIDEO_THUMBNAIL", { mediaId: id }, { jobId: `thumb-fill-${id}-${day}` });
  return picked.length;
}
