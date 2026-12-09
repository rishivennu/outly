import { HttpError, json, route } from "@/lib/http";
import { listInbox } from "@/lib/agent/community";
import { INBOX_STATUSES, type InboxStatus } from "@/lib/agent/types";

export const dynamic = "force-dynamic";

/** R1410: the agent inbox, newest activity first, limited to the accounts the signed-in person may use. */
export const GET = route(
  async (req, { user }) => {
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    if (status && !(INBOX_STATUSES as readonly string[]).includes(status)) throw new HttpError(400, "Unknown status.", "VALIDATION");
    const cursor = sp.get("cursor");
    const page = await listInbox(user.id, user.scope, { status: (status as InboxStatus | null) ?? null, cursor: cursor ? cursor.slice(0, 64) : null });
    return json(page, { headers: { "Cache-Control": "no-store" } });
  },
  { limit: [60, 60_000] },
);
