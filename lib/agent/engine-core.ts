/**
 * R1410 Outlly Agent engine rules that need no database: turning a plan into step rows, picking the next step,
 * when a step must wait for an approval, and the plain-words reply the agent writes in the chat. The engine
 * (engine.ts) stores every move with conditional updates; this file only decides.
 */
import { resolvedAccountSchema } from "./contract";
import { isStepFinal } from "./state-core";
import type { AgentPlan, AgentSettingsView, AgentTool, AgentToolName, Outcome, RunStatus, StepStatus } from "./types";
import type { MessageData } from "./views";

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
/** A step message that says only that it finished adds nothing to its title. */
const EMPTY_MESSAGE = /^(?:done|ok|okay|finished|completed|success)\.?$/i;
const SAID_MAX = 600;
const said = (m: string) => {
  const t = m.trim().replace(/\s+$/, "");
  const c = t.length > SAID_MAX ? `${t.slice(0, SAID_MAX - 3).trimEnd()}...` : t;
  return /[.!?:]$/.test(c) ? c : `${c}.`;
};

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
  // R1574: what the steps found leads, in their own words; the step list itself stays on the card under Details.
  const found = done.filter((s) => s.message?.trim() && !EMPTY_MESSAGE.test(s.message.trim()));
  for (const s of found) lines.push(`${s.title}: ${said(s.message!)}`);
  const quiet = done.filter((s) => !found.includes(s));
  if (quiet.length) lines.push(`${found.length ? "Also done" : "Done"}: ${list(quiet.map((s) => s.title))}.`);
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

/* ------------------------------------------------------------------ R1574: repeats and follow-ups */

export const REPEAT_WINDOW_MS = 10 * 60_000;
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The same request failed in this chat minutes ago: what failed is said again, and nothing is run, so a loop of
 * identical failures never starts. Null when this is a different request, too long ago, or the last task didn't fail.
 */
export function repeatedFailure(text: string, last: { instruction: string; status: string; error: string | null; failedStep: { title: string; message: string | null } | null; at: Date } | null, now: Date): string | null {
  if (!last || last.status !== "failed" || !words(text) || words(text) !== words(last.instruction)) return null;
  if (now.getTime() - last.at.getTime() > REPEAT_WINDOW_MS) return null;
  const why = (last.failedStep ? `"${last.failedStep.title}" failed: ${last.failedStep.message ?? "no details"}` : (last.error ?? "it didn't finish")).trim().replace(/[.\s]+$/, "");
  return `This is the same request that failed here a few minutes ago (${why}). Running it again unchanged would most likely fail the same way, so I haven't started it. Fix what that says, or tell me what to change, for example the account, the date or the wording. To try it exactly as it is anyway, send it once more.`;
}

const MAX_SUGGESTIONS = 4;
const SUGGESTION_MAX = 200;

/** AgentMessage.data, read defensively: anything unreadable is no data. */
export function readMessageData(raw: string | null | undefined): MessageData | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { suggestions?: unknown; accounts?: unknown };
    const list = Array.isArray(v?.suggestions) ? v.suggestions : [];
    // R1595: account chips are ids, handles and states only, re-validated on every read.
    const accounts = (Array.isArray(v?.accounts) ? v.accounts : []).flatMap((a) => {
      const r = resolvedAccountSchema.safeParse(a);
      return r.success ? [r.data] : [];
    }).slice(0, 10);
    const suggestions = list
      .filter((s): s is { label: string; prompt: string } => !!s && typeof s === "object" && typeof (s as { label?: unknown }).label === "string" && typeof (s as { prompt?: unknown }).prompt === "string")
      .map((s) => ({ label: s.label.slice(0, SUGGESTION_MAX), prompt: s.prompt.slice(0, SUGGESTION_MAX) }))
      .filter((s) => s.label.trim() && s.prompt.trim())
      .slice(0, MAX_SUGGESTIONS);
    if (!suggestions.length && !accounts.length) return null;
    return { ...(suggestions.length ? { suggestions } : {}), ...(accounts.length ? { accounts } : {}) };
  } catch {
    return null;
  }
}

/** What is stored in AgentMessage.data: null when there is nothing to keep. */
export function storeMessageData(d: MessageData | null | undefined): string | null {
  const v = readMessageData(d ? JSON.stringify(d) : null);
  return v ? JSON.stringify(v) : null;
}
