import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { reportRender, requestRender } from "@/lib/clipper/jobs";
import { EXECUTORS } from "@/lib/clipper/settings-core";

export const dynamic = "force-dynamic";

const body = z.union([
  z.object({ action: z.literal("start") }),
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("rendering"), executor: z.enum(EXECUTORS).optional() }),
    z.object({ status: z.literal("rendered"), mediaId: z.string().min(1).max(64), executor: z.enum(EXECUTORS).optional() }),
    z.object({ status: z.literal("failed"), error: z.string().max(500), executor: z.enum(EXECUTORS).optional() }),
  ]),
]);

/**
 * R1361: `{ action: "start" }` queues a server render (first time, after a failure, after an edit; 503 when this
 * server has no ffmpeg). R1321: the in-tab executor still reports its own render; "rendered" names the owner's Media.
 */
export const POST = route(
  async (req, { user, params }) => {
    const b = body.parse(await req.json());
    const actor = { id: realUserId(user), role: user.role };
    if ("action" in b) return json({ clip: await requestRender(user.id, params.id, actor) }, { status: 202 });
    return json({ clip: await reportRender(user.id, params.id, b, actor) });
  },
  { limit: [60, 60_000] },
);
