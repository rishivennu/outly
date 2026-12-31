import { json, route } from "@/lib/http";
import { approveTask } from "@/lib/agent/task";
import { TaskApproveBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1565: "yes" to the preview. Nothing is written before this; a high-risk change also needs `confirmed`. */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const b = TaskApproveBody.parse(await req.json().catch(() => ({})));
    return json({ task: await approveTask(user, params.id, { confirmed: b.confirmed === true, rev: b.rev }) }, { headers: NO_STORE });
  },
  { limit: [20, 60_000] },
);
