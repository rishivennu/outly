import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { restoreJob } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";

/** R1476: a deleted video back in Clipper history, with the clips its delete moved to Trash. Repeating it changes nothing. */
export const POST = route(
  async (_req, { user, params }) => json(await restoreJob(user.id, params.id, { id: realUserId(user), role: user.role })),
  { limit: [30, 60_000] },
);
