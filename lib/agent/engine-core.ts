/**
 * R1410 Outlly Agent engine rules that need no database: turning a plan into step rows, picking the next step,
 * when a step must wait for an approval, and the plain-words reply the agent writes in the chat. The engine
 * (engine.ts) stores every move with conditional updates; this file only decides.
 */
import { isStepFinal } from "./state-core";
import type { AgentPlan, AgentSettingsView, AgentTool, AgentToolName, Outcome, RunStatus, StepStatus } from "./types";

export const stepIdemKey = (runId: string, key: string) => `${runId}:${key}`;

export type StepRow = {
  idx: number;
  key: string;
  tool: AgentToolName;
  title: string;
  input: string;
  dependsOn: string;
  status: StepStatus;
  idemKey: string;
  maxAttempts: number;
};

/** Steps without dependencies start ready; the rest wait for theirs. maxAttempts comes from the tool. */
export function buildStepRows(runId: string, plan: AgentPlan, maxAttemptsOf: (tool: AgentToolName) => number): StepRow[] {
  return plan.steps.map((s, idx) => ({
    idx,
    key: s.key,
    tool: s.tool,
    title: s.title.slice(0, 160),
    input: JSON.stringify(s.input ?? {}),
    dependsOn: JSON.stringify(s.dependsOn ?? []),
    status: s.dependsOn?.length ? "pending" : "ready",
    idemKey: stepIdemKey(runId, s.key),
    maxAttempts: Math.min(Math.max(maxAttemptsOf(s.tool) || 1, 1), 5),
  }));
}

export type RunType = "publish" | "content" | "community" | "growth" | "custom";

const PUBLISH: AgentToolName[] = ["create_post_draft", "schedule_post", "publish_approved_post"];
const COMMUNITY: AgentToolName[] = ["retrieve_comments", "retrieve_inbox_messages", "generate_reply", "send_approved_reply", "monitor_comments", "reply_to_comments"];
const GROWTH: AgentToolName[] = ["retrieve_post_analytics", "compare_content_performance", "retrieve_creator_insights", "generate_growth_recommendation"];
const CONTENT: AgentToolName[] = ["generate_caption", "generate_hook", "adapt_caption_for_platform", "analyze_uploaded_video", "analyze_uploaded_image", "generate_short_clips"];

export function runTypeOf(plan: AgentPlan): RunType {
  const tools = plan.steps.map((s) => s.tool);
  if (tools.some((t) => PUBLISH.includes(t))) return "publish";
  if (tools.some((t) => COMMUNITY.includes(t))) return "community";
  if (tools.some((t) => GROWTH.includes(t))) return "growth";
  if (tools.some((t) => CONTENT.includes(t))) return "content";
  return "custom";
}

export type PickStep = { id: string; idx: number; status: StepStatus; outcome: string | null; nextAt: Date | null; leaseUntil: Date | null };

/**
 * The one step to run next, in plan order: a ready step whose retry time has come, or a waiting step the outside
 * world was being watched for (publishing, a monitoring tick, a reconcile) whose look-again time has come.
 * Waiting for the creator (needs_info) or for the open tab (needs_client) is never picked here.
 */
export function pickStep<T extends PickStep>(steps: T[], now: Date): T | null {
  const due = (d: Date | null) => !d || d.getTime() <= now.getTime();
  const free = (d: Date | null) => !d || d.getTime() <= now.getTime();
  const sorted = [...steps].sort((a, b) => a.idx - b.idx);
  for (const s of sorted) {
    if (!free(s.leaseUntil)) continue;
    if (s.status === "ready" && due(s.nextAt)) return s;
    if (s.status === "waiting" && s.nextAt && due(s.nextAt) && (s.outcome === "waiting" || s.outcome === "unknown" || s.outcome === "rate_limited")) return s;
  }
  return null;
}

/** When the run should be looked at again: now if anything is ready, else the earliest timed wait, else never. */
export function runNextAt(steps: PickStep[], now: Date): Date | null {
  let next: number | null = null;
  for (const s of steps) {
    if (s.status === "ready") {
      const t = s.nextAt ? Math.max(s.nextAt.getTime(), now.getTime()) : now.getTime();
      next = next === null ? t : Math.min(next, t);
    } else if (s.status === "waiting" && s.nextAt && s.outcome !== "needs_info" && s.outcome !== "needs_client") {
      next = next === null ? s.nextAt.getTime() : Math.min(next, s.nextAt.getTime());
    }
  }
  return next === null ? null : new Date(next);
}

/**
 * Does running this tool need a creator approval first? always = yes; never = no; settings = an internal draft follows
 * permissions.drafts, an external action follows the reply mode (only autopilot may act on its own, and the tool's own
 * checks still decide).
 */
export function approvalNeeded(tool: Pick<AgentTool, "approval" | "sideEffect">, settings: Pick<AgentSettingsView, "permissions" | "replyMode">): boolean {
  if (tool.approval === "always") return true;
  if (tool.approval === "never") return false;
  if (tool.sideEffect === "internal") return !settings.permissions.drafts;
  if (tool.sideEffect === "external") return settings.replyMode !== "autopilot";
  return false;
}

/**
 * A tool that needs an approval said "ok" for an external action without one: the engine does not record that as a
 * success (it should never happen; the tool contract is to return needs_approval).
 */
export function approvalViolation(tool: Pick<AgentTool, "approval" | "sideEffect">, settings: Pick<AgentSettingsView, "permissions" | "replyMode">, outcome: Outcome, approved: boolean): boolean {
  return outcome === "ok" && tool.sideEffect === "external" && !approved && tool.approval === "always" && approvalNeeded(tool, settings);
}

/** The external part of a step is about to happen (so caps and operating hours apply). */
export function actsNow(tool: Pick<AgentTool, "approval" | "sideEffect">, settings: Pick<AgentSettingsView, "permissions" | "replyMode">, approved: boolean): boolean {
  if (tool.sideEffect !== "external") return false;
  return approved || !approvalNeeded(tool, settings);
}

/** Error from a tool -> an honest outcome. HTTP-shaped errors carry the status the existing services threw. */
export function outcomeOfError(err: unknown, sideEffect: AgentTool["sideEffect"], timedOut: boolean): { outcome: Outcome; message: string; retryAfterMs?: number } {
  if (timedOut) return { outcome: sideEffect === "external" ? "unknown" : "failed", message: sideEffect === "external" ? "This took too long to answer. The agent checks what happened before trying again." : "This took too long, so the agent stopped it." };
  const e = err as { status?: number; message?: string; code?: string; extra?: { retryAfter?: number } } | null;
  const status = typeof e?.status === "number" ? e.status : 0;
  const msg = typeof e?.message === "string" && status >= 400 && status < 500 ? e.message.slice(0, 300) : "";
  if (status === 402) return { outcome: "out_of_credits", message: msg || "Your plan's allowance for this is used up." };
  if (status === 429) return { outcome: "rate_limited", message: msg || "Too many requests right now. The agent tries again shortly.", retryAfterMs: 60_000 };
  if (status === 403) return { outcome: "permission_required", message: msg || "This needs a permission the agent doesn't have." };
  if (status >= 400 && status < 500) return { outcome: "failed", message: msg || "This couldn't be done." };
  return sideEffect === "external"
    ? { outcome: "unknown", message: "Something went wrong mid-way. The agent checks what happened before trying again." }
    : { outcome: "failed", message: "Something went wrong, so this step stopped." };
}

/** Pull a "when" out of an approval payload (schedule approvals expire at the time the post was meant to go out). */
export function payloadWhen(payload: unknown): Date | null {
  if (!payload || typeof payload !== "object") return null;
  const v = (payload as Record<string, unknown>).when ?? (payload as Record<string, unknown>).scheduledAt;
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

export function contextWindowEnd(context: unknown): Date | null {
  if (!context || typeof context !== "object") return null;
  const v = (context as Record<string, unknown>).windowEndsAt;
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** JSON for a stored column, refused past `max` characters (a huge tool output is a bug, not something to keep). */
export function boundedJson(v: unknown, max = 20_000): string | null {
  if (v === undefined) return null;
  try {
    const s = JSON.stringify(v);
    return s.length > max ? JSON.stringify({ truncated: true }) : s;
  } catch {
    return null;
  }
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Steps that were skipped only because `key` (directly or further up) did not finish: a retry of `key` reopens them. */
export function dependantsOf(steps: { key: string; dependsOn: string[] }[], key: string): string[] {
  const out = new Set<string>();
  let frontier = [key];
  while (frontier.length) {
    const next: string[] = [];
    for (const s of steps) if (!out.has(s.key) && s.dependsOn.some((d) => frontier.includes(d))) (out.add(s.key), next.push(s.key));
    frontier = next;
  }
  return [...out];
}

export type SummaryStep = { title: string; status: StepStatus; outcome: string | null; message: string | null };

const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * What the agent says in the chat after a turn. It only reports what the steps say: done is done, a request is a
 * request, and nothing that is still waiting is described as finished.
 */
export function runSummary(run: { status: RunStatus; question: string | null; error: string | null; practice: boolean }, steps: SummaryStep[]): string {
  const lines: string[] = [];
  if (run.status === "awaiting_info" && run.question && !steps.length) return run.question;
  if (run.status === "failed" && !steps.length) return run.error ? `I couldn't start this. ${run.error}` : "I couldn't start this.";
  const done = steps.filter((s) => s.status === "done");
  const approvals = steps.filter((s) => s.status === "waiting_approval");
  const blocked = steps.filter((s) => s.status === "blocked");
  const failed = steps.filter((s) => s.status === "failed");
  const waiting = steps.filter((s) => s.status === "waiting");
  const open = steps.filter((s) => !isStepFinal(s.status) && s.status !== "waiting_approval" && s.status !== "waiting");
  lines.push(`Plan: ${steps.length} step${steps.length === 1 ? "" : "s"}.`);
  if (done.length) lines.push(`Done: ${list(done.map((s) => s.title))}.`);
  if (approvals.length) lines.push(`Waiting for your approval: ${list(approvals.map((s) => s.title))}. Nothing goes out until you approve it.`);
  const question = steps.find((s) => s.status === "waiting" && s.outcome === "needs_info");
  if (question || run.question) lines.push(`I need an answer: ${run.question ?? question?.message ?? ""}`.trim());
  const tab = waiting.filter((s) => s.outcome === "needs_client");
  if (tab.length) lines.push(`Keep this tab open: ${list(tab.map((s) => s.title))} runs in your browser.`);
  const outside = waiting.filter((s) => s.outcome !== "needs_info" && s.outcome !== "needs_client");
  if (outside.length) lines.push(`In progress: ${list(outside.map((s) => s.title))}.`);
  if (open.length) lines.push(`Up next: ${list(open.map((s) => s.title))}.`);
  for (const s of blocked) lines.push(`Can't do "${s.title}": ${s.message ?? "not supported"}`);
  for (const s of failed) lines.push(`"${s.title}" failed: ${s.message ?? "no details"}`);
  if (run.status === "paused") lines.push("The task is paused.");
  if (run.status === "cancelled") lines.push("The task was cancelled.");
  if (run.practice) lines.push("This uses practice accounts only, so nothing is posted for real.");
  return lines.join("\n");
}
