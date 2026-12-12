import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { restoreClip } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";

/** R1476: a deleted clip back from Trash, with its file and its video. Repeating it changes nothing. */
export const POST = route(
  async (_req, { user, params }) => json({ clip: await restoreClip(user.id, params.id, { id: realUserId(user), role: user.role }) }),
  { limit: [60, 60_000] },
);
