import type { Media, Post, PostMedia, PostTarget } from "@prisma/client";
import { PLATFORMS, type Platform, type PostStatus } from "./domain";
import { viewOptions } from "./target-options";
import { parseThread } from "./thread-parts";
import { isPdfMime } from "./formats";

/*
 * R1424: the shapes the public API and the webhooks send. Pure and stable on purpose: they are a contract with code
 * outside Outlly, so they never carry storage keys, tokens or the studio's internal fields.
 */
export const POST_STATUSES: readonly PostStatus[] = ["draft", "scheduled", "publishing", "published", "partial", "failed"];

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export function apiTarget(t: PostTarget) {
  return {
    id: t.id,
    platform: t.platform as Platform,
    accountId: t.socialAccountId,
    status: t.platformStatus,
    title: t.title,
    caption: t.caption,
    description: t.description,
    hashtags: t.hashtags,
    firstComment: t.firstComment,
    /** R1446: Threads: the replies after the first reply ([] for none). */
    thread: parseThread(t.thread),
    /** R1438: the choices that differ from the platform's defaults ({} when none), null for a platform without options. */
    options: viewOptions(t.platform, t.options),
    url: t.platformUrl,
    platformPostId: t.platformPostId,
    publishedAt: iso(t.publishedAt),
    errorCode: t.errorCode,
    errorMessage: t.errorMessage,
  };
}

export function apiPost(p: Post & { targets: PostTarget[]; items?: PostMedia[] }) {
  return {
    id: p.id,
    status: p.status as PostStatus,
    format: p.format ?? "video",
    title: p.title,
    mediaId: p.mediaId,
    items: [...(p.items ?? [])].sort((a, b) => a.position - b.position).map((i) => ({ mediaId: i.mediaId, altText: i.altText })),
    scheduledAt: iso(p.scheduledAt),
    publishedAt: iso(p.publishedAt),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    targets: [...p.targets].sort((a, b) => PLATFORMS.indexOf(a.platform as Platform) - PLATFORMS.indexOf(b.platform as Platform)).map(apiTarget),
  };
}
export type ApiPost = ReturnType<typeof apiPost>;

/** R1431: what a "schedule": "queue" booking answers next to the post: the slot it got, and the zone slots are read in. */
export type QueueAnswer = { at: string; timezone: string };
export const apiQueue = (q: QueueAnswer): QueueAnswer => ({ at: q.at, timezone: q.timezone });

/** R1433: one library file. `status` is uploading, processing, ready or failed: a file can go in a post once it is ready. */
export function apiMedia(m: Media) {
  return {
    id: m.id,
    name: m.originalFilename,
    kind: m.mimeType.startsWith("image/") ? ("image" as const) : isPdfMime(m.mimeType) ? ("document" as const) : ("video" as const),
    mimeType: m.mimeType,
    bytes: Number(m.sizeBytes ?? m.size),
    status: m.status === "uploaded" ? "ready" : m.status,
    duration: m.duration,
    width: m.width,
    height: m.height,
    /** R1445: pages in a PDF; null for a photo or a video. */
    pages: m.pages,
    createdAt: m.createdAt.toISOString(),
    inTrash: m.deletedAt != null,
  };
}
export type ApiMedia = ReturnType<typeof apiMedia>;

/** Stable lower-case error codes: the app's own code when it has one, else one named for the status. */
const BY_STATUS: Record<number, string> = { 400: "bad_request", 401: "unauthorized", 402: "plan_limit", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "too_large", 422: "unprocessable", 429: "rate_limited", 503: "unavailable" };
export const errorCode = (status: number, code?: string) => (code ? code.toLowerCase() : BY_STATUS[status] ?? (status >= 500 ? "internal" : "error"));
