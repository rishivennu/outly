import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { decideApproval } from "@/lib/agent/engine";
import { ApproveBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Owner or manager only (editors are stopped by memberBlock, and checkDecision checks the role again). */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const b = ApproveBody.parse(await req.json());
    const result = await decideApproval(user.id, realUserId(user), user.role, params.id, "approve", { ...{ version: b.version, note: b.note ?? null }, scope: user.scope, budgetMs: 8000 });
    return json(result, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
