import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { duplicateProject } from "@/lib/editor/projects";

export const dynamic = "force-dynamic";

/** R1562: a copy of the project, timeline and all (it starts with no versions of its own). */
export const POST = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json({ project: await duplicateProject(user.id, params.id, { id: realUserId(user) }) }, { status: 201 });
  },
  { limit: [30, 60_000] },
);
