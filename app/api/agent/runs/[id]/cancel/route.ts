import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { cancelRun } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const POST = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    return json({ run: await cancelRun(user.id, params.id, realUserId(user)) }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
