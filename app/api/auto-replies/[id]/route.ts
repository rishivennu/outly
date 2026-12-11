import { json, route } from "@/lib/http";
import { deleteRule, updateRule } from "@/lib/auto-replies/store";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1455: change one auto-reply (only the fields sent), or switch it on or off. */
export const PATCH = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const rule = await updateRule(user.id, String(params.id).slice(0, 64), await req.json(), user.scope);
    return json({ rule }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);

export const DELETE = route<{ params: { id: string } }>(
  async (_req, { user, params }) => json(await deleteRule(user.id, String(params.id).slice(0, 64), user.scope), { headers: NO_STORE }),
  { limit: [30, 60_000] },
);
