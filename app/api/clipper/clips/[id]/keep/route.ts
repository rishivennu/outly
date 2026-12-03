import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { keepClip } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";

const body = z.object({ kept: z.boolean() });

/** R1361: Keep a clip (queues its render when it has none) or take Keep back. Same as PATCH { status }. */
export const POST = route(
  async (req, { user, params }) => json({ clip: await keepClip(user.id, params.id, body.parse(await req.json()).kept, { id: realUserId(user), role: user.role }) }),
  { limit: [60, 60_000] },
);
