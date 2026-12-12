import { apiError, apiJson, apiRoute, readBytesCapped } from "@/lib/api-v1";
import { apiMedia } from "@/lib/api-v1-core";
import { FORM_SLACK_BYTES, mediaListQuery, mediaUploadQuery, SMALL_UPLOAD_BYTES } from "@/lib/api-v1-schemas";
import { mediaLibrary } from "@/lib/media/library";
import { HttpError } from "@/lib/http";
import { sha256 } from "@/lib/crypto";
import { bytesHash, BUSY_RETRY_SECONDS, cleanName, hashHead, withUploadSlot } from "@/lib/api-v1-uploads";
import type { NextRequest } from "next/server";
import { realUserId, type SessionUser } from "@/lib/auth";
import { idempotent } from "@/lib/idempotency";
import { isVideoFile, JPEG_MAX_BYTES, photoTooBig, storeDocument, storeJpeg, storeVideoStream } from "@/lib/media/upload-server";
import { DOC_MIME } from "@/lib/formats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The media library, newest first, as far as this key's person can see it (lib/media/reach.ts). */
export const GET = apiRoute(
  async (req, { user }) => {
    const p = mediaListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
    const lib = await mediaLibrary(user, { kind: p.kind, q: p.q, cursor: p.cursor });
    return apiJson({
      data: lib.files.map((f) => ({ id: f.id, name: f.name, kind: f.kind, bytes: f.bytes, duration: f.duration, width: f.width, height: f.height, pages: f.pages, createdAt: f.createdAt, thumbnailUrl: f.thumbnailUrl, uses: f.uses })),
      nextCursor: lib.nextCursor,
    });
  },
  { name: "media", as: () => ({ method: "GET", path: "/api/library" }) },
);

const MB = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;
const CAP = { bytes: SMALL_UPLOAD_BYTES, code: "USE_UPLOADS", message: `Files over ${MB(SMALL_UPLOAD_BYTES)} go straight to storage: start with POST /api/v1/media/uploads.` };
const wrongType = () => new HttpError(415, "Send an MP4 or MOV video, a JPEG photo or a PDF.", "UNSUPPORTED_TYPE");
/** R1445: a PDF only comes in one call (the uploads route takes videos), so this is its limit through the API. */
const pdfTooBig = () => new HttpError(413, `A PDF sent through the API can be up to ${MB(SMALL_UPLOAD_BYTES)} for now.`, "FILE_TOO_BIG");

/**
 * R1433: one file in one request, through the studio's own pipeline (lib/media/upload-server.ts). The body is the
 * file (Content-Type video/mp4, video/quicktime, image/jpeg or application/pdf, name in ?name=), or multipart/form-data with the file
 * in a "file" field. apiRoute has checked the key, the plan and the member's role before this reads a byte, and only
 * ONE_CALL_IN_FLIGHT of these run at once in a process (503 uploads_busy past it, before the body is read).
 */
export const POST = apiRoute(
  async (req, { user }) => {
    const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const declared = Number(req.headers.get("content-length") ?? NaN);
    if (!Number.isFinite(declared) || declared <= 0)
      return apiError(411, "length_required", "Send the file with a Content-Length header, or use POST /api/v1/media/uploads for a file sent in pieces.");
    const query = mediaUploadQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
    const name = cleanName(query.name);
    const res = await withUploadSlot((signal) => oneCall(req, user, type, declared, name, signal));
    return res ?? apiError(503, "uploads_busy", "Outlly is taking in a lot of files right now. Try again in a few seconds.", {}, { "Retry-After": String(BUSY_RETRY_SECONDS) });
  },
  { name: "media.upload", limit: [20, 60_000], per: "studio", as: () => ({ method: "POST", path: "/api/media" }) },
);

/**
 * The bytes are read before the Idempotency-Key is looked up, so the fingerprint covers them: the whole body when it
 * is held anyway (a JPEG, a form), the first 64 KB and the length when it streams (a raw video). The same key with
 * other bytes is refused 422; a replay stores and holds nothing.
 */
async function oneCall(req: NextRequest, user: SessionUser, type: string, declared: number, name: string | undefined, signal: AbortSignal) {
  const keyed = (hash: string, run: () => Promise<Response>) =>
    idempotent(req, realUserId(user), "v1:media", run, { fingerprint: sha256(`${type}|${name ?? ""}|${declared}|${hash}`) });

  if (type === "multipart/form-data") {
    if (declared > SMALL_UPLOAD_BYTES + FORM_SLACK_BYTES) throw new HttpError(413, CAP.message, CAP.code);
    let raw = await readBytesCapped(req, SMALL_UPLOAD_BYTES + FORM_SLACK_BYTES);
    if (!raw) throw new HttpError(413, CAP.message, CAP.code);
    return keyed(bytesHash(raw), async () => {
      const form = await new Response(raw, { headers: { "content-type": req.headers.get("content-type")! } }).formData().catch(() => null);
      raw = null; // the form holds the file from here
      const file = form?.get("file");
      if (!file || typeof file === "string") throw new HttpError(400, 'Put the file in a form field named "file".', "NO_FILE");
      const mime = file.type.split(";")[0]!.toLowerCase();
      const filename = name ?? cleanName(file.name) ?? defaultName(mime);
      if (mime === "image/jpeg") return created(await storeJpeg(user, { filename, bytes: new Uint8Array(await file.arrayBuffer()), signal }));
      if (mime === DOC_MIME) return created(await storeDocument(user, { filename, declared: file.size, body: new Uint8Array(await file.arrayBuffer()), signal }));
      if (!isVideoFile(mime, filename)) throw wrongType();
      return created(await storeVideoStream(user, { filename, mime, declared: file.size, body: file.stream() }, { ...CAP, signal }));
    });
  }
  if (type === "image/jpeg") {
    if (declared > JPEG_MAX_BYTES) throw photoTooBig();
    const bytes = await readBytesCapped(req, JPEG_MAX_BYTES);
    if (!bytes) throw photoTooBig();
    return keyed(bytesHash(bytes), async () => created(await storeJpeg(user, { filename: name ?? defaultName(type), bytes, signal })));
  }
  if (type === DOC_MIME) {
    if (declared > SMALL_UPLOAD_BYTES) throw pdfTooBig();
    const bytes = await readBytesCapped(req, SMALL_UPLOAD_BYTES);
    if (!bytes) throw pdfTooBig();
    return keyed(bytesHash(bytes), async () => created(await storeDocument(user, { filename: name ?? defaultName(type), declared: bytes.length, body: bytes, signal })));
  }
  const filename = name ?? defaultName(type);
  if (!isVideoFile(type, filename)) throw wrongType();
  // Over the one-call cap it is refused before a byte is read, so there is nothing to hash.
  const head = declared <= SMALL_UPLOAD_BYTES && req.body ? await hashHead(req.body) : null;
  return keyed(head?.hash ?? "", async () => created(await storeVideoStream(user, { filename, mime: type, declared, body: head ? head.body : req.body }, { ...CAP, signal })));
}

const defaultName = (mime: string) => (mime === "image/jpeg" ? "photo.jpg" : mime === DOC_MIME ? "document.pdf" : mime === "video/quicktime" ? "video.mov" : "video.mp4");

const created = (m: Parameters<typeof apiMedia>[0]) => apiJson({ data: apiMedia(m) }, 201);
