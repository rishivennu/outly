import "server-only";
import { z } from "zod";
import { db } from "../db";
import { cached, invalidate } from "../cache";

/**
 * R1410 Outlly Agent: the admin's global switch and limits (Setting "agent:config"). enabled:false stops every run
 * and every automatic reply on the next step, for everyone. Plans still decide who has the agent (Plan.agentRuns).
 */
export const AgentConfig = z.object({
  enabled: z.boolean().default(true),
  /** Automatic replies (autopilot) for everyone; off keeps drafting and approvals working. */
  autopilot: z.boolean().default(true),
  /** Runs the cron sweep advances per tick, and its time budget. */
  maxRunsPerTick: z.number().int().min(0).max(10).default(2),
  sweepBudgetMs: z.number().int().min(1000).max(20000).default(6000),
  /** Longest plan the planner may store. */
  maxStepsPerRun: z.number().int().min(1).max(40).default(20),
  note: z.string().max(300).default(""),
  /** R1595 kill switch: "legacy" sends chat turns down the old rules + planner path for one release. */
  router: z.enum(["v2", "legacy"]).default("v2"),
});
export type AgentConfig = z.infer<typeof AgentConfig>;
export const AGENT_CONFIG_KEY = "agent:config";

export const agentConfig = () =>
  cached(AGENT_CONFIG_KEY, 30_000, async (): Promise<AgentConfig> => {
    // R1619: a failed read throws (and is not cached): defaults here would reopen a switched-off agent.
    const row = await db.setting.findUnique({ where: { key: AGENT_CONFIG_KEY } });
    try {
      return AgentConfig.parse(row ? JSON.parse(row.value) : {});
    } catch {
      return AgentConfig.parse({});
    }
  });

export async function saveAgentConfig(input: unknown): Promise<AgentConfig> {
  const cfg = AgentConfig.parse(input);
  const value = JSON.stringify(cfg);
  await db.setting.upsert({ where: { key: AGENT_CONFIG_KEY }, create: { key: AGENT_CONFIG_KEY, value }, update: { value } });
  invalidate(AGENT_CONFIG_KEY);
  return cfg;
}
