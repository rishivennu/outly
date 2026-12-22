import { json, route } from "@/lib/http";
import { advanceTask } from "@/lib/agent/task";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * R1565: the task card asks here for progress. A GET on purpose: it carries an approved change on for a few seconds,
 * and the client only announces "posts changed" after writes, so polling never refreshes every other screen.
 */
export const GET = route<{ params: { id: string } }>(async (_req, { user, params }) => json({ task: await advanceTask(user, params.id) }, { headers: NO_STORE }), { limit: [120, 60_000] });
