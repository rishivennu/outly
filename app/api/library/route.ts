import { json, route } from "@/lib/http";
import { mediaLibrary } from "@/lib/media/library";
import { isMediaKind, MEDIA_Q_MAX } from "@/lib/media/library-core";

export const dynamic = "force-dynamic";

/**
 * R1373: the media library. ?q= searches file names, ?kind=video|image narrows, ?mine=1 keeps this person's own
 * uploads (a team extra), ?cursor= is the next page. The owner always reads it; a team member needs "Shared media
 * library" on the owner's plan (402 with the upgrade popup otherwise). Inside a workspace it lists that workspace's
 * files and the ones shared with all of them.
 */
export const GET = route(
  async (req, { user }) => {
    const q = req.nextUrl.searchParams;
    const kind = q.get("kind");
    const cursor = q.get("cursor");
    const view = await mediaLibrary(user, {
      q: q.get("q")?.slice(0, MEDIA_Q_MAX) ?? null,
      kind: isMediaKind(kind) ? kind : "all",
      mine: q.get("mine") === "1",
      cursor: cursor && cursor.length <= 40 ? cursor : null,
    });
    return json(view, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [120, 60_000] },
);
