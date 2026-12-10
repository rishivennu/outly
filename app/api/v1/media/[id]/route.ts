import { apiJson, apiRoute } from "@/lib/api-v1";
import { apiMedia } from "@/lib/api-v1-core";
import { ownedMedia } from "@/lib/services";
import { purgeMedia, trashMedia } from "@/lib/storage/lifecycle";

export const dynamic = "force-dynamic";

/** One file, to poll after an upload: status goes uploading, processing, then ready (or failed). */
export const GET = apiRoute(
  async (_req, { user, params }) => apiJson({ data: apiMedia(await ownedMedia(user.id, params.id)) }),
  { name: "media.get", as: ({ params }) => ({ method: "GET", path: `/api/media/${params.id}` }) },
);

/**
 * The studio's own delete (lib/storage/lifecycle.ts): to Trash for 30 days, or for good with ?purge=1. A file still
 * uploading (cancel it instead) or used by a post is refused with 409, as in the app.
 */
export const DELETE = apiRoute(
  async (req, { user, params }) => {
    const purge = req.nextUrl.searchParams.get("purge") === "1";
    return apiJson({ data: purge ? await purgeMedia(user.id, params.id) : await trashMedia(user.id, params.id) });
  },
  { name: "media.delete", limit: [60, 60_000], as: ({ params }) => ({ method: "DELETE", path: `/api/media/${params.id}` }) },
);
