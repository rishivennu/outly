import { json, route } from "@/lib/http";
import { continueTask } from "@/lib/agent/task";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1565: carries a paused change on (after the emergency stop is lifted, or a long change that ran out of time). */
export const POST = route<{ params: { id: string } }>(async (_req, { user, params }) => json({ task: await continueTask(user, params.id) }, { headers: NO_STORE }), { limit: [30, 60_000] });
