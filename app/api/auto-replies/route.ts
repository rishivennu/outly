import { json, route } from "@/lib/http";
import { autoRepliesHome, createRule } from "@/lib/auto-replies/store";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1455: keyword auto-replies of this studio (rules, what they sent lately, who may use them). Editors read only. R1464: and the dashboard's day counts, in the creator's zone. */
export const GET = route(async (_req, { user }) => json(await autoRepliesHome(user.id, user.scope, user.timezone), { headers: NO_STORE }), { limit: [60, 60_000] });

export const POST = route(
  async (req, { user }) => {
    const rule = await createRule(user.id, await req.json(), user.scope);
    return json({ rule }, { status: 201, headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
