import { json, route } from "@/lib/http";
import { taskChanges } from "@/lib/agent/task";
import { ChangesQuery } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1565: the posts one task touched, a page at a time: all, changed, problems or still waiting. */
export const GET = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const q = ChangesQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
    return json(await taskChanges(user, params.id, q), { headers: NO_STORE });
  },
  { limit: [120, 60_000] },
);
