import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { listTemplates, saveTemplate } from "@/lib/editor/brand";

export const dynamic = "force-dynamic";

/** R1567: this studio's Editor templates, newest first. */
export const GET = route(async (_req, { user }) => {
  await assertEditor(user.id);
  return json(await listTemplates(user.id), { headers: { "cache-control": "private, no-store" } });
});

/** R1567: saves a project's layout and text styles as a template. Body { projectId, name? }. Its files, sound and captions stay behind. */
export const POST = route(
  async (req, { user }) => {
    await assertEditor(user.id);
    return json({ template: await saveTemplate(user.id, { id: realUserId(user) }, await req.json().catch(() => ({}))) }, { status: 201 });
  },
  { limit: [20, 60_000], maxBody: 1_000 },
);
