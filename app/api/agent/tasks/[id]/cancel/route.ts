import { json, route } from "@/lib/http";
import { cancelTask } from "@/lib/agent/task";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1565: stops a task. Posts already changed stay changed and can be undone from the card. */
export const POST = route<{ params: { id: string } }>(async (_req, { user, params }) => json({ task: await cancelTask(user, params.id) }, { headers: NO_STORE }), { limit: [30, 60_000] });
