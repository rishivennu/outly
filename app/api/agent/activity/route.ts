import { json, route } from "@/lib/http";
import { listEvents } from "@/lib/agent/audit";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route(
  async (req, { user }) => {
    const cursor = req.nextUrl.searchParams.get("cursor")?.slice(0, 64) || null;
    const runId = req.nextUrl.searchParams.get("runId")?.slice(0, 64) || null;
    return json(await listEvents(user.id, { cursor, runId, take: 30 }), { headers: NO_STORE });
  },
  { limit: [60, 60_000] },
);
