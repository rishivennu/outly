import "server-only";
import { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { ffmpegTools } from "../media/probe";
import { canReachMedia } from "../media/reach";
import { withFfmpeg } from "../media/ffmpeg-gate";
import { runTool } from "../clipper/ffmpeg-run";
import { failureReason, scrubTail } from "../clipper/render-core";
import { type Clip, type ProjectDoc, US, parseDoc } from "./doc-core";
import { formatForMime } from "./export-core";
import { MediaProblem, parseInfo, readInfo, sourceFor } from "./media";
import {
  REFRAME_ASPECTS, REFRAME_WINDOW_MAX_US, SILENCE_DB_DEFAULT, SILENCE_DB_MAX, SILENCE_DB_MIN, SILENCE_MIN_MS_DEFAULT, SILENCE_MIN_MS_MAX, SILENCE_MIN_MS_MIN, SILENCE_WINDOW_MAX_US,
  type Range, type ReframePiece, isReframeAspect, parseSilence, reframePieces, silenceArgs, silenceOnTimeline, sourceWindow,
} from "./media-assist-core";

/**
 * R1564 phase 3: "find the quiet parts" and "auto reframe" for one clip of a saved project (lib/editor/media-assist-core.ts
 * says what each answers). Both read the file on this server through the one-ffmpeg-at-a-time gate and change nothing:
 * the Editor applies the answer as ordinary edits.
 */

const SILENCE_TIMEOUT_MS = 90_000;

export const SilenceBody = z
  .object({
    clipId: z.string().min(1).max(64),
    noiseDb: z.number().min(SILENCE_DB_MIN).max(SILENCE_DB_MAX).optional(),
    minMs: z.number().int().min(SILENCE_MIN_MS_MIN).max(SILENCE_MIN_MS_MAX).optional(),
  })
  .strict();
export const ReframeBody = z.object({ clipId: z.string().min(1).max(64) }).strict();

const bad = (e: z.ZodError) => new HttpError(400, e.issues[0]?.message ?? "Check the request.", "BAD_REQUEST");

/** The saved project's clip and its file, owner and workspace checked (someone else's answers 404). */
async function clipOf(ownerId: string, projectId: string, clipId: string): Promise<{ doc: ProjectDoc; clip: Clip & { mediaId: string }; media: NonNullable<Awaited<ReturnType<typeof db.media.findFirst>>> }> {
  const p = await db.editorProject.findFirst({ where: { id: projectId, ownerId, deletedAt: null } });
  if (!p) throw new HttpError(404, "We couldn't find that project.", "NOT_FOUND");
  const parsed = parseDoc(p.doc);
  if (!parsed.ok) throw new HttpError(400, "This project can't be read. Open it in the Editor and save it again.", "BAD_DOC");
  const clip = parsed.doc.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!clip) throw new HttpError(404, "That clip isn't in the saved project. Save, then try again.", "NO_CLIP");
  const mediaId = "mediaId" in clip ? clip.mediaId : undefined;
  if (!mediaId) throw new HttpError(400, "Pick a video or sound clip.", "BAD_CLIP");
  const m = await db.media.findFirst({ where: { id: mediaId, userId: ownerId, deletedAt: null } });
  if (!m || !(await canReachMedia(ownerId, m))) throw new HttpError(400, "This clip's file is no longer in your library.", "EXPORT_FILE_MISSING");
  if (m.status !== "ready" || m.originalGoneAt) throw new HttpError(400, "This clip's file can't be read right now.", "NOT_READY");
  return { doc: parsed.doc, clip: clip as Clip & { mediaId: string }, media: m };
}

/** The file's own numbers: the working copy's reading when there is one, else ffprobe now. */
async function infoOf(m: { id: string; storageKey: string; mimeType: string; duration: number | null; width: number | null; height: number | null }, ffprobe: string | null) {
  const row = await db.editorProxy.findUnique({ where: { mediaId: m.id } });
  const cached = row?.status === "ready" ? parseInfo(row.info) : null;
  if (cached) return cached;
  try {
    return await readInfo(m, ffprobe);
  } catch (e) {
    if (e instanceof MediaProblem) throw new HttpError(400, e.message, "BAD_FILE");
    throw e;
  }
}

export type SilenceResult = { clipId: string; ranges: Range[]; noiseDb: number; minMs: number };

export async function findSilence(ownerId: string, projectId: string, body: unknown): Promise<SilenceResult> {
  const b = SilenceBody.safeParse(body ?? {});
  if (!b.success) throw bad(b.error);
  const { clip, media } = await clipOf(ownerId, projectId, b.data.clipId);
  if (clip.kind !== "video" && clip.kind !== "audio") throw new HttpError(400, "Pick a video or sound clip.", "BAD_CLIP");
  const noiseDb = b.data.noiseDb ?? SILENCE_DB_DEFAULT;
  const minMs = b.data.minMs ?? SILENCE_MIN_MS_DEFAULT;
  const format = formatForMime(media.mimeType);
  if (!format) throw new HttpError(400, "This file type can't be read here.", "EXPORT_FILE_TYPE");
  const tools = await ffmpegTools();
  if (!tools.ffmpeg) throw new HttpError(503, "This server can't read sound right now. Try again later.", "NO_FFMPEG");
  const info = await infoOf(media, tools.ffprobe);
  if (!info.hasAudio) return { clipId: clip.id, ranges: [], noiseDb, minMs };
  const w = sourceWindow(clip, info.duration ? Math.round(info.duration * US) : null);
  if (w.end - w.start > SILENCE_WINDOW_MAX_US) throw new HttpError(400, "That clip is too long to scan at once. Split it, then try again.", "TOO_LONG");
  const input = await sourceFor(media.storageKey, 600).catch(() => {
    throw new HttpError(400, "This clip's file can't be read right now.", "NOT_READY");
  });
  const run = await withFfmpeg(() => runTool(tools.ffmpeg!, silenceArgs(input, format, w, noiseDb, minMs), { timeoutMs: SILENCE_TIMEOUT_MS, oomFirst: true, keepStdout: true }));
  if (run.code !== 0) {
    console.warn("[editor-assist] silence", media.id, scrubTail(run.stderrTail.slice(-600)));
    throw new HttpError(502, failureReason(run.stderrTail, { timedOut: run.timedOut, code: run.code }), "SCAN_FAILED");
  }
  const ranges = silenceOnTimeline(clip, parseSilence(run.stdout, w), minMs * 1000);
  return { clipId: clip.id, ranges, noiseDb, minMs };
}

export type ReframeResult = { clipId: string; pieces: ReframePiece[]; facesSeen: number; note: string };

export async function suggestReframe(ownerId: string, projectId: string, body: unknown, signal?: AbortSignal): Promise<ReframeResult> {
  const b = ReframeBody.safeParse(body ?? {});
  if (!b.success) throw bad(b.error);
  const { doc, clip, media } = await clipOf(ownerId, projectId, b.data.clipId);
  if (clip.kind !== "video") throw new HttpError(400, "Auto reframe works on video clips.", "BAD_CLIP");
  const aspect = doc.canvas.aspect;
  if (!isReframeAspect(aspect)) throw new HttpError(400, `Auto reframe works for ${REFRAME_ASPECTS.join(", ")} canvases.`, "BAD_ASPECT");
  if (formatForMime(media.mimeType) !== "mov") throw new HttpError(400, "Auto reframe works on MP4 and MOV videos.", "EXPORT_FILE_TYPE");
  const tools = await ffmpegTools();
  if (!tools.ffmpeg) throw new HttpError(503, "This server can't read video right now. Try again later.", "NO_FFMPEG");
  const info = await infoOf(media, tools.ffprobe);
  if (!info.width || !info.height) throw new HttpError(400, "This video's size can't be read.", "BAD_FILE");
  const w = sourceWindow(clip, info.duration ? Math.round(info.duration * US) : null);
  if (w.end - w.start > REFRAME_WINDOW_MAX_US) throw new HttpError(400, "That clip is too long to reframe at once. Split it into pieces of 10 minutes or less.", "TOO_LONG");
  const input = await sourceFor(media.storageKey, 600).catch(() => {
    throw new HttpError(400, "This clip's file can't be read right now.", "NOT_READY");
  });
  const { autoShots } = await import("../clipper/auto-reframe");
  const r = await withFfmpeg(() => autoShots({ ffmpeg: tools.ffmpeg!, input, start: w.start / US, end: w.end / US, width: info.width!, height: info.height!, aspect, signal })).catch((e) => {
    console.warn("[editor-assist] reframe", media.id, scrubTail(String((e as Error)?.message ?? e).slice(-400)));
    throw new HttpError(502, "Auto reframe couldn't read this clip. Try again, or frame it by hand.", "SCAN_FAILED");
  });
  // The Clipper's shots are seconds of the source window; a sped-up clip plays them faster.
  const pieces = reframePieces(clip, r.shots, { width: info.width, height: info.height }, doc.canvas);
  return { clipId: clip.id, pieces, facesSeen: r.facesSeen, note: r.note };
}
