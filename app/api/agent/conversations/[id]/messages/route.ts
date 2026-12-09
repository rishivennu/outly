import { json, route } from "@/lib/http";
import { sendMessage } from "@/lib/agent/engine";
import { SendBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** One chat turn: starts the task, works on it for up to 8 s, answers with what the steps report. */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const body = SendBody.parse(await req.json());
    return json(await sendMessage(user, params.id, body, { budgetMs: 8000 }), { headers: NO_STORE });
  },
  { limit: [20, 60_000] },
);
