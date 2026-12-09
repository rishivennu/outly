import type { Post, PostMedia, PostTarget } from "@prisma/client";
import { PLATFORMS, type Platform, type PostStatus } from "./domain";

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

/** Stable lower-case error codes: the app's own code when it has one, else one named for the status. */
const BY_STATUS: Record<number, string> = { 400: "bad_request", 401: "unauthorized", 402: "plan_limit", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "too_large", 422: "unprocessable", 429: "rate_limited", 503: "unavailable" };
export const errorCode = (status: number, code?: string) => (code ? code.toLowerCase() : BY_STATUS[status] ?? (status >= 500 ? "internal" : "error"));
