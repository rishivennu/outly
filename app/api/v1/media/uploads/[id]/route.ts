import { apiJson, apiRoute } from "@/lib/api-v1";
import { abortDirectUpload } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** R1433: cancels an unfinished upload: the bucket drops its parts and the space it held is free again. A finished one is left alone. */
export const DELETE = apiRoute(
  async (_req, { user, params }) => {
    const r = await abortDirectUpload(user, { mediaId: params.id });
    return apiJson({ data: { id: params.id, status: r.status ?? "cancelled" } });
  },
  { name: "media.uploads.abort", limit: [30, 60_000], as: () => ({ method: "POST", path: "/api/media/direct/abort" }) },
);
