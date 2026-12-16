/**
 * R1410: the pure half of the publishing tools. The approval payload is built from the post AS STORED (never from
 * what a model said), so approving binds to exactly what will be sent; the status report only calls a destination
 * live when the platform confirmed it, and a practice destination is never called a real post.
 */
import { humanError, isPlatform, PLATFORM_META, type Platform } from "../../domain";
import { canonicalJson } from "../approval-core";
import type { Outcome } from "../types";

export type SnapshotTarget = {
  platform: string;
  title: string | null;
  caption: string | null;
  description: string | null;
  hashtags: string | null;
  firstComment: string | null;
  accountId: string | null;
  practice: boolean;
  platformStatus: string;
};

export type PostSnapshot = {
  id: string;
  mediaId: string | null;
  format: string;
  status: string;
  scheduledAt: Date | null;
  itemIds: string[];
  targets: SnapshotTarget[];
};

export type PayloadTarget = {
  platform: Platform;
  accountId: string | null;
  title: string | null;
  caption: string | null;
  description: string | null;
  hashtags: string | null;
  firstComment: string | null;
  practice: boolean;
};

/** The exact action a publish or schedule approval covers. */
export type PostActionPayload = {
  postId: string;
  mode: "now" | "schedule";
  when: string | null;
  format: string;
  mediaIds: string[];
  targets: PayloadTarget[];
};

const clean = (s: string | null | undefined) => (s ?? "").trim() || null;

/** Only destinations not live yet are sent (launchPost resends only those), so only they are in the payload. */
export function postPayload(snap: PostSnapshot, mode: "now" | "schedule", when: Date | null): PostActionPayload {
  const targets = snap.targets
    .filter((t) => t.platformStatus !== "published" && isPlatform(t.platform))
    .map((t) => ({
      platform: t.platform as Platform,
      accountId: t.accountId,
      title: clean(t.title),
      caption: clean(t.caption),
      description: clean(t.description),
      hashtags: clean(t.hashtags),
      firstComment: clean(t.firstComment),
      practice: t.practice,
    }))
    // R1492: several accounts on one platform sort by account too, so the same post always gives the same payload.
    .sort((a, b) => a.platform.localeCompare(b.platform) || (a.accountId ?? "").localeCompare(b.accountId ?? ""));
  const mediaIds = snap.itemIds.length ? snap.itemIds : snap.mediaId ? [snap.mediaId] : [];
  return { postId: snap.id, mode, when: mode === "schedule" && when ? when.toISOString() : null, format: snap.format || "video", mediaIds, targets };
}

export const samePayload = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

const name = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);

export function listNames(names: string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** A fixed-zone time, so the same words come out on the server and in the creator's browser. */
export function whenLabel(iso: string, tz: string) {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso)) + ` (${tz})`;
  } catch {
    return `${iso} (UTC)`;
  }
}

/** R1492: each platform once, with how many accounts when it is going to several ("Instagram (3 accounts)"). */
function placeNames(ts: readonly { platform: string }[]) {
  const n = new Map<string, number>();
  for (const t of ts) n.set(t.platform, (n.get(t.platform) ?? 0) + 1);
  return [...n].map(([p, k]) => (k > 1 ? `${name(p)} (${k} accounts)` : name(p)));
}

export function approvalSummary(p: PostActionPayload, tz: string) {
  const real = placeNames(p.targets.filter((t) => !t.practice));
  const practice = placeNames(p.targets.filter((t) => t.practice));
  const where = [real.length ? listNames(real) : "", practice.length ? `${listNames(practice)} (practice)` : ""].filter(Boolean).join(" and ");
  return p.mode === "schedule" && p.when ? `Schedule this post to ${where} for ${whenLabel(p.when, tz)}` : `Publish this post to ${where} now`;
}

export type TargetState = "published" | "practice" | "failed" | "scheduled" | "in_progress" | "not_sent";

export type StatusTarget = {
  platform: string;
  platformStatus: string;
  practice: boolean;
  errorCode: string | null;
  url: string | null;
  publishedAt: Date | null;
};

export type StatusRow = { platform: string; state: TargetState; practice: boolean; url: string | null; publishedAt: string | null; message: string };

export type StatusReport = { outcome: Outcome; message: string; retryAfterMs?: number; output: { postId: string; status: string; practice: boolean; live: number; failed: number; targets: StatusRow[] } };

const SIX_HOURS = 6 * 3600_000;
/** A destination the publisher has picked up but the platform has not confirmed yet. */
const MOVING = new Set(["queued", "uploading", "processing"]);

/**
 * Per destination: published only when the platform confirmed it on a real account. Waits while anything is still
 * on its way or booked for later. ok only when at least one real destination went live, or when the whole thing was
 * a practice run (said so in the message); everything failed is failed.
 */
export function statusReport(post: { id: string; status: string; scheduledAt: Date | null }, targets: StatusTarget[], now: Date): StatusReport {
  const booked = post.status === "scheduled" && !!post.scheduledAt && post.scheduledAt.getTime() > now.getTime();
  const rows: StatusRow[] = targets.map((t) => {
    const n = name(t.platform);
    const base = { platform: t.platform, practice: t.practice, url: null as string | null, publishedAt: null as string | null };
    if (t.platformStatus === "published") {
      if (t.practice) return { ...base, state: "practice", message: `${n}: practice run finished. Nothing was posted for real.` };
      return { ...base, state: "published", url: t.url, publishedAt: t.publishedAt?.toISOString() ?? null, message: `${n}: live${t.url ? ` at ${t.url}` : ""}.` };
    }
    if (t.platformStatus === "failed") {
      const why = isPlatform(t.platform) ? humanError(t.platform, t.errorCode).title : "It failed.";
      return { ...base, state: "failed", message: `${n}: not posted. ${why}${t.practice ? " (practice)" : ""}` };
    }
    if (booked) return { ...base, state: "scheduled", message: `${n}: booked, not sent yet.` };
    if (post.status === "publishing" || post.status === "scheduled" || MOVING.has(t.platformStatus)) return { ...base, state: "in_progress", message: `${n}: on its way, not live yet.` };
    return { ...base, state: "not_sent", message: `${n}: not sent. The post is not booked or sending.` };
  });
  const live = rows.filter((r) => r.state === "published").length;
  const failed = rows.filter((r) => r.state === "failed").length;
  const practice = rows.filter((r) => r.state === "practice").length;
  const output = { postId: post.id, status: post.status, practice: practice > 0 && live === 0, live, failed, targets: rows };
  const lines = rows.map((r) => r.message).join(" ");
  if (booked) {
    const ms = Math.min(post.scheduledAt!.getTime() - now.getTime() + 60_000, SIX_HOURS);
    return { outcome: "waiting", message: `Booked, not sent yet. ${lines}`, retryAfterMs: ms, output };
  }
  if (rows.some((r) => r.state === "in_progress")) return { outcome: "waiting", message: `Still publishing. ${lines}`, retryAfterMs: 30_000, output };
  if (!rows.length || rows.every((r) => r.state === "not_sent")) return { outcome: "failed", message: "This post is not booked or sending any more, so nothing was posted.", output };
  if (live > 0) return { outcome: "ok", message: lines, output };
  if (failed === 0 && practice > 0) return { outcome: "ok", message: `Practice run only. ${lines}`, output };
  return { outcome: "failed", message: lines, output };
}
