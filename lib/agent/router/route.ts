import "server-only";
import { HttpError } from "../../http";
import { agentModel } from "../ai";
import { agentConfig } from "../config";
import type { Objective, RouterMode, RouterModel, TaskState } from "../contract";
import { looksOperational } from "../intent-core";
import { ROUTER_SYSTEM, isOpsObjective, readRouterOut, routeModel, routeRules, routerPrompt, type ChatContext, type RoutePlan, type RulesInput } from "./router-core";

/**
 * R1595: the structured intent router. The rules answer what they read without doubt (controls, a lone account or
 * platform, answers to an open question, a request they parse); the model is asked about the rest and names an
 * objective; deterministic services do the work. The model never sees ids or captions, only the message, the task
 * in progress and the connected account names.
 */

const PROD_MODEL: RouterModel = {
  complete: ({ ownerId, system, prompt }) =>
    agentModel<unknown>(ownerId, system, prompt, { temperature: 0, timeoutMs: 6_000, maxTokens: 500 }).catch((e) => {
      // The plan's AI allowance is off or used up: the rules' answer stands.
      if (e instanceof HttpError) return null;
      throw e;
    }),
};
let model: RouterModel = PROD_MODEL;

/** Tests install a deterministic fake; null puts the production model back. */
export function setRouterModel(m: RouterModel | null): void {
  model = m ?? PROD_MODEL;
}

/** DECISIONS 6: read in this one place. */
export async function routerMode(): Promise<RouterMode> {
  return (await agentConfig().catch(() => null))?.router ?? "v2";
}

/**
 * `modelObjective`: what the model named, also when no plan could be built from it. `unread`: the rules couldn't
 * read a message worth asking about, and the model gave nothing usable (off, used up, no answer, or a bad shape).
 */
export type Routed = { plan: RoutePlan | null; aiCalls: number; askedModel: boolean; modelObjective: Objective | null; unread: boolean };

const worthAsking = (text: string, state: TaskState | null, i: RulesInput) =>
  looksOperational(text) || isOpsObjective(state?.objective) || !!i.ctx.open || /\b(?:captions?|hashtags?|cta|scheduled?|calendar|accounts?|reels?|posts?)\b/i.test(text);

const chatOf = (i: RulesInput): ChatContext => ({
  open: i.ctx.open ? { action: i.ctx.open.entities.action, status: i.ctx.open.status } : null,
  last: i.ctx.lastOp ? { action: i.ctx.lastOp.entities.action, status: i.ctx.lastOp.status } : null,
  fail: i.state?.lastFail?.text ?? null,
  recent: i.recent,
});

export async function routeTurn(i: RulesInput & { ownerId: string; mayUseModel: () => Promise<boolean> }): Promise<Routed> {
  const rules = routeRules(i);
  if (rules.plan && !rules.askModel) return { plan: rules.plan, aiCalls: 0, askedModel: false, modelObjective: null, unread: false };
  if (!rules.askModel || !worthAsking(i.text, i.state, i)) return { plan: rules.plan, aiCalls: 0, askedModel: false, modelObjective: null, unread: false };
  if (!(await i.mayUseModel())) return { plan: rules.plan, aiCalls: 0, askedModel: false, modelObjective: null, unread: !rules.plan };
  const handles = i.rows.flatMap((a) => (a.username ? [a.username] : []));
  const raw = await model.complete({ ownerId: i.ownerId, system: ROUTER_SYSTEM, prompt: routerPrompt(i.text, i.state, handles, chatOf(i)), message: i.text });
  const parsed = readRouterOut(raw);
  if (!parsed) return { plan: rules.plan, aiCalls: 1, askedModel: true, modelObjective: null, unread: !rules.plan };
  const plan = routeModel(i, parsed);
  return { plan: plan ?? rules.plan, aiCalls: 1, askedModel: true, modelObjective: parsed.objective ?? null, unread: false };
}
