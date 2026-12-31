import { json, route } from "@/lib/http";
import { answerAccess, grantAndResume, recheckTask } from "@/lib/agent/task";
import { TaskAccessBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * R1574: "Allow agent to manage these accounts" on a blocked change. The owner or a manager only (editors are stopped
 * in memberBlock, and grantAndResume checks again). Grants what that preview was blocked on, then previews the same
 * request again; the new preview still waits for its yes.
 * R1628: with a body it answers the access card: these accounts, for this task only or for this kind of change.
 */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const raw: unknown = await req.json().catch(() => null);
    if (!raw || typeof raw !== "object" || !("mode" in raw)) return json({ task: await grantAndResume(user, params.id) }, { headers: NO_STORE });
    const b = TaskAccessBody.parse(raw);
    const task = b.mode === "recheck" ? await recheckTask(user, params.id) : await answerAccess(user, params.id, { mode: b.mode, accountIds: b.accountIds });
    return json({ task }, { headers: NO_STORE });
  },
  { limit: [10, 60_000] },
);
