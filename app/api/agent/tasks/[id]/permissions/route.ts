import { json, route } from "@/lib/http";
import { grantAndResume } from "@/lib/agent/task";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * R1574: "Allow agent to manage these accounts" on a blocked change. The owner or a manager only (editors are stopped
 * in memberBlock, and grantAndResume checks again). Grants what that preview was blocked on, then previews the same
 * request again; the new preview still waits for its yes.
 */
export const POST = route<{ params: { id: string } }>(
  async (_req, { user, params }) => json({ task: await grantAndResume(user, params.id) }, { headers: NO_STORE }),
  { limit: [10, 60_000] },
);
