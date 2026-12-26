import { json, route } from "@/lib/http";
import { isHoldId, releaseHold } from "@/lib/schedule/calendar-server";

export const dynamic = "force-dynamic";

/** R1589: a preview closed without booking lets its reserved times go (they would expire in 30 minutes anyway). */
export const DELETE = route(
  async (req, { user }) => {
    const id = req.nextUrl.searchParams.get("id");
    if (isHoldId(id)) await releaseHold(user.id, id);
    return json({ ok: true });
  },
  { limit: [60, 60_000] },
);
