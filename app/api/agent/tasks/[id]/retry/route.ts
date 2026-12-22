import { json, route } from "@/lib/http";
import { retryTask } from "@/lib/agent/task";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1565: tries the posts that failed once more. Posts already changed are not touched again. */
export const POST = route<{ params: { id: string } }>(async (_req, { user, params }) => json({ task: await retryTask(user, params.id) }, { headers: NO_STORE }), { limit: [20, 60_000] });
