import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { ProjectPatch, deleteProject, getProject, updateProject } from "@/lib/editor/projects";

export const dynamic = "force-dynamic";

/** R1562: one project with its timeline and the files it uses (links checked on every load, as everywhere). */
export const GET = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json({ project: await getProject(user.id, params.id) }, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [240, 60_000] },
);

/**
 * R1562: rename, archive or bring back, and save the timeline. A timeline save sends `revision`, the one it started
 * from; 409 STALE_REVISION (with the revision there now) when another tab saved first.
 */
export const PATCH = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    const b = ProjectPatch.parse(await req.json());
    return json({ project: await updateProject(user.id, params.id, b, { id: realUserId(user) }) });
  },
  { limit: [240, 60_000], maxBody: 1_200_000 },
);

/** R1562: out of the Editor. The files it used stay in the library. */
export const DELETE = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    await deleteProject(user.id, params.id);
    return json({ ok: true });
  },
  { limit: [60, 60_000] },
);
