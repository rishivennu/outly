import { json, route } from "@/lib/http";
import { advanceRun, runView } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const POST = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    await advanceRun(user.id, params.id, { budgetMs: 10_000 });
    return json({ run: await runView(user.id, params.id) }, { headers: NO_STORE });
  },
  { limit: [40, 60_000] },
);
