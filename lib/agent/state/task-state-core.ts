/**
 * R1595: the chat's structured task state (pure). One TaskState per conversation, persisted as JSON text on
 * AgentConversation.taskState. A completed task stays the chat's objective until a message brings a new one, so
 * "Give me the scheduled posts" -> "On Instagram" -> "On mytestchannel" is one retrieval, narrowed twice.
 */
import { emptyTaskState, parseTaskState, statePatchSchema, taskStateSchema, type Objective, type OutcomeSummary, type Resolution, type StatePatch, type TaskState } from "../contract";
import type { Entities } from "../intent-core";

export { parseTaskState };

/** A field set to null clears it; absent keeps it. Unknown keys are dropped (statePatchSchema is strict on shape). */
export function applyPatch(s: TaskState, patch: StatePatch): TaskState {
  const p = statePatchSchema.parse(patch);
  const out: TaskState = { ...s };
  const set = <K extends keyof StatePatch>(k: K) => {
    if (p[k] === undefined) return;
    if (p[k] === null) delete (out as Record<string, unknown>)[k];
    else (out as Record<string, unknown>)[k] = p[k];
  };
  if (p.objective !== undefined) out.objective = p.objective;
  for (const k of ["contentType", "platforms", "accountRefs", "statuses", "operation"] as const) set(k);
  if (p.range !== undefined) out.range = p.range;
  return out;
}

/**
 * The state after a routed turn. `exec` holds the entities the deterministic tools run; a new objective drops the
 * last retrieval's ids and result, a refinement keeps the objective and replaces the scope it names.
 */
export function nextState(prev: TaskState | null, r: { objective: Objective | null; patch: StatePatch; kind: string }, exec: Entities | null, now: Date, correlationId?: string): TaskState {
  const base = prev ?? emptyTaskState(now);
  const fresh = r.kind === "new" && r.objective !== base.objective;
  // R1628: a list in between never forgets what was wanted of the captions, nor why the last ask failed.
  let s: TaskState = fresh ? { ...emptyTaskState(now), turn: base.turn, ...(base.wish ? { wish: base.wish } : {}), ...(base.lastFail ? { lastFail: base.lastFail } : {}) } : { ...base };
  if (fresh) s = { ...s, objective: r.objective };
  else if (r.objective) s.objective = r.objective;
  s = applyPatch(s, { ...r.patch, objective: undefined });
  if (exec) {
    s.exec = exec as unknown as Record<string, unknown>;
    if (exec.action === "rewrite_captions" || exec.action === "generate_captions") s.wish = s.exec;
    // The scope is read back from what will run, so the state never disagrees with the tools.
    s.platforms = exec.platforms?.length ? exec.platforms : undefined;
    s.accountRefs = exec.accountNames?.length ? exec.accountNames.map((t) => ({ kind: "handle" as const, text: t })) : undefined;
  }
  if (r.kind === "new" || r.kind === "refine") {
    delete s.resolved;
    delete s.postIds;
    delete s.targetIds;
  }
  s.turn = base.turn + 1;
  s.updatedAt = now.toISOString();
  if (correlationId) s.correlationId = correlationId;
  return clean(s);
}

export const withResolution = (s: TaskState, resolved: Resolution): TaskState => ({ ...s, resolved });

export const withResult = (s: TaskState, lastResult: OutcomeSummary, ids?: { postIds?: string[]; targetIds?: string[]; pendingApprovalOpId?: string | null }): TaskState =>
  clean({ ...s, lastResult, ...(ids?.postIds ? { postIds: ids.postIds.slice(0, 2000) } : {}), ...(ids?.targetIds ? { targetIds: ids.targetIds.slice(0, 2000) } : {}), ...(ids?.pendingApprovalOpId !== undefined ? { pendingApprovalOpId: ids.pendingApprovalOpId } : {}) });

/** R1628: what stopped the last request, or nothing once one went through. */
export function withFail(s: TaskState, text: string | null, now: Date): TaskState {
  const { lastFail: _was, ...rest } = s;
  return clean(text ? { ...rest, lastFail: { text: text.slice(0, 1200), at: now.toISOString() } } : rest);
}

/** Drops undefined keys and anything the schema would refuse, so what is stored always parses back. */
function clean(s: TaskState): TaskState {
  const v = JSON.parse(JSON.stringify(s)) as unknown;
  const r = taskStateSchema.safeParse(v);
  return r.success ? r.data : { ...emptyTaskState(new Date(s.updatedAt)), objective: s.objective, turn: s.turn };
}

export const serializeState = (s: TaskState): string => JSON.stringify(clean(s));
