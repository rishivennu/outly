/**
 * R1595: the self-correction evaluator (pure). After a turn's service call it says whether the answer stands, and
 * when it doesn't, the one bounded thing to try: a read again, or generation again. A mutation is never retried here:
 * an applied change is verified and reported (partial, blocked), and running it twice is the creator's call.
 */
import { MAX_RETRIES, type Evaluation, type Evaluator, type OutcomeSummary, type TaskState } from "../contract";

const READS = new Set(["retrieve_scheduled", "retrieve_published", "retrieve_posts", "check_conflicts", "analytics"]);

export function evaluate(state: TaskState, outcome: OutcomeSummary, attempt: number): Evaluation {
  if (outcome.status !== "failed" && outcome.empty !== "query_failed" && outcome.empty !== "generation_failed") return { ok: true };
  if (attempt >= MAX_RETRIES) return { ok: false, reason: "retries_exhausted", fix: null, retry: "none" };
  // Something was written: what ran is verified and said as it is, never run again on its own.
  if (outcome.changed > 0 || (outcome.operationId && !READS.has(outcome.objective))) return { ok: false, reason: "mutation_not_retried", fix: null, retry: "none" };
  if (outcome.empty === "generation_failed") return { ok: false, reason: "generation_failed", fix: null, retry: "generate" };
  if (READS.has(outcome.objective) || outcome.empty === "query_failed") return { ok: false, reason: "read_failed", fix: null, retry: "read" };
  void state;
  return { ok: false, reason: "failed", fix: null, retry: "none" };
}

export const evaluator: Evaluator = { evaluate };

/** Runs a read with the evaluator's bounded retries. The last error is rethrown when every try failed. */
export async function withReadRetry<T>(objective: OutcomeSummary["objective"], state: TaskState, run: () => Promise<T>, now = () => new Date()): Promise<{ value: T; attempts: number }> {
  let attempt = 0;
  for (;;) {
    try {
      return { value: await run(), attempts: attempt + 1 };
    } catch (e) {
      const verdict = evaluate(state, { objective, status: "failed", empty: "query_failed", inspected: 0, changed: 0, preserved: 0, blocked: 0, failed: 1, operationId: null, at: now().toISOString() }, attempt);
      if (verdict.ok || verdict.retry !== "read") throw e;
      attempt++;
    }
  }
}
