import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { createParts } from "@/lib/clipper/jobs";
import { PARTS_MAX } from "@/lib/clipper/modes-core";

export const dynamic = "force-dynamic";

const body = z.object({
  parts: z
    .array(z.object({ start: z.number().finite().min(0), end: z.number().finite().min(0), title: z.string().trim().max(120).nullable().optional() }))
    .min(1)
    .max(PARTS_MAX),
});

/**
 * R1590: a Sequential Split or Manual Clipping job's parts, in the order they are watched. Split parts are checked to
 * cover the whole video end to end; the same parts again change nothing (lib/clipper/jobs.ts createParts).
 */
export const POST = route(
  async (req, { user, params }) => {
    const b = body.parse(await req.json());
    const out = await createParts(user.id, params.id, b, { id: realUserId(user), role: user.role });
    return json(out, { status: out.created ? 201 : 200 });
  },
  { limit: [30, 60_000] },
);
