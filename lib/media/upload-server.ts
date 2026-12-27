import "server-only";
import { extname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Media } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { storage, UploadTooLargeError } from "../storage";
import { ALLOWED_EXT, ALLOWED_VIDEO_MIME, looksLikeIsoBmff, looksLikePdf } from "./probe";
import { jpegSize } from "./jpeg";
import { enqueue } from "../queue";
import { mediaView, ownedMedia } from "../services";
import { assertUploadSize, uploadLimitBytes } from "../billing/entitlements";
import { mediaBytes, recordUpload, reserveUpload, sizeColumns } from "../storage/quota";
import { track } from "../analytics/activity";
import { realUserId, type SessionUser } from "../auth";
import { fileOrigin } from "../workspaces-core";
import { DOC_MIME, MAX_DOC_BYTES, MAX_DOC_PAGES, MAX_IMAGE_BYTES } from "../formats";
import { assertDocumentsOpen } from "../release3";
import { claimFinalize, legacyPartSize, recordParts, releaseFinalize, sessionClosed, SESSION_TTL_MS } from "./upload-session";
import { uploadSource } from "./upload-telemetry";

/*
 * R1433: the studio's upload pipeline, one copy. app/api/media (stream, image, direct + parts/complete/abort) and the
 * public API (app/api/v1/media) both call these, so types, content checks, plan limits, the storage hold and the
 * processing that follows are the same wherever a file comes in. Each function throws HttpError; the route wrapper
 * (route() or apiRoute()) turns it into its own answer shape.
 */

export const isVideoFile = (mime: string, filename: string) =>
  (ALLOWED_VIDEO_MIME as readonly string[]).includes(mime) && (ALLOWED_EXT as readonly string[]).includes(extname(filename).toLowerCase());
const notVideo = () => new HttpError(415, "That one isn't a video we can use yet. Try an MP4 or MOV.");

/** A tighter per-request ceiling than the plan's (the public API's one-call upload), with what to say past it. */
export type UploadCap = { bytes: number; message: string; code: string; signal?: AbortSignal };

export const uploadTimeout = () => new HttpError(504, "That upload took too long to store, so it wasn't kept. Try it again.", "UPLOAD_TIMEOUT");
class Abandoned extends Error {}
/**
 * Waits for a storage put unless `signal` fires first. An abandoned put may still finish later: `late` runs then
 * (to remove the object it wrote), and its error is swallowed.
 */
async function unlessAborted<T>(put: Promise<T>, signal: AbortSignal | undefined, late: () => Promise<unknown>): Promise<T> {
  if (!signal) return put;
  let off = () => {};
  const aborted = new Promise<never>((_, reject) => {
    const fire = () => reject(new Abandoned());
    if (signal.aborted) return fire();
    signal.addEventListener("abort", fire, { once: true });
    off = () => signal.removeEventListener("abort", fire);
  });
  try {
    return await Promise.race([put, aborted]);
  } catch (e) {
    if (e instanceof Abandoned) put.then(late, () => {}).catch(() => {});
    throw e;
  } finally {
    off();
  }
}

/**
 * Streaming upload: raw body (not multipart) so a 500 MB file never sits in memory. With a `cap`, a body over it is
 * refused before anything is held, and a body that ends short of its Content-Length is refused too (a proxy that cut
 * it off would otherwise leave a truncated video in the library).
 */
/** R1591: the server-streamed path's own ceiling (not a plan limit): the browser upload has none. */
/** R1596: the studio only lands here when direct uploads are off, so it is told that rather than sent to itself. */
const proxyTooBig = (mb: number) => {
  const over = `Files over ${mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`} can't come through this route.`;
  return new HttpError(413, storage.createDirectUpload ? `${over} Upload them from the Outlly studio, where any size your storage has room for goes up.` : `${over} Uploads straight to storage are off on this server right now, so send a smaller file or try again later.`, "TOO_LARGE");
};

export async function storeVideoStream(user: SessionUser, f: { filename: string; mime: string; declared: number; body: ReadableStream<Uint8Array> | null }, cap?: UploadCap): Promise<Media> {
  const { filename, mime, declared } = f;
  const ext = extname(filename).toLowerCase();
  // R1591: no plan caps one file, but this path runs the body through this server (R1596: R2/S3 spool it to a temp
  // file; Supabase still takes it whole), so it keeps MAX_UPLOAD_MB as a technical ceiling. The studio uploads straight to the bucket and never comes here.
  const lim = await uploadLimitBytes(user.id);
  const max = cap ? Math.min(lim.proxyBytes, cap.bytes) : lim.proxyBytes;

  if (!isVideoFile(mime, filename)) throw notVideo();
  if (cap && declared > cap.bytes && declared <= lim.proxyBytes) throw new HttpError(413, cap.message, cap.code);
  if (declared > lim.proxyBytes) throw proxyTooBig(lim.proxyMb);
  // What this upload holds against the plan while it streams. With no length header, hold the most it may
  // be (the per-file limit): the sweeper treats an object bigger than its hold as abuse and removes it.
  const hold = declared > 0 ? declared : max;
  if (!f.body) throw new HttpError(400, "The upload arrived empty.");

  // Peek at the first bytes to confirm it really is an MP4/MOV container.
  const reader = f.body.getReader();
  const first = await reader.read();
  if (first.done || !first.value || !looksLikeIsoBmff(first.value)) {
    await reader.cancel();
    throw new HttpError(415, "That file says it's a video, but it doesn't look like one.");
  }
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(first.value!);
    },
    async pull(c) {
      const { done, value } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel() {
      reader.cancel();
    },
  });

  const id = randomUUID();
  const key = `videos/${user.id}/${id}${ext}`;
  // R1209: hold the declared size against the monthly allowance and storage while the bytes stream in (checked
  // and held in one locked step, like the direct route). A dead request leaves an "uploading" row that
  // sweepDirectUploads clears.
  let held: Awaited<ReturnType<typeof db.media.create>>;
  try {
    held = await reserveUpload(user.id, hold, (tx) => tx.media.create({ data: { userId: user.id, originalFilename: filename, storageKey: key, mimeType: mime, ...sizeColumns(hold), status: "uploading", ...fileOrigin(user) } }));
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
  const drop = async (removeFile: boolean) => {
    if (removeFile) await storage.remove(key).catch(() => {});
    await db.media.deleteMany({ where: { id: held.id, status: "uploading" } }).catch(() => {});
  };
  // With a cap, count the bytes here too: R2 and Supabase buffer the whole body before they look at maxBytes.
  let over = false;
  let seen = 0;
  const body = cap
    ? stream.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, c) {
            seen += chunk.byteLength;
            if (seen <= max) return c.enqueue(chunk);
            over = true;
            c.error(new UploadTooLargeError());
          },
        }),
      )
    : stream;
  let size: number;
  try {
    ({ size } = await unlessAborted(storage.put(key, body, mime, max), cap?.signal, () => storage.remove(key)));
  } catch (e) {
    await drop(true);
    if (e instanceof Abandoned) {
      await reader.cancel().catch(() => {});
      throw uploadTimeout();
    }
    if (e instanceof UploadTooLargeError || over) {
      if (cap && max < lim.proxyBytes) throw new HttpError(413, cap.message, cap.code);
      throw proxyTooBig(lim.proxyMb);
    }
    throw e;
  }

  // A body bigger than the length it declared was never held, so it comes back out: usage never passes the plan.
  if (size > hold) {
    await drop(true);
    throw new HttpError(413, "That upload was bigger than it said. Try it again.", "STORAGE_FULL");
  }
  if (cap && size !== declared) {
    await drop(true);
    throw new HttpError(422, "The upload arrived incomplete. Let's try again.", "SIZE_MISMATCH");
  }
  const won = await db.media.updateMany({ where: { id: held.id, status: "uploading" }, data: { ...sizeColumns(size), status: "processing" } });
  if (won.count !== 1) {
    await drop(true);
    throw new HttpError(409, "That upload was cancelled. Try it again.", "UPLOAD_GONE");
  }
  await recordUpload(held, size);
  track("video_uploaded", realUserId(user), { kind: "video" });
  const media = await db.media.findUniqueOrThrow({ where: { id: held.id } });
  await enqueue("VIDEO_PROCESS", { mediaId: media.id });
  return media;
}

/** Under Vercel's 4.5 MB request cap: the browser sends a resized JPEG (lib/client/image.ts), usually 0.3 to 2 MB. */
export const JPEG_MAX_BYTES = Math.min(MAX_IMAGE_BYTES, 4 * 1024 * 1024);
export const photoTooBig = () => new HttpError(413, "That photo is too big. Keep it under 4 MB.");

/**
 * 1131: one photo for a photo, carousel or story post, read whole by the caller. It is checked (a real JPEG with a
 * readable size), counted against storage and stored ready to use.
 */
export async function storeJpeg(user: SessionUser, f: { filename: string; bytes: Uint8Array; signal?: AbortSignal }): Promise<Media> {
  const { filename, bytes } = f;
  if (!bytes.length) throw new HttpError(400, "The upload arrived empty.");
  if (bytes.length > JPEG_MAX_BYTES) throw photoTooBig();
  const size = jpegSize(bytes);
  if (!size) throw new HttpError(415, "That file says it's a photo, but it doesn't look like one.");
  const key = `images/${user.id}/${randomUUID()}.jpg`;
  // R1209: checked against the monthly allowance and storage, and held, in one locked step.
  const held = await reserveUpload(user.id, bytes.length, (tx) =>
    tx.media.create({ data: { userId: user.id, originalFilename: filename, storageKey: key, mimeType: "image/jpeg", ...sizeColumns(bytes.length), width: size.width, height: size.height, status: "uploading", ...fileOrigin(user) } }),
  );
  try {
    await unlessAborted(storage.put(key, Buffer.from(bytes), "image/jpeg", JPEG_MAX_BYTES), f.signal, () => storage.remove(key));
  } catch (e) {
    await db.media.deleteMany({ where: { id: held.id, status: "uploading" } }).catch(() => {});
    await storage.remove(key).catch(() => {});
    if (e instanceof Abandoned) throw uploadTimeout();
    if (e instanceof UploadTooLargeError) throw photoTooBig();
    throw e;
  }
  const media = await db.media.update({ where: { id: held.id }, data: { status: "ready" } });
  await recordUpload(media, bytes.length);
  track("video_uploaded", realUserId(user), { kind: "image" });
  return media;
}

/* ---------------- R1445: one PDF for a LinkedIn document post ---------------- */

const docTooBig = () => new HttpError(413, "Outlly takes PDFs up to 40 MB for now.", "FILE_TOO_BIG");

/** Reads a body whole, or gives null once it passes `max` (the rest is cancelled, nothing more is buffered). */
async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * One PDF is read, parsed and stored at a time in a process: the whole file and pdf-lib's objects sit in memory while
 * it is checked (the server has a small heap). A few more wait their turn; past that the upload is turned away.
 */
const pdfGate = globalThis as unknown as { __pdfGate?: Promise<unknown>; __pdfWaiting?: number };
export const PDF_WAITING_MAX = 4;
function onePdfAtATime<T>(run: () => Promise<T>): Promise<T> {
  if ((pdfGate.__pdfWaiting ?? 0) >= PDF_WAITING_MAX) return Promise.reject(new HttpError(503, "Outlly is checking other PDFs right now. Try again in a minute.", "UPLOADS_BUSY"));
  pdfGate.__pdfWaiting = (pdfGate.__pdfWaiting ?? 0) + 1;
  const next = (pdfGate.__pdfGate ?? Promise.resolve())
    .catch(() => {})
    .then(run)
    .finally(() => {
      pdfGate.__pdfWaiting = Math.max(0, (pdfGate.__pdfWaiting ?? 1) - 1);
    });
  pdfGate.__pdfGate = next.catch(() => {});
  return next;
}

/** Pages in a PDF, read by pdf-lib. A locked or broken file is refused with a reason the person can act on. */
export async function countPdfPages(bytes: Uint8Array): Promise<number> {
  return onePdfAtATime(() => pagesOf(bytes));
}

async function pagesOf(bytes: Uint8Array): Promise<number> {
  const { PDFDocument, EncryptedPDFError } = await import("pdf-lib");
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false, throwOnInvalidObject: false });
    return doc.getPageCount();
  } catch (e) {
    if (e instanceof EncryptedPDFError || /is encrypted/i.test((e as Error)?.message ?? "")) throw new HttpError(415, "That PDF has a password. Save a copy without one, then upload that.", "PDF_LOCKED");
    throw new HttpError(415, "We couldn't read that PDF. Save it again from the app that made it, then upload the new copy.", "PDF_UNREADABLE");
  }
}

/**
 * R1445: one PDF for a LinkedIn document post, behind the Release 3 switch "linkedinPdf". It is read whole (up to
 * 40 MB, or the plan's per-file limit if that is lower), checked to be a PDF, its pages counted (1 to 300, LinkedIn's
 * most), then counted against storage and stored ready to use. Nothing is processed after: LinkedIn makes the pages.
 */
export async function storeDocument(
  user: SessionUser,
  f: { filename: string; declared: number; body: ReadableStream<Uint8Array> | Uint8Array | null; signal?: AbortSignal },
): Promise<Media> {
  await assertDocumentsOpen();
  const lim = await uploadLimitBytes(user.id);
  const max = Math.min(lim.bytes, MAX_DOC_BYTES);
  if (f.declared > max) {
    if (f.declared > lim.bytes) await assertUploadSize(user.id, f.declared);
    throw docTooBig();
  }
  if (!f.body) throw new HttpError(400, "The upload arrived empty.");
  const body = f.body;
  // The read, the check and the store all inside the gate, so only one PDF is in memory at a time.
  return onePdfAtATime(() => keepDocument(user, f, body, max));
}

async function keepDocument(
  user: SessionUser,
  f: { filename: string; declared: number; signal?: AbortSignal },
  body: ReadableStream<Uint8Array> | Uint8Array,
  max: number,
): Promise<Media> {
  const bytes = body instanceof Uint8Array ? (body.byteLength > max ? null : body) : await readCapped(body, max);
  if (!bytes) {
    if (max < MAX_DOC_BYTES) await assertUploadSize(user.id, max + 1);
    throw docTooBig();
  }
  if (!bytes.byteLength) throw new HttpError(400, "The upload arrived empty.");
  // A body shorter than it said it was got cut off on the way: never keep half a file.
  if (f.declared > 0 && bytes.byteLength !== f.declared) throw new HttpError(400, "The upload was cut short. Try again.", "UPLOAD_INCOMPLETE");
  if (!looksLikePdf(bytes.subarray(0, 1029))) throw new HttpError(415, "That file says it's a PDF, but it doesn't look like one.", "NOT_PDF");
  const pages = await pagesOf(bytes);
  if (pages < 1) throw new HttpError(422, "That PDF has no pages.", "NO_PAGES");
  if (pages > MAX_DOC_PAGES) throw new HttpError(422, `That PDF has ${pages} pages. LinkedIn takes up to ${MAX_DOC_PAGES}.`, "TOO_MANY_PAGES");

  const filename = /\.pdf$/i.test(f.filename) ? f.filename : `${f.filename}.pdf`;
  const key = `docs/${user.id}/${randomUUID()}.pdf`;
  const held = await reserveUpload(user.id, bytes.byteLength, (tx) =>
    tx.media.create({ data: { userId: user.id, originalFilename: filename, storageKey: key, mimeType: DOC_MIME, ...sizeColumns(bytes.byteLength), pages, status: "uploading", ...fileOrigin(user) } }),
  );
  try {
    await unlessAborted(storage.put(key, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), DOC_MIME, MAX_DOC_BYTES), f.signal, () => storage.remove(key));
  } catch (e) {
    await db.media.deleteMany({ where: { id: held.id, status: "uploading" } }).catch(() => {});
    await storage.remove(key).catch(() => {});
    if (e instanceof Abandoned) throw uploadTimeout();
    if (e instanceof UploadTooLargeError) throw docTooBig();
    throw e;
  }
  const media = await db.media.update({ where: { id: held.id }, data: { status: "ready" } });
  await recordUpload(media, bytes.byteLength);
  track("video_uploaded", realUserId(user), { kind: "document" });
  return media;
}

/* ---------------- direct to the bucket (R1193) ---------------- */

export const noDirect = () => new HttpError(409, "Direct upload isn't available on this storage driver.", "NO_DIRECT");

export const directStartBody = z.object({
  name: z.string().min(1).max(200),
  type: z.string().max(100),
  size: z.number().int().positive(),
  /** R1193: the browser's identity check for the file, compared again before a resume. */
  fingerprint: z.string().max(300).optional(),
});
export type DirectStart = z.infer<typeof directStartBody>;
/** R1596: the studio's init (POST /api/media/direct) adds these; the public API keeps directStartBody as it was. */
export const studioStartBody = directStartBody.extend({
  /** opt in to reusing a finished copy of this very file (older clients read any answer as a fresh upload) */
  reuse: z.boolean().optional(),
  /** which surface started it, for upload diagnostics */
  source: uploadSource.optional(),
});

/** R1596: only a fingerprint with its content hash identifies a file; the "name:size" fallback is too weak to reuse. */
export const strongFingerprint = (fp: string | null | undefined): fp is string => !!fp && /:[0-9a-f]{24}$/.test(fp);

/**
 * R1596: a ready, kept file of this user that is the very same file (fingerprint and exact size), in the workspace
 * the new upload would be filed under or shared. Null when there is none.
 */
export async function reusableMedia(user: SessionUser, b: Pick<DirectStart, "fingerprint" | "size">) {
  if (!strongFingerprint(b.fingerprint)) return null;
  const ws = fileOrigin(user).workspaceKey;
  return db.media.findFirst({
    where: { userId: user.id, fingerprint: b.fingerprint, sizeBytes: BigInt(b.size), status: "ready", deletedAt: null, originalGoneAt: null, OR: ws ? [{ workspaceKey: ws }, { workspaceKey: null }] : [{ workspaceKey: null }] },
    orderBy: { createdAt: "desc" },
  });
}

/** The mime type a direct upload is stored with: the one given, else what the extension says. */
export const directMime = (b: Pick<DirectStart, "name" | "type">) => b.type || (extname(b.name).toLowerCase() === ".mov" ? "video/quicktime" : "video/mp4");

/**
 * Step 1 of a direct upload. Validates the file up front, reserves a private key under the user's
 * folder and returns a one-time signed upload token for exactly that key. No video bytes touch our server.
 * R1193: a multipart upload also gets an UploadSession (upload id, part size, expiry), so it can be resumed,
 * cancelled and swept, and its links are short-lived and signed again on request.
 */
export async function startDirectUpload(user: SessionUser, b: DirectStart) {
  if (!storage.createDirectUpload) throw noDirect();
  const ext = extname(b.name).toLowerCase();
  const mime = directMime(b);
  if (!isVideoFile(mime, b.name)) throw notVideo();
  const id = randomUUID();
  const key = `videos/${user.id}/${id}${ext}`;
  // R1209: per-file cap, monthly allowance and storage are checked and the "uploading" row that holds this size
  // is made in one locked step, so two uploads started together can't both take the last room. The row holds the
  // space until the upload lands, is cancelled or is swept.
  const media = await reserveUpload(user.id, b.size, (tx) =>
    tx.media.create({ data: { userId: user.id, originalFilename: b.name, storageKey: key, mimeType: mime, ...sizeColumns(b.size), status: "uploading", fingerprint: strongFingerprint(b.fingerprint) ? b.fingerprint : null, ...fileOrigin(user) } }),
  );
  let up: Awaited<ReturnType<NonNullable<typeof storage.createDirectUpload>>>;
  try {
    up = await storage.createDirectUpload(key, { size: b.size, contentType: mime });
  } catch (e) {
    await db.media.updateMany({ where: { id: media.id, status: "uploading" }, data: { status: "failed" } });
    throw e;
  }
  const base = { mediaId: media.id, key, mode: up.mode, contentType: mime };
  if (up.mode === "tus") return { ...base, bucket: env.SUPABASE_BUCKET, token: up.token, uploadUrl: up.url, resumableUrl: up.resumableUrl, chunkSize: 6 * 1024 * 1024 };
  const ttl = storage.multipart?.urlTtlSec;
  if (up.mode === "put") return { ...base, uploadUrl: up.url, chunkSize: b.size, ttl };
  const parts = Math.ceil(b.size / up.partSize);
  const exact = sizeColumns(b.size);
  let session: { id: string; expiresAt: Date };
  try {
    session = await db.uploadSession.create({
      data: {
        userId: user.id,
        mediaId: media.id,
        objectKey: key,
        uploadId: up.uploadId,
        originalFilename: b.name,
        // R1596: fileSize is an Int; past 2 GiB it holds the clamp and fileSizeBytes the size.
        fileSize: exact.size,
        fileSizeBytes: exact.sizeBytes,
        contentType: mime,
        chunkSize: up.partSize,
        totalParts: parts,
        fingerprint: b.fingerprint ?? null,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      },
    });
  } catch (e) {
    // R1596: no session means nothing could resume, cancel or sweep this upload: drop it now and free the hold.
    await storage.multipart?.abort(key, up.uploadId).catch(() => {});
    await db.media.updateMany({ where: { id: media.id, status: "uploading" }, data: { status: "failed" } }).catch(() => {});
    throw e;
  }
  return { ...base, uploadId: up.uploadId, partSize: up.partSize, chunkSize: up.partSize, parts, sessionId: session.id, expiresAt: session.expiresAt.getTime(), ttl };
}

const reportedPart = z.object({ n: z.number().int().min(1).max(10_000), etag: z.string().min(1).max(200), size: z.number().int().positive() });
export const directPartsBody = z.object({
  mediaId: z.string().min(1),
  uploadId: z.string().min(1).max(1024),
  /** part numbers to presign (at most 24 per call) */
  parts: z.array(z.number().int().min(1).max(10_000)).max(24).default([]),
  /** also return the parts the bucket already has (used when resuming) */
  list: z.boolean().optional(),
  /** R1193: parts that landed since the last call, with the ETag the bucket answered (recorded, never trusted for the stitch) */
  done: z.array(reportedPart).max(48).default([]),
  /** R1193: the browser's identity check for the file; a resume with a different file is refused */
  fingerprint: z.string().max(300).optional(),
});

const expired = () => new HttpError(410, "That upload expired. Drop the video again and we'll start fresh.", "EXPIRED");

/**
 * R2/S3 multipart, step 2: presigned PUT URLs for the next few parts of the caller's own upload.
 * Each URL is pinned to that part's exact byte size, so the declared file size is the hard ceiling.
 * R1193: the links last UPLOAD_URL_TTL_SEC (15 minutes by default) and the browser asks again when one runs out.
 * The part size comes from the upload's own session, so changing UPLOAD_PART_MB never breaks an upload on its way.
 */
export async function signDirectParts(user: SessionUser, b: z.infer<typeof directPartsBody>) {
  const mp = storage.multipart;
  if (!mp) throw new HttpError(409, "Multipart upload isn't available on this storage driver.", "NO_MULTIPART");
  const m = await ownedMedia(user.id, b.mediaId);
  if (m.status !== "uploading") throw new HttpError(409, "That upload is already finished.", "NOT_UPLOADING");
  const s = await db.uploadSession.findUnique({ where: { mediaId: m.id } });
  if (s) {
    if (s.userId !== user.id || s.uploadId !== b.uploadId) throw new HttpError(409, "That upload doesn't match this video. Drop it again to start fresh.", "UPLOAD_MISMATCH");
    if (sessionClosed(s)) throw expired();
    if (b.fingerprint && s.fingerprint && b.fingerprint !== s.fingerprint)
      throw new HttpError(409, "This isn't the same file that started uploading. Drop the video again to start fresh.", "FILE_CHANGED");
  }
  let uploaded: { n: number; size: number }[] | undefined;
  // An upload started before R1193 has no session, so the bucket is asked what it holds every time:
  // part 1 gives the size it was cut with (see legacyPartSize). Each part link is pinned to its exact size.
  if (b.list || !s) {
    try {
      const have = await mp.list(m.storageKey, b.uploadId);
      uploaded = have.map((p) => ({ n: p.n, size: p.size }));
      // The bucket's list is the truth: bring the session's record in line with it.
      if (s) await recordParts(s, have.map((p) => ({ n: p.n, etag: p.etag, size: p.size })));
    } catch (e) {
      if ((e as { code?: string }).code === "NoSuchUpload") throw expired();
      throw e;
    }
  } else if (b.done.length) await recordParts(s, b.done);
  // R1591: files over 2 GiB are possible now; `size` is an Int capped there, sizeBytes holds the exact figure.
  const bytes = mediaBytes(m);
  const partSize = s?.chunkSize ?? legacyPartSize(uploaded, bytes);
  const total = s?.totalParts ?? Math.ceil(bytes / partSize);
  const wanted = [...new Set(b.parts)].filter((n) => n <= total);
  if (!b.list) uploaded = undefined;
  const urls = await mp.sign(m.storageKey, b.uploadId, bytes, wanted, partSize);
  return { urls, uploaded, partSize, total, ttl: mp.urlTtlSec };
}

export const directCompleteBody = z.object({
  mediaId: z.string().min(1),
  uploadId: z.string().min(1).max(1024).optional(),
  /** R1193: the last parts that landed, recorded on the session before the stitch */
  done: z.array(reportedPart).max(48).default([]),
});
/** R1596: the studio's /complete may carry telemetry (cleanTelemetry drops a bad field; never a 400). Not the public API. */
export const studioCompleteBody = directCompleteBody.extend({ t: z.unknown().optional() });

/** What the bucket holds must be parts 1..N, every one but the last the same size, adding up to the file. */
function covers(parts: { n: number; size: number }[], size: number, partSize: number) {
  const total = Math.ceil(size / partSize);
  if (parts.length !== total || parts.some((p, i) => p.n !== i + 1)) return false;
  if (parts.slice(0, -1).some((p) => p.size !== partSize)) return false;
  return parts.reduce((a, p) => a + p.size, 0) === size;
}

/**
 * Step 2: the browser says it's done. We verify the object really landed, is the declared size and is an MP4/MOV.
 * R1193: two completes at once (a retry racing the first, two tabs) can't both stitch and both queue processing:
 * a multipart session is claimed ("finalizing") before the stitch, and the media row is claimed before the enqueue.
 */
export async function completeDirectUpload(user: SessionUser, b: z.infer<typeof directCompleteBody>) {
  const m = await ownedMedia(user.id, b.mediaId);
  if (m.status !== "uploading") return { media: await exactView(m), replay: true as const }; // idempotent
  const mp = storage.multipart;
  const s = await db.uploadSession.findUnique({ where: { mediaId: m.id } });
  if (s && b.uploadId && b.uploadId !== s.uploadId) throw new HttpError(409, "That upload doesn't match this video. Drop it again to start fresh.", "UPLOAD_MISMATCH");
  if (s && sessionClosed(s)) throw new HttpError(410, "That upload expired. Drop the video again and we'll start fresh.", "EXPIRED");
  const uploadId = s?.uploadId ?? b.uploadId;
  if (s) {
    if (b.done.length) await recordParts(s, b.done);
    if (!(await claimFinalize(s.id))) {
      // Another request is stitching this upload right now. The browser asks again in a moment and gets its answer.
      const now = await db.media.findUnique({ where: { id: m.id } });
      if (now && now.status !== "uploading") return { media: await exactView(now), replay: true as const };
      throw new HttpError(409, "Almost there. We're still putting your video together.", "FINALIZING");
    }
  }
  const fail = async (status: "failed" | "release") => {
    if (!s) return;
    if (status === "release") await releaseFinalize(s.id);
    else await db.uploadSession.update({ where: { id: s.id }, data: { status: "failed" } });
  };

  let st: { size: number } | null;
  try {
    if (uploadId && mp) {
      // R2/S3 multipart: stitch the parts the bucket actually holds, after checking they cover the file.
      let parts;
      try {
        parts = await mp.list(m.storageKey, uploadId);
      } catch (e) {
        // NoSuchUpload after a successful complete (a retried request) is fine: the object is there.
        if ((e as { code?: string }).code !== "NoSuchUpload") throw e;
        parts = null;
      }
      if (parts) {
        if (!covers(parts, mediaBytes(m), s?.chunkSize ?? legacyPartSize(parts, mediaBytes(m)))) {
          if (s) await recordParts(s, parts.map((p) => ({ n: p.n, etag: p.etag, size: p.size })));
          throw new HttpError(409, "Some of the video is still missing. Let's finish that upload.", "PARTS_MISSING");
        }
        await mp.complete(m.storageKey, uploadId, parts);
      }
    }
    st = await storage.stat(m.storageKey);
  } catch (e) {
    await fail("release");
    throw e;
  }
  if (!st) {
    await fail("release");
    throw new HttpError(409, "We didn't receive the video yet. Let's try that upload again.", "NOT_UPLOADED");
  }
  if (Math.abs(st.size - mediaBytes(m)) > 0) {
    await storage.remove(m.storageKey).catch(() => {});
    await db.media.update({ where: { id: m.id }, data: { status: "failed" } });
    await fail("failed");
    throw new HttpError(422, "The upload arrived incomplete. Let's try again.", "SIZE_MISMATCH");
  }
  const { stream } = await storage.read(m.storageKey, { start: 0, end: 31 });
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c as Uint8Array));
  if (!looksLikeIsoBmff(Buffer.concat(chunks))) {
    await storage.remove(m.storageKey).catch(() => {});
    await db.media.update({ where: { id: m.id }, data: { status: "failed" } });
    await fail("failed");
    throw new HttpError(415, "That file says it's a video, but it doesn't look like one.", "NOT_VIDEO");
  }
  // Claim the row before queueing: only the request that moves it on queues processing (Cancel may have won).
  const claimed = await db.media.updateMany({ where: { id: m.id, status: "uploading" }, data: { status: "processing", ...sizeColumns(st.size) } });
  // R1209: counted once, at the size the bucket holds (the ledger is keyed by media, so a retry adds nothing).
  if (claimed.count === 1) await recordUpload(m, st.size);
  if (claimed.count === 1) await enqueue("VIDEO_PROCESS", { mediaId: m.id });
  if (s) await db.uploadSession.update({ where: { id: s.id }, data: { status: claimed.count === 1 ? "completed" : "aborted", completedParts: claimed.count === 1 ? s.totalParts : undefined } });
  const updated = await db.media.findUniqueOrThrow({ where: { id: m.id } });
  if (claimed.count !== 1 && updated.status === "failed") {
    // Cancel (or the sweeper) won while this request was stitching: its remove ran before the object existed,
    // so the file this stitch just made would be left behind with nothing counting or sweeping it.
    await storage.remove(m.storageKey).catch(() => {});
    throw new HttpError(409, "That upload was cancelled.", "CANCELLED");
  }
  return { media: await exactView(updated), ...(claimed.count === 1 ? {} : { replay: true as const }) };
}

/** R1596: mediaView's size is the Int column (clamped at 2 GiB); the studio's answers carry the exact size as a Number. */
export const exactView = async (m: Media) => ({ ...(await mediaView(m)), size: mediaBytes(m) });

export const directAbortBody = z.object({
  mediaId: z.string().min(1),
  /** Only for multipart uploads started before R1193, which have no session to read the upload id from. */
  uploadId: z.string().min(1).max(1024).optional(),
});

/**
 * R1193: Cancel. Tells the bucket to drop the parts of the caller's own unfinished upload and frees the space it
 * held against their storage. The row is claimed first, so a completion racing this keeps its file.
 * A finished upload is left alone (it is a video in the library by then).
 */
export async function abortDirectUpload(user: SessionUser, b: z.infer<typeof directAbortBody>): Promise<{ ok: true; status?: string }> {
  const m = await ownedMedia(user.id, b.mediaId);
  if (m.status !== "uploading") return { ok: true, status: m.status };
  const r = await db.media.updateMany({ where: { id: m.id, status: "uploading" }, data: { status: "failed" } });
  if (r.count !== 1) return { ok: true };
  const s = await db.uploadSession.findUnique({ where: { mediaId: m.id } });
  const uploadId = s?.uploadId ?? b.uploadId;
  if (uploadId && storage.multipart) await storage.multipart.abort(m.storageKey, uploadId).catch(() => {});
  if (s) await db.uploadSession.update({ where: { id: s.id }, data: { status: "aborted" } });
  await storage.remove(m.storageKey).catch(() => {});
  return { ok: true, status: "cancelled" };
}

/**
 * R1433: the public API and MCP only post a file that has finished uploading and processing. A file that isn't the caller's stays a plain 404 from ownedMedia, so this never says what someone
 * else's file is doing.
 */
export async function assertMediaReady(user: SessionUser, ids: (string | null | undefined)[]) {
  // R1425: a text post has no file, so there is nothing to wait for.
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return;
  const rows = await db.media.findMany({ where: { id: { in: unique }, status: { in: ["uploading", "processing", "failed"] } }, select: { id: true } });
  for (const r of rows) {
    const m = await ownedMedia(user.id, r.id);
    if (m.status === "failed") throw new HttpError(409, `File ${m.id} didn't finish uploading, so it can't be posted. Upload it again.`, "MEDIA_FAILED", { mediaId: m.id, status: m.status });
    throw new HttpError(409, `File ${m.id} is still ${m.status}. Check it again in a moment (GET /api/v1/media/${m.id}) and post it once its status is ready.`, "MEDIA_NOT_READY", { mediaId: m.id, status: m.status });
  }
}
