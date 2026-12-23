import "server-only";
import { db } from "../db";
import { isImageMime, isPdfMime } from "../formats";
import { agentModel } from "./ai";
import { agentConfig } from "./config";
import { accountCapabilities } from "./capabilities";
import { plannerTools, toolsDoc } from "./registry";
import { allowedAccount } from "./tools/common";
import { buildPlanPrompt, keywordPlan, replyAsk, usablePlan, validatePlan, type PlanAccount, type PlanCtx, type PlanHistory, type PlanMedia, type PlanTool } from "./planner-core";
import type { AgentPlan, AgentSettingsView } from "./types";

/**
 * R1410: plan one run. One model call (temperature 0, 12 s) proposes steps; validatePlan keeps only what is safe.
 * No model, a refused allowance or an unusable answer: the keyword plan, run through the same checks.
 */
export async function planRun(p: {
  ownerId: string;
  actorId: string;
  scope: string[] | null;
  tz: string;
  now: Date;
  instruction: string;
  mediaIds: string[];
  accountIds: string[];
  settings: AgentSettingsView;
  runId: string;
  /** R1574: the chat so far (planner-core.ts chatHistory). */
  history?: PlanHistory | null;
}): Promise<AgentPlan> {
  const [caps, mediaRows, cfg, knowledge] = await Promise.all([
    accountCapabilities(p.ownerId, p.scope, p.settings, p.now).catch(() => []),
    p.mediaIds.length
      ? db.media.findMany({ where: { id: { in: p.mediaIds.slice(0, 10) }, userId: p.ownerId, deletedAt: null }, select: { id: true, mimeType: true, originalFilename: true } })
      : Promise.resolve([]),
    agentConfig().catch(() => null),
    Promise.all([
      db.agentKnowledge.count({ where: { ownerId: p.ownerId, active: true, deletedAt: null } }),
      db.agentKnowledge.count({ where: { ownerId: p.ownerId, active: true, deletedAt: null, kind: { in: ["prohibited", "avoid"] } } }),
    ]).catch(() => [0, 0] as const),
  ]);
  const scopeCtx = { scope: p.scope, settings: p.settings };
  const accounts: PlanAccount[] = caps
    .filter((a) => allowedAccount(scopeCtx, { id: a.accountId, platform: a.platform }) && (!p.accountIds.length || p.accountIds.includes(a.accountId)))
    .map((a) => ({ id: a.accountId, platform: a.platform, practice: a.practice, handle: a.handle, caps: a.caps }));
  // Keep the creator's order of attachments: the first one is the post's main file.
  const media: PlanMedia[] = p.mediaIds
    .map((id) => mediaRows.find((m) => m.id === id))
    .filter((m): m is (typeof mediaRows)[number] => !!m)
    // R1445: a PDF (a LinkedIn document) isn't something the assistant can post or read yet, so it is left out.
    .filter((m) => !isPdfMime(m.mimeType))
    .map((m) => ({ id: m.id, kind: isImageMime(m.mimeType) ? "image" : "video", name: m.originalFilename }));
  const tools = plannerTools();
  const planTools: PlanTool[] = tools.map((t) => ({ name: t.name, input: t.input, approval: t.approval, category: t.category, sideEffect: t.sideEffect }));
  const ctx: PlanCtx = { instruction: p.instruction, tools: planTools, accounts, media, tz: p.tz, now: p.now, maxSteps: cfg?.maxStepsPerRun ?? 20 };
  const byKeywords = (): AgentPlan => {
    const kw = keywordPlan(p.instruction, ctx);
    const checked = validatePlan(kw, ctx).plan;
    return { ...checked, intent: kw.intent, questions: [...new Set([...kw.questions, ...checked.questions])].slice(0, 3), source: "keywords" };
  };
  // R1451: a plain "reply to the comments on my last post" is always the same one step, so no model is asked (it
  // used to name posts and comments it could not know, and the run failed on them).
  if (!media.length && replyAsk(p.instruction, true)) return byKeywords();

  const { system, prompt } = buildPlanPrompt({
    instruction: p.instruction,
    toolsDoc: toolsDoc(tools),
    accounts,
    media,
    tz: p.tz,
    now: p.now,
    maxSteps: ctx.maxSteps,
    knowledge: { total: knowledge[0], prohibited: knowledge[1] },
    replyMode: p.settings.replyMode,
    history: p.history,
  });
  const raw = await agentModel<unknown>(p.ownerId, system, prompt, { temperature: 0, timeoutMs: 12_000, runId: p.runId, maxTokens: 2_000 }).catch(() => null);
  if (raw && typeof raw === "object") {
    const v = validatePlan(raw, ctx);
    const rawSteps = Array.isArray((raw as { steps?: unknown }).steps) ? (raw as { steps: unknown[] }).steps.length : 0;
    if (usablePlan(v, rawSteps)) return v.plan;
    if (v.issues.length) console.warn("[agent] plan_fallback", { runId: p.runId, issues: v.issues.slice(0, 5) });
  }
  return byKeywords();
}
