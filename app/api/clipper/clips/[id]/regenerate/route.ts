import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { regenerateCopy, regenerateMoment } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";

const body = z.object({ what: z.enum(["copy", "moment"]).default("copy") });

/**
 * R1321: redraft title, hook, caption and hashtags from the clip's own words (deterministic, no model).
 * R1361: `{ what: "moment" }` re-fits the range to whole sentences around the same point and renders it again.
 */
export const POST = route(
  async (req, { user, params }) => {
    const b = body.parse(await req.json().catch(() => ({})));
    const actor = { id: realUserId(user), role: user.role };
    return json({ clip: b.what === "moment" ? await regenerateMoment(user.id, params.id, actor) : await regenerateCopy(user.id, params.id, actor) });
  },
  { limit: [60, 60_000] },
);
