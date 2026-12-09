import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { assertInboxWrite, syncInbox } from "@/lib/agent/community";

export const dynamic = "force-dynamic";

/** R1410: "Check now". Reads new comments and open DMs once and handles each by the reply settings. */
export const POST = route(
  async (req, { user }) => {
    await assertInboxWrite(user, { agentWorks: true });
    const summary = await syncInbox({ ownerId: user.id, actorId: realUserId(user), scope: user.scope, signal: req.signal });
    return json(summary, { headers: { "Cache-Control": "no-store" } });
  },
  { limit: [6, 60_000] },
);
