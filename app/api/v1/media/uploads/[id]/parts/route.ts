import { apiJson, apiRoute, readApiJson } from "@/lib/api-v1";
import { uploadPartsBody } from "@/lib/api-v1-schemas";
import { assertApiDirect } from "@/lib/api-v1-uploads";
import { signDirectParts } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** R1433: presigned PUT URLs for up to 24 parts of a multipart upload, each pinned to its part's exact size. Ask again when they run out. */
export const POST = apiRoute(
  async (req, { user, params }) => {
    const body = uploadPartsBody.parse(await readApiJson(req));
    assertApiDirect();
    const r = await signDirectParts(user, { ...body, mediaId: params.id });
    return apiJson({ data: { urls: r.urls, uploaded: r.uploaded, partSize: r.partSize, total: r.total, urlTtlSeconds: r.ttl } });
  },
  { name: "media.uploads.parts", limit: [120, 60_000], as: () => ({ method: "POST", path: "/api/media/direct/parts" }) },
);
