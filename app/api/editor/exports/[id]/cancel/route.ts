import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { cancelExport } from "@/lib/editor/export";

export const dynamic = "force-dynamic";

/** R1564: stop an export. Its minutes come back. */
export const POST = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json({ export: await cancelExport(user.id, params.id) });
  },
  { limit: [30, 60_000] },
);
