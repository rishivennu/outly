import { json, route } from "@/lib/http";
import { assertInboxWrite } from "@/lib/agent/community";
import { deleteKnowledge, updateKnowledge } from "@/lib/agent/knowledge";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1410: change one knowledge entry (only the fields sent). Saving it verified is the creator's call, never the model's. */
export const PATCH = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    await assertInboxWrite(user, { agentWorks: false });
    const item = await updateKnowledge(user.id, String(params.id).slice(0, 64), await req.json());
    return json({ item }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);

export const DELETE = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    await assertInboxWrite(user, { agentWorks: false });
    await deleteKnowledge(user.id, String(params.id).slice(0, 64));
    return json({ ok: true }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
