import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { advanceRun, answerRun, runView } from "@/lib/agent/engine";
import { AnswerBody } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const { text } = AnswerBody.parse(await req.json());
    await answerRun(user.id, params.id, text, { actorId: realUserId(user), role: user.role, scope: user.scope });
    await advanceRun(user.id, params.id, { budgetMs: 8000 });
    return json({ run: await runView(user.id, params.id) }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
