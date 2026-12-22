import "server-only";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "../db";
import { HttpError } from "../http";
import { ffmpegTools } from "../media/probe";
import { withFfmpeg } from "../media/ffmpeg-gate";
import { runTool } from "../clipper/ffmpeg-run";
import { failureReason, scrubTail } from "../clipper/render-core";
import { US } from "./doc-core";
import { formatForMime } from "./export-core";
import { MediaProblem, parseInfo, readInfo, sourceFor } from "./media";
import { captionAudioArgs } from "./ai-core";

/**
 * R1567: the sound the Editor's captions are made from. One part of a library file (about a minute) is read on this
 * server through the one-ffmpeg-at-a-time gate and handed back as 16 kHz mono WAV, the shape Caption Studio's
 * transcriber takes. Nothing is stored: the WAV lives in a temp folder for the length of the call.
 */

const AUDIO_TIMEOUT_MS = 60_000;
/** A part is at most about 62.5 s: 2 MB of WAV. Anything far past that is not a caption part. */
const WAV_MAX_BYTES = 6 * 1024 * 1024;

export type SoundFile = { id: string; storageKey: string; mimeType: string; duration: number | null; width: number | null; height: number | null };

/** The file's length in microseconds (null when it can't be told) and whether it has sound. */
export async function soundInfo(m: SoundFile): Promise<{ durationUs: number | null; hasAudio: boolean }> {
  const row = await db.editorProxy.findUnique({ where: { mediaId: m.id } });
  let info = row?.status === "ready" ? parseInfo(row.info) : null;
  if (!info) {
    const tools = await ffmpegTools();
    try {
      info = { ...(await readInfo(m, tools.ffprobe)), strip: null };
    } catch (e) {
      if (e instanceof MediaProblem) throw new HttpError(400, e.message, "BAD_FILE");
      throw e;
    }
  }
  return { durationUs: info.duration ? Math.round(info.duration * US) : null, hasAudio: !!info.hasAudio };
}

/** [offsetSec, offsetSec + durationSec) of the file as 16 kHz mono WAV. */
export async function captionAudio(m: SoundFile, offsetSec: number, durationSec: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  const format = formatForMime(m.mimeType);
  if (!format) throw new HttpError(400, "This file type can't be read here.", "EXPORT_FILE_TYPE");
  const tools = await ffmpegTools();
  if (!tools.ffmpeg) throw new HttpError(503, "This server can't read sound right now. Try again later.", "NO_FFMPEG");
  const input = await sourceFor(m.storageKey, 600).catch(() => {
    throw new HttpError(400, "This clip's file can't be read right now.", "NOT_READY");
  });
  const work = mkdtempSync(join(tmpdir(), "editor-captions-"));
  try {
    const out = join(work, "part.wav");
    const run = await withFfmpeg(() => runTool(tools.ffmpeg!, captionAudioArgs(input, format, offsetSec, durationSec, out), { timeoutMs: AUDIO_TIMEOUT_MS, oomFirst: true, signal }));
    if (run.code !== 0) {
      console.warn("[editor-captions] audio", m.id, scrubTail(run.stderrTail.slice(-600)));
      throw new HttpError(502, failureReason(run.stderrTail, { timedOut: run.timedOut, code: run.code }), "SCAN_FAILED");
    }
    const buf = readFileSync(out);
    if (buf.byteLength > WAV_MAX_BYTES) throw new HttpError(502, "That part of the sound came back too large. Try again.", "SCAN_FAILED");
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
