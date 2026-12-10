import { apiJson, apiRoute, readApiJson } from "@/lib/api-v1";
import { apiMedia } from "@/lib/api-v1-core";
import { uploadCompleteBody } from "@/lib/api-v1-schemas";
import { db } from "@/lib/db";
import { completeDirectUpload } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * R1433: the bytes are in. The studio's own check runs (the object is there, is the declared size and really is an
 * MP4/MOV), then processing starts. Calling it again answers the same file, so a retry is safe.
 */
export const POST = apiRoute(
  async (req, { user, params }) => {
    const body = uploadCompleteBody.parse(await readApiJson(req));
    const r = await completeDirectUpload(user, { ...body, mediaId: params.id });
    return apiJson({ data: apiMedia(await db.media.findUniqueOrThrow({ where: { id: r.media.id } })) });
  },
  { name: "media.uploads.complete", limit: [60, 60_000], as: () => ({ method: "POST", path: "/api/media/direct/complete" }) },
);
