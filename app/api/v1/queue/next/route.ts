import { apiJson, apiRoute } from "@/lib/api-v1";
import { queueExcludeId } from "@/lib/api-v1-schemas";
import { nextSlotWithReason } from "@/lib/slots-server";

export const dynamic = "force-dynamic";

/** The earliest open queue slot. The MCP tool next_queue_slot answers the same, from the same "queue.next" allowance. */
export const GET = apiRoute(
  async (req, { user }) => {
    const id = queueExcludeId.safeParse(req.nextUrl.searchParams.get("exclude"));
    return apiJson({ data: await nextSlotWithReason(user, new Date(), id.success ? id.data : null) });
  },
  { name: "queue.next", limit: [60, 60_000], as: () => ({ method: "GET", path: "/api/queue/next" }) },
);
