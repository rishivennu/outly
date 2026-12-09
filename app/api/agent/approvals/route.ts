import { json, route } from "@/lib/http";
import { listApprovals } from "@/lib/agent/engine";
import { APPROVAL_FILTER } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route(
  async (req, { user }) => {
    const raw = req.nextUrl.searchParams.get("status");
    const status = APPROVAL_FILTER.find((s) => s === raw) ?? null;
    return json({ approvals: await listApprovals(user.id, { status, take: 50 }) }, { headers: NO_STORE });
  },
  { limit: [60, 60_000] },
);
