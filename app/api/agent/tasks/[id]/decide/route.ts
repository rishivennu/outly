import { json, route } from "@/lib/http";
import { decideTask } from "@/lib/agent/task";
import { TaskDecideBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1574: keep the original time, move to the next day, or a picked time, for posts whose requested time has passed. */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const b = TaskDecideBody.parse(await req.json().catch(() => ({})));
    return json({ task: await decideTask(user, params.id, { choice: b.choice, postId: b.postId ?? null, at: b.at ? new Date(b.at) : null }) }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
