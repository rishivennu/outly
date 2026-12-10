import { json, route } from "@/lib/http";
import { storage } from "@/lib/storage";
import { ALLOWED_EXT, ALLOWED_VIDEO_MIME } from "@/lib/media/probe";
import { uploadLimitBytes } from "@/lib/billing/entitlements";
import { legacyMeter, storageUsageFor } from "@/lib/storage/quota";
import { directStartBody, noDirect, startDirectUpload } from "@/lib/media/upload-server";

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
    return json(await startDirectUpload(user, directStartBody.parse(await req.json())), { status: 201 });
  },
  { limit: [20, 60_000] },
);
