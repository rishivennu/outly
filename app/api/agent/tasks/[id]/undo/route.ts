import { json, route } from "@/lib/http";
import { undoTask } from "@/lib/agent/task";
import { TaskUndoBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1565: puts back what this task changed, on every platform or only the ones named. Posts edited since are left alone. */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const b = TaskUndoBody.parse(await req.json().catch(() => ({})));
    return json({ task: await undoTask(user, params.id, b.platforms?.length ? b.platforms : null) }, { headers: NO_STORE });
  },
  { limit: [20, 60_000] },
);
