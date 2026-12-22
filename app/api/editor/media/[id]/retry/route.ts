import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { retryProxy } from "@/lib/editor/media";

export const dynamic = "force-dynamic";

/** R1564: make a file's preview copy, frame strip and waveform again. */
export const POST = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json({ media: await retryProxy(user.id, params.id) });
  },
  { limit: [30, 60_000] },
);
