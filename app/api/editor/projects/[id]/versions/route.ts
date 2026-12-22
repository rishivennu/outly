import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { RestoreBody, listVersions, restoreVersion } from "@/lib/editor/projects";

export const dynamic = "force-dynamic";

/** R1562: the kept versions of a project's timeline, newest first. */
export const GET = route(async (_req, { user, params }) => {
  await assertEditor(user.id);
  return json({ versions: await listVersions(user.id, params.id) }, { headers: { "cache-control": "private, no-store" } });
});

/** R1562: restore {revision} over the current one ({from}, the revision on screen); what was there is kept first. */
export const POST = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    const b = RestoreBody.parse(await req.json());
    return json({ project: await restoreVersion(user.id, params.id, b, { id: realUserId(user) }) });
  },
  { limit: [30, 60_000] },
);
