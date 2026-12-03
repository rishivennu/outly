import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { retryFailedRenders } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";

const body = z.object({ action: z.literal("retry_failed") });

/** R1361: every failed clip of the job goes back in the server render queue. */
export const POST = route(
  async (req, { user, params }) => {
    body.parse(await req.json());
    return json(await retryFailedRenders(user.id, params.id, { id: realUserId(user), role: user.role }), { status: 202 });
  },
  { limit: [30, 60_000] },
);
