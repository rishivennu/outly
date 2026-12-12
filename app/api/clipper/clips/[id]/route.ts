import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { clipsWithPosts, discardClip, ownedClip, updateClip } from "@/lib/clipper/jobs";
import { ASPECTS } from "@/lib/clipper/settings-core";

export const dynamic = "force-dynamic";

const patch = z.object({
  title: z.string().min(1).max(80).optional(),
  hook: z.string().max(300).nullable().optional(),
  caption: z.string().max(2200).nullable().optional(),
  hashtags: z.string().max(300).nullable().optional(),
  start: z.number().min(0).optional(),
  end: z.number().positive().optional(),
  aspect: z.enum(ASPECTS).optional(),
  reframe: z.unknown().optional(),
  subtitle: z.unknown().optional(),
  status: z.enum(["approved", "draft"]).optional(),
  render: z.boolean().optional(),
});

export const GET = route(async (_req, { user, params }) => json({ clip: (await clipsWithPosts(user.id, [await ownedClip(user.id, params.id)]))[0] }, { headers: { "cache-control": "private, no-store" } }));

/**
 * R1321: edit a clip's copy, timing, reframe or subtitles. Timing, aspect, reframe and subtitle changes make the render
 * stale (R1361: the old file goes to the Trash). R1361: `status` approved/draft is Keep, `render: true` queues the new render.
 */
export const PATCH = route(
  async (req, { user, params }) => json({ clip: await updateClip(user.id, params.id, patch.parse(await req.json()), { id: realUserId(user), role: user.role }) }),
  { limit: [120, 60_000] },
);

/**
 * R1321: discard a clip (its moment goes back to rejected). A published clip, or one with a post, is not discarded here.
 * R1476: a rendered clip goes to Trash with its file instead (POST ./restore brings it back).
 */
export const DELETE = route(async (_req, { user, params }) => json({ clip: await discardClip(user.id, params.id, { id: realUserId(user), role: user.role }) }), { limit: [60, 60_000] });
