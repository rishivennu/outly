import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { approveCandidate, rejectCandidate, renderCandidate } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";

const body = z.object({ action: z.enum(["approve", "reject", "render"]) });

/**
 * R1321: approve a moment (it becomes a clip, once) or reject it. R1361: approve = Keep (the clip's render is queued
 * when it has none), reject discards its clip and bins the render, render = a preview clip that is not kept.
 */
export const POST = route(
  async (req, { user, params }) => {
    const b = body.parse(await req.json());
    const actor = { id: realUserId(user), role: user.role };
    if (b.action === "approve" || b.action === "render") {
      const r = b.action === "approve" ? await approveCandidate(user.id, params.id, actor) : await renderCandidate(user.id, params.id, actor);
      return json(r, { status: r.created ? 201 : 200 });
    }
    return json({ candidate: await rejectCandidate(user.id, params.id, actor) });
  },
  { limit: [60, 60_000] },
);
