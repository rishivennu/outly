import { json, route } from "@/lib/http";
import { listRuns, sendMessage } from "@/lib/agent/engine";
import { RunBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route(
  async (req, { user }) => {
    const cursor = req.nextUrl.searchParams.get("cursor")?.slice(0, 64) || null;
    return json(await listRuns(user.id, { cursor, take: 20 }), { headers: NO_STORE });
  },
  { limit: [60, 60_000] },
);

/** A task without a chat open: same as a chat turn in a new chat. */
export const POST = route(
  async (req, { user }) => {
    const b = RunBody.parse(await req.json());
    return json(await sendMessage(user, null, { text: b.instruction, mediaIds: b.mediaIds, accountIds: b.accountIds, clientKey: b.clientKey }, { budgetMs: 8000 }), { headers: NO_STORE });
  },
  { limit: [20, 60_000] },
);
