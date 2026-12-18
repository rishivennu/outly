import { PLATFORMS, type Platform } from "../domain";
import type { SimulationMode } from "../social/types";

export const JOBS = {
  VIDEO_PROCESS: "VIDEO_PROCESS",
  VIDEO_THUMBNAIL: "VIDEO_THUMBNAIL",
  SOCIAL_UPLOAD: "SOCIAL_UPLOAD",
  SOCIAL_PUBLISH: "SOCIAL_PUBLISH",
  SOCIAL_STATUS_CHECK: "SOCIAL_STATUS_CHECK",
  SCHEDULED_POST: "SCHEDULED_POST",
  TOKEN_REFRESH: "TOKEN_REFRESH",
  FIRST_COMMENT: "FIRST_COMMENT",
  SET_COVER: "SET_COVER",
  CLIP_RENDER: "CLIP_RENDER",
  WEBHOOK_DELIVER: "WEBHOOK_DELIVER",
  THREAD_PART: "THREAD_PART",
  LIBRARY_SYNC: "LIBRARY_SYNC",
} as const;
export type JobName = keyof typeof JOBS;

export interface JobPayloads {
  VIDEO_PROCESS: { mediaId: string };
  VIDEO_THUMBNAIL: { mediaId: string };
  SOCIAL_UPLOAD: { targetId: string; platform: Platform; simulate?: SimulationMode };
  /** reask: this job retries its own failed ask (R1513), so a publish already asked may be asked again after reconciling. */
  SOCIAL_PUBLISH: { targetId: string; platform: Platform; simulate?: SimulationMode; reask?: boolean };
  SOCIAL_STATUS_CHECK: { targetId: string; platform: Platform; simulate?: SimulationMode; poll: number };
  SCHEDULED_POST: { postId: string };
  TOKEN_REFRESH: { accountId: string };
  FIRST_COMMENT: { targetId: string; platform: Platform; attempt?: number };
  SET_COVER: { targetId: string; platform: Platform; attempt?: number };
  /** R1361: render one Shorts Clipper clip with ffmpeg on the server. */
  CLIP_RENDER: { clipId: string };
  /** R1424: send one outgoing webhook delivery (lib/webhooks.ts). */
  WEBHOOK_DELIVER: { deliveryId: string };
  /** R1446: send one reply of a Threads thread (lib/posts/thread-chain.ts). The platform puts it on the Threads queue. */
  THREAD_PART: { targetId: string; platform: Platform; position: number; attempt?: number };
  /** R1495: read the next pages of one account's post history into the Content Vault (lib/vault/sync.ts). */
  LIBRARY_SYNC: { accountId: string };
}

/** Queue topology: one queue per platform so a slow YouTube upload never blocks an X post. */
export function queueFor(name: JobName, data: JobPayloads[JobName]): string {
  if ("platform" in data && data.platform) return `social-${data.platform}`;
  if (name === "VIDEO_PROCESS" || name === "VIDEO_THUMBNAIL" || name === "CLIP_RENDER") return "media";
  return "system";
}
/** R1513: every queue queueFor can name. Built from PLATFORMS: a hand-kept list had no Bluesky or Telegram queue, so with Redis their posts waited for a worker that never came. */
export const QUEUE_NAMES: readonly string[] = ["media", "system", ...PLATFORMS.map((p) => `social-${p}`)];
