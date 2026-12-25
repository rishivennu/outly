import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { mediaView } from "../services";
import { canReachMedia } from "../media/reach";
import { PREVIEW_TTL_S } from "../media/preview";
import { clipInstructions, type ClipInstructions } from "./device-plan-core";
import { clipsWithPosts, ownedClip } from "./jobs";

/**
 * R1583 (Phase 5): the instructions for one clip, built and checked here with the same device-plan-core the web
 * device render uses, so a phone app makes the clip from the same plan instead of keeping its own copy of the rules.
 * The source comes with a link the app can read (signed for a few hours) and the clip's updatedAt, which the app
 * sends back with its report so a clip edited while it was being made is not overwritten.
 */
export type DevicePlan = {
  clipId: string;
  updatedAt: string;
  title: string;
  instructions: ClipInstructions;
  source: { mediaId: string; url: string; filename: string; mimeType: string; size: number | null; urlExpiresAt: string | null };
};

export async function devicePlan(ownerId: string, clipId: string): Promise<DevicePlan> {
  const row = await ownedClip(ownerId, clipId);
  if (row.status === "published") throw new HttpError(409, "This clip is already posted.", "PUBLISHED");
  const job = await db.clipJob.findFirst({ where: { id: row.jobId, ownerId }, select: { mediaId: true, durationSec: true } });
  const m = job?.mediaId ? await db.media.findFirst({ where: { id: job.mediaId, userId: ownerId } }) : null;
  if (!m || !(await canReachMedia(ownerId, m))) throw new HttpError(409, "The source video is gone, so this clip can't be made again.", "NO_SOURCE");
  const duration = m.duration ?? job?.durationSec ?? null;
  if (!m.width || !m.height || !duration) throw new HttpError(409, "The source video's size isn't known yet. Try again in a minute.", "SOURCE_UNREAD");
  const [clip] = await clipsWithPosts(ownerId, [row]);
  const cues = clip.subtitle.burn ? clip.cues.map((c) => ({ start: c.start + clip.start, end: c.end + clip.start, text: c.text })) : null;
  // Whether the file has sound isn't stored: the plan says it has, and the device keeps none when there is none.
  const made = clipInstructions({ clip: { start: clip.start, end: clip.end, aspect: clip.aspect, reframe: clip.reframe }, source: { width: m.width, height: m.height, duration, hasAudio: true }, cues, style: clip.subtitle.style, pos: clip.subtitle.pos });
  if (!made.ok) throw new HttpError(422, made.error, "BAD_PLAN");
  const v = await mediaView(m, { signed: true });
  if (!v.url) throw new HttpError(409, "The source video can't be read right now. Try again in a minute.", "NO_SOURCE_URL");
  const expires = new Date(Date.now() + PREVIEW_TTL_S * 1000).toISOString();
  return {
    clipId: clip.id,
    updatedAt: clip.updatedAt,
    title: clip.title,
    instructions: made.plan,
    source: { mediaId: m.id, url: v.url, filename: m.originalFilename || "video.mp4", mimeType: m.mimeType, size: m.size ?? null, urlExpiresAt: expires },
  };
}
