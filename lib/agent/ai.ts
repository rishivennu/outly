import "server-only";
import { chargeAi, refundAi } from "../ai-quota";
import { gemini } from "../ai/creative";
import { db } from "../db";

/**
 * R1410 Outlly Agent: the one way agent code calls a model. Charges the owner's AI allowance FIRST (throws the
 * usual HttpError 402/429 when the plan's AI switch is off or the allowance is used up), meters cost under feature
 * "agent", refunds when the model gave nothing usable, and counts the call on the run. Returns null on any model
 * failure, so every caller needs a non-model fallback or an honest "failed".
 */
export type AgentAiOpts = {
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  images?: { mime: string; data: string }[];
  runId?: string | null;
  cacheKey?: string;
  maxTokens?: number;
  /**
   * R1440: told what this call counted against the plan's AI allowance, only when the model answered (a call that
   * gave nothing is refunded here). `used` is 0 on an uncapped plan or grant; pass it to refundAi with the same `at`.
   */
  onCharged?: (c: { used: number; at: Date }) => void;
};

export async function agentModel<T>(ownerId: string, system: string, prompt: string, opts: AgentAiOpts = {}): Promise<T | null> {
  const now = new Date();
  const charged = await chargeAi(ownerId, "ai", now, undefined, "agent");
  const out = await gemini<T>(system, prompt, {
    temperature: opts.temperature ?? 0.4,
    timeoutMs: opts.timeoutMs ?? 15_000,
    signal: opts.signal,
    images: opts.images,
    cacheKey: opts.cacheKey,
    maxTokens: opts.maxTokens,
    meter: { feature: "agent", userId: ownerId },
  }).catch(() => null);
  if (out === null) await refundAi(ownerId, charged, "ai", now);
  else opts.onCharged?.({ used: charged.used, at: now });
  if (opts.runId) await db.agentRun.updateMany({ where: { id: opts.runId, ownerId }, data: { aiCalls: { increment: 1 } } }).catch(() => {});
  return out;
}
