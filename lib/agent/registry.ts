import "server-only";
import { z } from "zod";
import type { AgentTool, AgentToolName } from "./types";
import { contentTools } from "./tools/content";
import { publishingTools } from "./tools/publishing";
import { analyticsTools } from "./tools/analytics";
import { communityTools } from "./tools/community";

/** R1410: every tool the agent has, by name. The planner only ever sees plannerTools(); the engine runs any of them. */

/**
 * R1451: tools that work on ONE comment or message need an inbox id that only exists once the comments were read, so
 * no plan can name one (a model that tried made the id up). The planner is not offered them: reply_to_comments does
 * the whole job in one step. The engine still runs them (the inbox, approvals, runs planned before this).
 */
const ITEM_TOOLS = new Set<AgentToolName>(["classify_message", "retrieve_conversation_context", "generate_reply", "validate_reply", "send_approved_reply", "mark_conversation_status", "escalate_conversation"]);

let cache: Map<AgentToolName, AgentTool<any, any>> | null = null;

function all(): Map<AgentToolName, AgentTool<any, any>> {
  if (cache) return cache;
  const m = new Map<AgentToolName, AgentTool<any, any>>();
  for (const t of [...contentTools, ...publishingTools, ...communityTools, ...analyticsTools]) if (!m.has(t.name)) m.set(t.name, t);
  return (cache = m);
}

export function getTool(name: AgentToolName | string): AgentTool | null {
  return (all().get(name as AgentToolName) as AgentTool | undefined) ?? null;
}

export const listTools = (): AgentTool[] => [...all().values()] as AgentTool[];

export const plannerTools = (): AgentTool[] => listTools().filter((t) => t.category !== "workflow" && !ITEM_TOOLS.has(t.name));

/** A one-line shape of a zod input for the prompt: { mediaId: string, platforms?: enum[] }. */
export function inputShape(schema: z.ZodType): string {
  try {
    const js = z.toJSONSchema(schema, { unrepresentable: "any" }) as { properties?: Record<string, { type?: string; enum?: unknown[]; items?: { enum?: unknown[]; type?: string } }>; required?: string[] };
    const props = js.properties ?? {};
    const req = new Set(js.required ?? []);
    const parts = Object.entries(props).map(([k, v]) => {
      const t = v.enum ? v.enum.join("|") : v.type === "array" ? `${v.items?.enum ? v.items.enum.join("|") : (v.items?.type ?? "any")}[]` : (v.type ?? "any");
      return `${k}${req.has(k) ? "" : "?"}: ${t}`;
    });
    return `{ ${parts.join(", ")} }`;
  } catch {
    return "{}";
  }
}

export function toolsDoc(tools: AgentTool[]): string {
  return tools.map((t) => `- ${t.name} ${inputShape(t.input as z.ZodType)}${t.approval === "always" ? " [asks the creator to approve first]" : ""}: ${t.description}`).join("\n");
}
