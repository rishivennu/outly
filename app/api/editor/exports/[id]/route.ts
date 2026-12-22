import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { getExport } from "@/lib/editor/export";

export const dynamic = "force-dynamic";

/** R1564: one export, for the progress the Editor shows while it runs. */
export const GET = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json({ export: await getExport(user.id, params.id) }, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [900, 60_000] },
);
