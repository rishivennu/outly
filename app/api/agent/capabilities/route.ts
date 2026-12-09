import { json, route } from "@/lib/http";
import { accountCapabilities } from "@/lib/agent/capabilities";
import { getAgentSettings } from "@/lib/agent/settings";

export const dynamic = "force-dynamic";

/** R1410: what the agent can do on each account the signed-in person may use. */
export const GET = route(
  async (_req, { user }) => {
    const settings = await getAgentSettings(user.id);
    const accounts = await accountCapabilities(user.id, user.scope, settings, new Date());
    return json({ accounts }, { headers: { "Cache-Control": "no-store" } });
  },
  { limit: [60, 60_000] },
);
