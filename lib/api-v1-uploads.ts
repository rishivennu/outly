import "server-only";
import { createHash } from "node:crypto";
import { HttpError } from "./http";
import { storage } from "./storage";
import { SESSION_TTL_MS } from "./media/upload-session";
import { uploadTimeout, type startDirectUpload } from "./media/upload-server";
import { SMALL_UPLOAD_BYTES } from "./api-v1-schemas";

/*
 * R1433: the public API's large upload is the studio's direct upload (lib/media/upload-server.ts) on the R2/S3
 * drivers, where the caller PUTs the bytes to presigned bucket URLs. The local driver has no bucket to send to, and
 * Supabase's resumable (TUS) upload needs its own client, so on those the API says so instead of half working.
 */
export function assertApiDirect() {
  if (!storage.createDirectUpload || !storage.multipart)
    throw new HttpError(409, `Uploads straight to storage aren't available on this server. Send files up to ${SMALL_UPLOAD_BYTES / (1024 * 1024)} MB to POST /api/v1/media instead.`, "NO_DIRECT");
}

type Started = Awaited<ReturnType<typeof startDirectUpload>>;

/** What the caller needs to send the bytes, and nothing of the bucket's own (no storage key, no session id). */
export function apiUpload(r: Started, size: number, now = Date.now()) {
  const ttl = "ttl" in r && r.ttl ? r.ttl : 0;
  const base = { id: r.mediaId, mediaId: r.mediaId, size, contentType: r.contentType };
  if (r.mode === "put" && "uploadUrl" in r)
    return { ...base, mode: "put" as const, url: r.uploadUrl, method: "PUT" as const, headers: { "content-type": r.contentType }, urlExpiresAt: new Date(now + ttl * 1000).toISOString(), expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
  if (r.mode === "multipart" && "uploadId" in r)
    return { ...base, mode: "multipart" as const, uploadId: r.uploadId, partSize: r.partSize, parts: r.parts, urlTtlSeconds: ttl, expiresAt: new Date(r.expiresAt).toISOString() };
  throw new HttpError(409, "Uploads straight to storage aren't available on this server.", "NO_DIRECT");
}
export type ApiUpload = ReturnType<typeof apiUpload>;

/**
 * R1433: one-call uploads (POST /api/v1/media) this process takes in at once. Each holds up to 8 MB, and on R2 the put
 * holds it again, so a burst from many keys can't push a 320 MB server over; past it the route answers 503 uploads_busy.
 */
export const ONE_CALL_IN_FLIGHT = 4;
export const BUSY_RETRY_SECONDS = 5;
let inFlight = 0;
export const oneCallInFlight = () => inFlight;

/** 8 MB takes seconds on any real connection; past this a hung storage put gives its slot back. */
export const ONE_CALL_TIMEOUT_MS = 60_000;
/** Mutable so a test can shorten it. */
export const oneCallTiming = { timeoutMs: ONE_CALL_TIMEOUT_MS, graceMs: 2_000 };

/**
 * Runs `fn` in one of the slots, or answers null when all are taken. Past oneCallTiming.timeoutMs the signal fires:
 * the store functions drop the object, the row and its hold and throw 504 upload_timeout. If `fn` still hasn't
 * settled after a short grace (a body that stopped arriving), the 504 is answered anyway. The slot comes back once,
 * in `finally`, however `fn` ends or whenever it settles later.
 */
export async function withUploadSlot(fn: (signal: AbortSignal) => Promise<Response>): Promise<Response | null> {
  if (inFlight >= ONE_CALL_IN_FLIGHT) return null;
  inFlight++;
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = fn(ctl.signal);
    run.catch(() => {});
    const timedOut = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), oneCallTiming.timeoutMs)));
    const first = await Promise.race([run, timedOut]);
    if (first !== "timeout") return first;
    ctl.abort();
    const settled = await Promise.race([run.then(() => "done" as const, (e: unknown) => e), new Promise<"late">((r) => setTimeout(() => r("late"), oneCallTiming.graceMs))]);
    if (settled !== "done" && settled !== "late") throw settled;
    throw uploadTimeout();
  } finally {
    clearTimeout(timer);
    inFlight--;
  }
}

/**
 * A file name as stored: no control characters (a CR, LF or NUL could break a header or a log line) and no bidi
 * controls (U+202E could show "gpj.mp4" as "mp4.jpg"), 200 at most. Nothing left means no name was given.
 */
export const cleanName = (s: string | undefined) => s?.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, 200) || undefined;

export const HASH_HEAD_BYTES = 64 * 1024;
export const bytesHash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/**
 * For the Idempotency-Key fingerprint of a streamed upload: a hash of its first HASH_HEAD_BYTES, and the body still
 * whole to read on. Only those first chunks are held, never the file.
 */
export async function hashHead(body: ReadableStream<Uint8Array>): Promise<{ hash: string; body: ReadableStream<Uint8Array> }> {
  const reader = body.getReader();
  const head: Uint8Array[] = [];
  const h = createHash("sha256");
  let seen = 0;
  while (seen < HASH_HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, HASH_HEAD_BYTES - seen);
    h.update(part);
    seen += part.byteLength;
    head.push(value);
  }
  const rest = new ReadableStream<Uint8Array>({
    async pull(c) {
      const next = head.shift();
      if (next) return c.enqueue(next);
      const { done, value } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { hash: h.digest("hex"), body: rest };
}
