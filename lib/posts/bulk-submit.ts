/*
 * Booking a batch from the photo and text planner: what an answer proves. Pure and client-safe.
 * bookBatch checks the whole batch before it writes anything, so a 4xx from it means nothing was booked. Anything
 * else (no answer, a 5xx, a proxy page, a request still running) may come after some posts were created: the
 * planner then says it can't confirm, points to the Calendar and never sends the batch again by itself.
 */

/** bookBatch's answer when something failed after posts started being created. */
export const BULK_UNCERTAIN = "BULK_UNCERTAIN";
/** lib/idempotency.ts: the same key is still being handled. */
const IN_PROGRESS = "IDEMPOTENCY_IN_PROGRESS";

export type BookingFailure = "refused" | "unknown";

/**
 * A thrown error from api(): "refused" only when Outlly itself answered with a 4xx (its JSON body always carries
 * `error`). A 4xx page from a proxy or the edge (no such body) proves nothing either way.
 */
export function bookingFailure(e: unknown): BookingFailure {
  const err = e as { status?: unknown; code?: unknown; data?: { error?: unknown } } | null;
  if (!err || typeof err.status !== "number") return "unknown";
  const { status, code } = err;
  if (status < 400 || status >= 500 || status === 408) return "unknown";
  if (code === IN_PROGRESS || code === BULK_UNCERTAIN) return "unknown";
  return typeof err.data?.error === "string" ? "refused" : "unknown";
}

/** A 2xx body the planner can show as a result. Anything else is treated as an unknown outcome. */
export function isBookingAnswer(x: unknown): x is { posts: { id: string; status: string }[]; failed: { index: number; postId: string; message: string }[] } {
  const a = x as { posts?: unknown; failed?: unknown } | null;
  return !!a && Array.isArray(a.posts) && Array.isArray(a.failed) && a.posts.every((p) => !!p && typeof (p as { id?: unknown }).id === "string");
}

/**
 * One Idempotency-Key per frozen payload: an unchanged batch sent again (after a refusal) keeps its key, a changed
 * one gets a new key. The server only keeps finished answers, so this never makes a retry after an unknown outcome
 * safe on its own; the planner doesn't offer one.
 */
export function keyForPayload(prev: { fingerprint: string; key: string } | null, fingerprint: string, fresh: () => string) {
  return prev && prev.fingerprint === fingerprint ? prev : { fingerprint, key: fresh() };
}

export const newIdempotencyKey = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
