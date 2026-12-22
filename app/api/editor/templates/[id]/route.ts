import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { deleteTemplate, renameTemplate } from "@/lib/editor/brand";

export const dynamic = "force-dynamic";

/** R1567: renames a template. Body { name }. */
export const PATCH = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    return json({ template: await renameTemplate(user.id, params.id, await req.json().catch(() => ({}))) });
  },
  { limit: [60, 60_000], maxBody: 1_000 },
);

/** R1567: deletes a template. Projects made from it stay as they are. */
export const DELETE = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    await deleteTemplate(user.id, params.id);
    return json({ ok: true });
  },
  { limit: [60, 60_000] },
);
