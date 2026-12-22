import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { editorMedia } from "@/lib/editor/media";

export const dynamic = "force-dynamic";

/** R1564: one library file as the Editor uses it: its true size and length, and its preview copy, frame strip and waveform once made. */
export const GET = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json({ media: await editorMedia(user.id, params.id) }, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [600, 60_000] },
);
