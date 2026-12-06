import { route } from "@/lib/http";
import { ownedMedia } from "@/lib/services";
import { previewResponse } from "@/lib/media/preview";
import { partOf, previewKey } from "@/lib/media/preview-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * R1387: the one way the studio shows a stored file (?part=thumb for its picture). Every load checks the session
 * and the file's lock (owner, team member, R1373 workspace) and redirects to a short-lived signed link.
 * A file someone may not reach is the same 404 as one that does not exist.
 */
export const GET = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const m = await ownedMedia(user.id, String(params.id ?? "").slice(0, 40));
    return previewResponse(req, previewKey(m, partOf(req.nextUrl.searchParams.get("part"))));
  },
  { limit: [600, 60_000] },
);
