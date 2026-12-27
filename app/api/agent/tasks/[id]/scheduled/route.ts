import { json, route } from "@/lib/http";
import { taskScheduledPage } from "@/lib/agent/task";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1595: the next page of a task's scheduled card (`?cursor=` from the page before). */
export const GET = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const raw = req.nextUrl.searchParams.get("cursor");
    const cursor = raw && raw.length <= 200 ? raw : null;
    return json(await taskScheduledPage(user, params.id, cursor), { headers: NO_STORE });
  },
  { limit: [120, 60_000] },
);
