import "server-only";
import { recordEvent } from "../notify-engine";

export type AgentNoticeKind = "agent_approval" | "agent_done" | "agent_failed" | "agent_escalation" | "agent_stopped" | "agent_needs_info";

const TONE: Record<AgentNoticeKind, "danger" | "warn" | "info"> = {
  agent_approval: "info",
  agent_done: "info",
  agent_failed: "danger",
  agent_escalation: "warn",
  agent_stopped: "warn",
  agent_needs_info: "info",
};

const ACTION: Record<AgentNoticeKind, string> = {
  agent_approval: "Review",
  agent_done: "See what happened",
  agent_failed: "See what happened",
  agent_escalation: "Open",
  agent_stopped: "Open Agent",
  agent_needs_info: "Answer",
};

export const agentNoticeKey = (kind: AgentNoticeKind, o: { runId?: string | null; stepId?: string | null; ref?: string | null }) =>
  `agent:${o.runId ?? "-"}:${o.stepId ?? o.ref ?? "-"}:${kind}`;

/**
 * Queues one notification through the event pipeline (lib/notify-engine.ts): the creator's switches, quiet hours and
 * the agent category's 10-minute cooldown apply. The key describes the thing (run + step + kind), so a retry or a
 * second runner never notifies twice. `ref` tells apart notices with no step (an emergency stop at a given time).
 * Never throws. Title and body are plain words written by the caller; never message text of other people.
 */
export async function notifyAgent(
  ownerId: string,
  kind: AgentNoticeKind,
  o: { runId?: string | null; stepId?: string | null; ref?: string | null; title: string; body: string; href: string },
): Promise<void> {
  try {
    const key = agentNoticeKey(kind, o);
    await recordEvent({
      userId: ownerId,
      kind,
      source: "agent",
      idemKey: key,
      payload: { title: o.title.slice(0, 120), body: o.body.slice(0, 300), key, tone: TONE[kind], href: o.href, action: ACTION[kind] },
    });
  } catch (err) {
    console.error("[agent] notification not queued", (err as Error).message);
  }
}
