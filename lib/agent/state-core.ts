/**
 * R1410 Outlly Agent: run and step state machine. Pure, so the rules are unit-tested and readable in one place.
 * The engine stores every move with a conditional update (id + expected status), so these functions only decide
 * WHAT the next state is; they never claim anything.
 */
import type { Outcome, RunStatus, StepStatus } from "./types";

export const LEASE_MS = 90_000;
/** Retry delays after attempt 1, 2, 3+. A platform's Retry-After wins when it is longer. */
export const BACKOFF_MS = [30_000, 120_000, 600_000] as const;
export const MAX_BACKOFF_MS = 60 * 60_000;

export const STEP_FINAL: readonly StepStatus[] = ["done", "failed", "skipped", "cancelled", "blocked"];
export const RUN_FINAL: readonly RunStatus[] = ["completed", "failed", "cancelled", "partial"];
/** Runs the open tab keeps nudging (and polls) while visible. */
export const RUN_ACTIVE: readonly RunStatus[] = ["planning", "queued", "running"];

export const isStepFinal = (s: StepStatus) => STEP_FINAL.includes(s);
export const isRunFinal = (s: RunStatus) => RUN_FINAL.includes(s);
export const isRunActive = (s: RunStatus) => RUN_ACTIVE.includes(s);

const STEP_MOVES: Record<StepStatus, readonly StepStatus[]> = {
  pending: ["ready", "skipped", "cancelled", "blocked"],
  ready: ["running", "skipped", "cancelled", "blocked"],
  running: ["done", "failed", "waiting", "waiting_approval", "blocked", "ready", "cancelled"],
  waiting: ["ready", "running", "done", "failed", "cancelled", "blocked"],
  waiting_approval: ["ready", "running", "skipped", "cancelled", "failed"],
  // retry-step puts a failed or blocked step back to ready once the cause is fixed (reconnect, credits).
  failed: ["ready"],
  blocked: ["ready"],
  done: [],
  skipped: [],
  cancelled: [],
};

const RUN_MOVES: Record<RunStatus, readonly RunStatus[]> = {
  draft: ["planning", "cancelled"],
  planning: ["awaiting_info", "awaiting_approval", "queued", "running", "failed", "cancelled", "paused"],
  awaiting_info: ["planning", "cancelled", "paused"],
  awaiting_approval: ["running", "queued", "partial", "completed", "failed", "cancelled", "paused"],
  queued: ["running", "awaiting_approval", "cancelled", "paused", "completed", "partial", "failed"],
  running: ["awaiting_approval", "awaiting_info", "queued", "paused", "partial", "completed", "failed", "cancelled"],
  paused: ["queued", "running", "cancelled"],
  // A partial run can be picked up again by retrying one of its failed steps.
  partial: ["queued", "running"],
  completed: [],
  failed: ["queued", "running"],
  cancelled: [],
};

export const canStepMove = (from: StepStatus, to: StepStatus) => STEP_MOVES[from]?.includes(to) ?? false;
export const canRunMove = (from: RunStatus, to: RunStatus) => from === to || (RUN_MOVES[from]?.includes(to) ?? false);

export type StepLite = { key: string; status: StepStatus; outcome?: Outcome | string | null; dependsOn: string[] };

/**
 * Which pending steps can start, and which can never start because something they depend on did not finish.
 * Only a done dependency is satisfied. Every skip in this engine means the step did NOT happen (the creator
 * turned it down, its approval ran out, or something it needed did not finish), so what builds on a skipped
 * step is skipped too; it never runs on missing input.
 */
export function dependencyMoves(steps: StepLite[]): { ready: string[]; skip: { key: string; because: string }[] } {
  const byKey = new Map(steps.map((s) => [s.key, s]));
  const ready: string[] = [];
  const skip: { key: string; because: string }[] = [];
  for (const s of steps) {
    if (s.status !== "pending") continue;
    const deps = s.dependsOn.map((k) => byKey.get(k));
    const i = deps.findIndex((d) => !d || ["failed", "blocked", "cancelled", "skipped"].includes(d.status));
    if (i >= 0) {
      skip.push({ key: s.key, because: deps[i]?.key ?? "missing" });
      continue;
    }
    if (deps.every((d) => d && d.status === "done")) ready.push(s.key);
  }
  return { ready, skip };
}

/**
 * The run's status follows from its steps. paused and cancelled are explicit creator choices and stay put.
 * A run with steps still pending behind a skip chain is resolved by dependencyMoves first, so a pending step
 * here always has a live dependency.
 * Only a done step counts as done. A skipped step did not happen, so a run with one is never "completed":
 * it is "partial" when something else was done, "failed" when nothing was done and a step failed or was
 * blocked, and "cancelled" when nothing was done only because the creator turned it down or let it run out.
 */
export function deriveRunStatus(steps: StepLite[], current: RunStatus): RunStatus {
  if (current === "paused" || current === "cancelled") return current;
  if (steps.length === 0) return current;
  const has = (st: StepStatus) => steps.some((s) => s.status === st);
  if (has("running") || has("ready")) return "running";
  const needsInfo = steps.some((s) => s.status === "waiting" && s.outcome === "needs_info");
  if (needsInfo) return "awaiting_info";
  if (has("waiting_approval")) return "awaiting_approval";
  // Waiting on the outside world (publishing, a scheduled time, a monitoring window, the open tab).
  if (has("waiting") || has("pending")) return "running";
  const done = steps.filter((s) => s.status === "done").length;
  const cancelled = steps.filter((s) => s.status === "cancelled").length;
  if (cancelled === steps.length) return "cancelled";
  if (done === steps.length) return "completed";
  if (done === 0) return has("failed") || has("blocked") ? "failed" : "cancelled";
  return "partial";
}

/** Outcomes worth trying again on their own after a pause. */
export const RETRYABLE: readonly Outcome[] = ["rate_limited", "unknown"];

export function backoffMs(attempt: number, retryAfterMs?: number | null): number {
  const base = BACKOFF_MS[Math.min(Math.max(attempt, 1), BACKOFF_MS.length) - 1];
  const wanted = retryAfterMs && retryAfterMs > 0 ? Math.max(base, retryAfterMs) : base;
  return Math.min(wanted, MAX_BACKOFF_MS);
}

export type StepVerdict = {
  status: StepStatus;
  /** When the engine should look at the step again (retries, waits). */
  nextAt: Date | null;
  /** An external side effect may or may not have happened: look it up before trying again. */
  reconcile: boolean;
};

/**
 * Where a step goes after its tool answered. attempts = attempts INCLUDING the one that just ran.
 * External side-effect steps that end "unknown" never retry blind: they reconcile first.
 */
export function stepAfter(input: {
  outcome: Outcome;
  attempts: number;
  maxAttempts: number;
  sideEffect: "none" | "internal" | "external";
  retryAfterMs?: number | null;
  /** For waiting outcomes: when to look again (scheduled time, monitoring tick). */
  waitMs?: number | null;
  now: Date;
}): StepVerdict {
  const { outcome, attempts, maxAttempts, sideEffect, now } = input;
  const at = (ms: number) => new Date(now.getTime() + ms);
  switch (outcome) {
    case "ok":
      return { status: "done", nextAt: null, reconcile: false };
    case "needs_approval":
      return { status: "waiting_approval", nextAt: null, reconcile: false };
    case "needs_info":
    case "needs_client":
      return { status: "waiting", nextAt: null, reconcile: false };
    case "waiting":
      return { status: "waiting", nextAt: at(Math.max(input.waitMs ?? 60_000, 5_000)), reconcile: false };
    case "not_supported":
    case "permission_required":
    case "out_of_credits":
      return { status: "blocked", nextAt: null, reconcile: false };
    case "rate_limited":
    case "unknown": {
      if (attempts >= maxAttempts) return { status: "failed", nextAt: null, reconcile: false };
      const reconcile = outcome === "unknown" && sideEffect === "external";
      return { status: reconcile ? "waiting" : "ready", nextAt: at(backoffMs(attempts, input.retryAfterMs)), reconcile };
    }
    case "failed":
    default:
      return { status: "failed", nextAt: null, reconcile: false };
  }
}

/** A lease is free when nobody holds it or it ran out (a runner died mid-step). */
export const leaseFree = (leaseUntil: Date | null | undefined, now: Date) => !leaseUntil || leaseUntil.getTime() <= now.getTime();
export const leaseFrom = (now: Date) => new Date(now.getTime() + LEASE_MS);

/** Plain words for the UI. No step is ever labelled done unless it is. */
export const RUN_LABEL: Record<RunStatus, string> = {
  draft: "Draft",
  planning: "Planning",
  awaiting_info: "Needs your answer",
  awaiting_approval: "Waiting for your approval",
  queued: "Queued",
  running: "Working",
  paused: "Paused",
  partial: "Partly done",
  completed: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const STEP_LABEL: Record<StepStatus, string> = {
  pending: "Up next",
  ready: "Up next",
  running: "Working",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
  cancelled: "Cancelled",
  waiting: "Waiting",
  waiting_approval: "Needs approval",
  blocked: "Can't do this",
};

export const OUTCOME_LABEL: Record<Outcome, string> = {
  ok: "Done",
  waiting: "Waiting",
  needs_approval: "Needs your approval",
  needs_info: "Needs your answer",
  needs_client: "Needs this tab open",
  not_supported: "Not supported",
  permission_required: "Permission needed",
  rate_limited: "Rate limited, will retry",
  out_of_credits: "Out of credits",
  failed: "Failed",
  unknown: "Checking what happened",
};
