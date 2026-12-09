import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { advanceRun, resumeRun, runView } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const POST = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    await resumeRun(user.id, params.id, { actorId: realUserId(user), role: user.role });
    await advanceRun(user.id, params.id, { budgetMs: 8000 });
    return json({ run: await runView(user.id, params.id) }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
