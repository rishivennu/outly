import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { suggestReframe } from "@/lib/editor/media-assist";

export const dynamic = "force-dynamic";

/**
 * R1564: the Clipper's face framing for one video clip of the saved project, as pieces of that clip (start, dur, in,
 * fit, crop) for a 9:16, 1:1 or 16:9 canvas. Body { clipId }. Changes nothing; the Editor splits and crops the clip.
 */
export const POST = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    return json(await suggestReframe(user.id, params.id, await req.json().catch(() => ({})), req.signal));
  },
  { limit: [10, 60_000], maxBody: 1_000 },
);
