import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { assertInboxWrite, setInboxStatus } from "@/lib/agent/community";

export const dynamic = "force-dynamic";

/** R1410: mark one inbox item resolved. Outlly-side only; nothing is sent. */
export const POST = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    await assertInboxWrite(user, { agentWorks: false });
    const item = await setInboxStatus(user.id, String(params.id).slice(0, 64), user.scope, "resolved", realUserId(user));
    return json({ item }, { headers: { "Cache-Control": "no-store" } });
  },
  { limit: [60, 60_000] },
);
