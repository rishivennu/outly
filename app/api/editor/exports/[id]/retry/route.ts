import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { retryExport } from "@/lib/editor/export";

export const dynamic = "force-dynamic";

/** R1564: run a failed or stopped export again (the same timeline and settings; its minutes are held again). */
export const POST = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json({ export: await retryExport(user.id, params.id) });
  },
  { limit: [20, 60_000] },
);
