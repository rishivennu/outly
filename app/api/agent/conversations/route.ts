import { z } from "zod";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { createConversation, listConversations } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1554: ?archived=1 lists the archived chats instead, so they can be brought back. */
export const GET = route(
  async (req, { user }) => json({ conversations: await listConversations(user.id, { archived: new URL(req.url).searchParams.get("archived") === "1", who: { actorId: realUserId(user), role: user.role } }) }, { headers: NO_STORE }),
  { limit: [60, 60_000] },
);

/** R1574 `accountIds`: the accounts the new chat starts on (only the workspace's own are kept); none = all. */
const Body = z.object({ title: z.string().max(120).nullish(), accountIds: z.array(z.string().min(1).max(64)).max(50).nullish() });

export const POST = route(
  async (req, { user }) => {
    const body = Body.parse(await req.json().catch(() => ({})));
    return json({ conversation: await createConversation(user.id, realUserId(user), body.title ?? null, { accountIds: body.accountIds ?? null, scope: user.scope }) }, { status: 201, headers: NO_STORE });
  },
  { limit: [20, 60_000] },
);
