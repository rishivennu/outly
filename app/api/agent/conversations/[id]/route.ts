import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { ConversationPatch, conversationView, deleteConversation, updateConversation } from "@/lib/agent/engine";
import { reachOf } from "@/lib/agent/task";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1572 ?before=<message id>: the page of older messages, with the runs and task cards they point at. */
export const GET = route<{ params: { id: string } }>(
  async (req, { user, params }) => json({ conversation: await conversationView(user.id, params.id, reachOf(user), { before: new URL(req.url).searchParams.get("before")?.slice(0, 64) || null }) }, { headers: NO_STORE }),
  { limit: [60, 60_000] },
);

/** R1554: rename a chat or archive it (archived: false brings it back). R1574: or set its accounts (accountIds, null = all). */
export const PATCH = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const patch = ConversationPatch.parse(await req.json().catch(() => ({})));
    return json({ conversation: await updateConversation(user.id, params.id, patch, { actorId: realUserId(user), role: user.role, scope: user.scope }) }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);

/** R1554: refused with 409 RUN_ACTIVE while a task in the chat is still going; finished tasks are kept. */
export const DELETE = route<{ params: { id: string } }>(
  async (_req, { user, params }) => json(await deleteConversation(user.id, params.id, { actorId: realUserId(user), role: user.role }), { headers: NO_STORE }),
  { limit: [20, 60_000] },
);
