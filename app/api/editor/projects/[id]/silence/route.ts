import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { findSilence } from "@/lib/editor/media-assist";

export const dynamic = "force-dynamic";

/**
 * R1564: the quiet stretches of one clip of the saved project, in timeline microseconds, ready to cut.
 * Body { clipId, noiseDb? (-70..-15, default -35), minMs? (200..10000, default 700) }. Changes nothing.
 */
export const POST = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    return json(await findSilence(user.id, params.id, await req.json().catch(() => ({}))));
  },
  { limit: [20, 60_000], maxBody: 1_000 },
);
