import { realUserId } from "@/lib/auth";
import { HttpError, json, route } from "@/lib/http";
import { assertAiCaptions } from "@/lib/billing/entitlements";
import { chargeAi } from "@/lib/ai-quota";
import { activeAiGrant } from "@/lib/ai/entitlements";
import { gemini } from "@/lib/ai/creative";
import { env } from "@/lib/env";
import { detect, ownedJob, type AskJson } from "@/lib/clipper/jobs";
import { parseSettings } from "@/lib/clipper/settings-core";
import { clipperBudget, clipperCap } from "@/lib/clipper/budget";
import { unavailableVerdict, type BudgetVerdict } from "@/lib/clipper/budget-core";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * R1321: find the moments worth a clip. With a Gemini key (and the AI entitlement, or an Unlimited AI grant on
 * "other") the model reads the transcript; without one the rule detector runs, and the response says so in
 * `detector`. Either way the ranking is deterministic (candidates-core) and every candidate carries its reason.
 * R1326: the caller's daily clipper budget (lib/clipper/budget-core.ts) is checked before the charge; over it, the
 * rule detector runs and `budget` says why, so the fallback is never silent. A budget that cannot be read fails
 * closed to the rules as well (R1328 review), never to unlimited AI.
 */
export const POST = route(
  async (_req, { user, params }) => {
    const uid = realUserId(user);
    // Check the stage before any charge: a double click, a cancelled job or a repeat costs nothing.
    const j = await ownedJob(user.id, params.id);
    if (j.status !== "running" || j.stage !== "detect") throw new HttpError(409, `This job is ${j.status} at the ${j.stage} stage; it is not waiting for detection.`, "BAD_TRANSITION");
    // R1590: a Sequential Split or Manual job has the creator's own parts: nothing is detected, and no AI is charged.
    if (parseSettings(j.settings).mode !== "ai") throw new HttpError(409, "This video is split by your own points, so there are no moments to detect.", "BAD_MODE");
    let ask: AskJson | null = null;
    let budget: BudgetVerdict | null = null;
    if (env.GEMINI_API_KEY) {
      const allowed = (await activeAiGrant(user.id, "other")) || (await assertAiCaptions(user.id).then(() => true, () => false));
      if (allowed) {
        budget = await clipperBudget(uid).catch(() => unavailableVerdict(clipperCap()));
        if (budget.allowed) {
          await chargeAi(uid, "ai", undefined, undefined, "other");
          ask = (system, prompt) => gemini<unknown>(system, prompt, { temperature: 0.4, timeoutMs: 30_000, models: ["gemini-3.6-flash", "gemini-flash-lite-latest", "gemini-3.5-flash-lite"], meter: { feature: "clipper", userId: uid } });
        }
      }
    }
    const out = await detect(user.id, params.id, { ask, actor: { id: uid, role: user.role }, note: budget && !budget.allowed ? { budget: budget.reason } : null });
    return json({ ...out, budget: budget ? { allowed: budget.allowed, reason: budget.reason, line: budget.line, spend: budget.spend, cap: budget.cap } : null });
  },
  { limit: [10, 60_000] },
);
