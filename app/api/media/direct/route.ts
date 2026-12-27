import { json, route } from "@/lib/http";
import { storage } from "@/lib/storage";
import { ALLOWED_EXT, ALLOWED_VIDEO_MIME } from "@/lib/media/probe";
import { uploadLimitBytes } from "@/lib/billing/entitlements";
import { legacyMeter, storageUsageFor } from "@/lib/storage/quota";
import { exactView, noDirect, reusableMedia, startDirectUpload, studioStartBody } from "@/lib/media/upload-server";
import { telemetryStart, uploadCtx } from "@/lib/media/upload-telemetry-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Tells the client how to upload: straight to the bucket when the driver allows it (Supabase TUS,
 * or R2/S3 presigned PUT / multipart), else stream through /api/media. Also the formats and size this
 * account may upload, shown before a file is picked.
 */
export const GET = route(async (_req, { user }) => {
  const [lim, usage] = await Promise.all([uploadLimitBytes(user.id), storageUsageFor(user.id)]);
  const st = legacyMeter(usage);
  return json({
    // R1209: the limit that binds (the monthly allowance on Free, kept storage on paid plans); `quota` has both.
    storage: { usedBytes: st.usedBytes, limitBytes: st.limitBytes, remainingBytes: st.remainingBytes, over: st.over, label: st.label, kind: st.kind },
    quota: usage,
    direct: Boolean(storage.createDirectUpload),
    maxBytes: lim.bytes,
    maxMb: lim.mb,
    planLimited: lim.planLimited,
    planName: lim.planName,
    chunkSize: storage.multipart?.partSize ?? 6 * 1024 * 1024,
    // The same lists POST checks, so the picker can say up front what will be taken.
    formats: { extensions: [...ALLOWED_EXT], mimeTypes: [...ALLOWED_VIDEO_MIME], label: "MP4 or MOV" },
  });
});

/** Step 1 of a direct upload (lib/media/upload-server.ts startDirectUpload). No video bytes touch our server. */
export const POST = route(
  async (req, { user }) => {
    if (!storage.createDirectUpload) throw noDirect();
    const b = studioStartBody.parse(await req.json());
    // R1596: the same file, already in the library and ready: no second copy (only when the client asks).
    if (b.reuse) {
      const same = await reusableMedia(user, b);
      if (same) return json({ reuse: same.id, media: await exactView(same) });
    }
    const up = await startDirectUpload(user, b);
    await telemetryStart(user.id, uploadCtx(req), { mediaId: up.mediaId, sessionId: "sessionId" in up ? up.sessionId : null, mode: up.mode, bytes: b.size, partSize: "partSize" in up ? up.partSize : null, parts: "parts" in up ? up.parts : 1, source: b.source });
    return json(up, { status: 201 });
  },
  { limit: [20, 60_000] },
);
