import { json, route } from "@/lib/http";
import { HttpError } from "@/lib/http";
import { completeDirectUpload, studioCompleteBody } from "@/lib/media/upload-server";
import { telemetryComplete, uploadCtx } from "@/lib/media/upload-telemetry-server";

/** R1596: answers that end an upload for good (the others are retried by the browser). */
const FINAL = new Set(["SIZE_MISMATCH", "NOT_VIDEO", "CANCELLED", "EXPIRED", "UPLOAD_MISMATCH"]);

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Step 2: the browser says it's done; the object is checked and claimed in lib/media/upload-server.ts completeDirectUpload. */
export const POST = route(async (req, { user }) => {
  const b = studioCompleteBody.parse(await req.json());
  const { t, ...body } = b;
  const t0 = performance.now();
  try {
    const { replay, ...r } = await completeDirectUpload(user, body);
    // R1596: a replayed complete (a retry, a second tab) answered from the row; the first one already recorded it.
    if (!replay) await telemetryComplete(user.id, uploadCtx(req), { mediaId: b.mediaId, t, serverMs: performance.now() - t0, ok: (r.media as { status?: string } | null)?.status !== "failed" });
    return json(r);
  } catch (e) {
    const code = e instanceof HttpError ? e.code : undefined;
    if (code && FINAL.has(code)) await telemetryComplete(user.id, uploadCtx(req), { mediaId: b.mediaId, t, serverMs: performance.now() - t0, ok: false, failureCode: code });
    throw e;
  }
});
