import "server-only";
import { createHash } from "node:crypto";
import type { AgentOperationChange } from "@prisma/client";
import { db } from "../../db";
import { ACTIVE_WHERE } from "../../posts/library";
import { approveOperation, buildPreview, runOperation, undoOperation, type PreviewResult } from "../bulk";
import type { AccountAction, BulkPreview, BulkRequest, PlannedChange, ResolveContext, RowOutcome, RowResult, TaskState, VerifyResult } from "../contract";
import type { Action, Entities } from "../intent-core";
import { isBlocking, isOutcomeCode, type OutcomeCode } from "../outcome-core";
import { emptyOf, type EmptyCounts } from "../outcome/empty-core";
import type { Who } from "../posts";
import { getAgentSettings, ownerTimezone } from "../settings";
import { readEntities } from "../task-core";

/**
 * R1595 (spec 7, 9): the bulk pipeline over the existing bulk service (lib/agent/bulk.ts), so approval, Autopilot,
 * baseRev conflicts, undo and the publish queue stay exactly as they are:
 *   discover + resolve destinations + per-target write check + generate (bounded, 4 at a time) + ONE preview  = buildPreview
 *   approve (or Autopilot: the caller decides, needsApproval says what the rules require)                      = approveOperation
 *   apply per target with its baseRev, a time move re-queues SCHEDULED_POST under the Calendar's job id         = runOperation (moveTo)
 *   verify: re-read every post of the operation and check that nothing outside the change set moved             = verifyOutcome
 * A caption change is checked per destination: a post that also goes to a restricted account is blocked only there.
 */

/* ---------- task state -> the bulk service's entities ---------- */

const hm = (s: string | undefined) => {
  const m = s?.match(/^(\d{2}):(\d{2})$/);
  return m ? { h: Number(m[1]), min: Number(m[2]) } : null;
};

/** The entities bulk.ts reads, from the task state. Null when the state asks for no bulk change. */
export function entitiesOfState(state: TaskState): Entities | null {
  const op = state.operation;
  if (!op) return null;
  const handles = (state.resolved?.accounts ?? []).map((a) => a.handle.replace(/^@/, "")).filter(Boolean);
  const typed = (state.accountRefs ?? []).flatMap((r) => (r.kind === "handle" ? [r.text.replace(/^@/, "")] : []));
  const from = state.range?.from ?? null;
  const to = state.range?.to ?? null;
  const range = from || to ? { from: from ?? new Date().toISOString(), to: to ?? new Date(Date.parse(from!) + 2 * 366 * 86_400_000).toISOString(), label: "the dates you asked for" } : null;
  const statuses = state.statuses?.length ? null : (["scheduled"] as Entities["statuses"]);
  const base: Partial<Entities> = {
    statuses,
    range,
    allDates: !range,
    platforms: state.platforms?.length ? state.platforms : null,
    accountNames: handles.length ? handles : typed.length ? typed : null,
    format: state.contentType && ["reel", "video", "short"].includes(state.contentType) ? "video" : null,
  };
  switch (op.kind) {
    case "generate_captions":
      return readEntities({ ...base, action: "generate_captions", missingCaption: op.onlyMissing, rewrite: !op.onlyMissing });
    case "generate_hashtags":
      return readEntities({ ...base, action: "generate_hashtags" as Action, tags: null });
    case "edit_captions": {
      if (op.text === null) return null; // generated text (a CTA) is written by lane A's writer first
      const action = ({ append: "append_caption", prepend: "prepend_caption", replace: "replace_caption", remove: "remove_caption", set: "set_caption", generate: null } as const)[op.edit];
      return action ? readEntities({ ...base, action, text: op.text, find: op.find ?? null }) : null;
    }
    case "reschedule":
      return readEntities({ ...base, action: "reschedule", toTime: hm(op.time) });
    case "redistribute":
      return readEntities({ ...base, action: "redistribute", toTime: hm(op.time), frequency: { perDay: op.perDay, everyDays: null, perWeek: null, days: null } });
    default:
      return null;
  }
}

/* ---------- who ---------- */

export async function whoOfCtx(ctx: ResolveContext, now = new Date()): Promise<Who> {
  const [settings, tz] = await Promise.all([getAgentSettings(ctx.ownerId), ownerTimezone(ctx.ownerId).catch(() => "")]);
  return { ownerId: ctx.ownerId, actorId: ctx.actorId, scope: ctx.scope, settings, tz: tz || "UTC", now, reachesAll: ctx.actorId === ctx.ownerId && ctx.scope === null, pick: ctx.pick };
}

/* ---------- rows ---------- */

function actionOf(code: string | null): AccountAction | undefined {
  if (code === "blocked_agent_permission") return "grant_access";
  if (code === "blocked_account_auth") return "reconnect";
  return undefined;
}

export function rowResult(r: Pick<AgentOperationChange, "status" | "code">): RowResult {
  if (isBlocking(r.code)) return "blocked";
  switch (r.status) {
    case "pending":
    case "applied":
      return "changed";
    case "already":
    case "undone":
      return "preserved";
    case "conflict":
    case "undo_conflict":
      return "conflict";
    case "failed":
      return "failed";
    default:
      return r.code === "failed" ? "failed" : "skipped";
  }
}

const outcomeOfRow = (r: AgentOperationChange): RowOutcome => ({
  targetId: r.targetId ?? r.postId,
  result: rowResult(r),
  code: isOutcomeCode(r.code) ? (r.code as OutcomeCode) : null,
  ...(actionOf(r.code) ? { action: actionOf(r.code) } : {}),
  ...(r.reason ? { reason: r.reason } : {}),
});

/** Rows of one change, post by post: a post counts once per result, as the preview text counts them. */
export function countsOf(rows: Pick<AgentOperationChange, "postId" | "status" | "code">[]): EmptyCounts & { posts: number } {
  const by = (pred: (r: Pick<AgentOperationChange, "status" | "code">) => boolean) => new Set(rows.filter(pred).map((r) => r.postId)).size;
  const changed = by((r) => r.status === "pending" || r.status === "applied");
  return {
    posts: new Set(rows.map((r) => r.postId)).size,
    changed,
    blocked: by((r) => isBlocking(r.code)),
    failed: by((r) => r.status === "failed" || r.code === "failed"),
    cannot_analyze: by((r) => r.code === "cannot_analyze"),
  };
}

/* ---------- fingerprint: what verify compares ---------- */

const h = (v: unknown) => createHash("sha1").update(JSON.stringify(v ?? null)).digest("hex").slice(0, 12);
type Print = Record<string, { at: string; media: string; cover: string; status: string; t: Record<string, Record<string, string>> }>;
const FIELDS = ["caption", "description", "hashtags", "title", "firstComment", "platformStatus", "socialAccountId"] as const;

async function printOf(ownerId: string, postIds: string[]): Promise<Print> {
  const out: Print = {};
  for (let i = 0; i < postIds.length; i += 200) {
    const posts = await db.post.findMany({
      where: { userId: ownerId, id: { in: postIds.slice(i, i + 200) } },
      select: { id: true, status: true, scheduledAt: true, mediaId: true, coverKey: true, items: { select: { mediaId: true, position: true } }, targets: { select: { id: true, caption: true, description: true, hashtags: true, title: true, firstComment: true, platformStatus: true, socialAccountId: true } } },
    });
    for (const p of posts) {
      const t: Print[string]["t"] = {};
      for (const x of p.targets) t[x.id] = Object.fromEntries(FIELDS.map((f) => [f, h(x[f])]));
      out[p.id] = { at: h(p.scheduledAt?.getTime() ?? null), media: h([p.mediaId, p.items.sort((a, b) => a.position - b.position).map((m) => m.mediaId)]), cover: h(p.coverKey), status: p.status, t };
    }
  }
  return out;
}

const PRINT_KEY = "r1595print";

export async function savePrint(ownerId: string, operationId: string): Promise<void> {
  const op = await db.agentOperation.findFirst({ where: { id: operationId, ownerId }, select: { scope: true } });
  if (!op) return;
  const postIds = (await db.agentOperationChange.findMany({ where: { operationId }, select: { postId: true }, distinct: ["postId"] })).map((r) => r.postId);
  const scope = (() => {
    try {
      return JSON.parse(op.scope || "{}") as Record<string, unknown>;
    } catch {
      return {};
    }
  })();
  if (scope[PRINT_KEY]) return;
  scope[PRINT_KEY] = await printOf(ownerId, postIds);
  await db.agentOperation.updateMany({ where: { id: operationId, ownerId }, data: { scope: JSON.stringify(scope) } });
}

/**
 * R1595 (spec 9): re-reads every post of an operation and compares it with the fingerprint taken at preview time.
 * Allowed to differ: the fields of rows that were applied (or undone). Anything else that moved (a schedule, the
 * media, a cover, another destination's words) is listed in `unintended`. Persisted = applied rows that still hold
 * what was written. Queue sync for moves: moveTo enqueues SCHEDULED_POST right after the write and the row is only
 * "applied" when that succeeded, so every persisted move counts as synced.
 */
export async function verifyOutcome(ownerId: string, operationId: string): Promise<VerifyResult> {
  const op = await db.agentOperation.findFirst({ where: { id: operationId, ownerId } });
  if (!op) return { status: "failed", touched: 0, persisted: 0, queueSynced: false, unintended: ["operation_missing"], rows: [] };
  const rows = await db.agentOperationChange.findMany({ where: { operationId }, orderBy: { idx: "asc" } });
  const before = ((): Print | null => {
    try {
      return (JSON.parse(op.scope || "{}") as Record<string, Print>)[PRINT_KEY] ?? null;
    } catch {
      return null;
    }
  })();
  const postIds = [...new Set(rows.map((r) => r.postId))];
  const now = await printOf(ownerId, postIds);
  const live = await db.post.findMany({ where: { userId: ownerId, id: { in: postIds }, ...ACTIVE_WHERE }, select: { id: true, scheduledAt: true, targets: { select: { id: true, caption: true, description: true, hashtags: true, title: true } } } });
  const byId = new Map(live.map((p) => [p.id, p]));
  const touchedRows = rows.filter((r) => r.status === "applied" || r.status === "undone");
  const allowed = new Set<string>();
  for (const r of touchedRows) allowed.add(r.field === "scheduledAt" || r.field === "status" ? `${r.postId}:${r.field}` : `${r.postId}:${r.targetId}:${r.field}`);
  const unintended: string[] = [];
  if (before) {
    for (const [postId, b] of Object.entries(before)) {
      const a = now[postId];
      if (!a) continue; // deleted meanwhile: the rows say so
      if (a.at !== b.at && !allowed.has(`${postId}:scheduledAt`)) unintended.push(`${postId}:scheduledAt`);
      if (a.media !== b.media) unintended.push(`${postId}:media`);
      if (a.cover !== b.cover) unintended.push(`${postId}:cover`);
      for (const [tid, fields] of Object.entries(b.t)) {
        const af = a.t[tid];
        if (!af) {
          unintended.push(`${postId}:${tid}:removed`);
          continue;
        }
        for (const f of FIELDS) {
          if (f === "platformStatus") continue; // the publisher moves it on its own schedule
          if (af[f] !== fields[f] && !allowed.has(`${postId}:${tid}:${f}`)) unintended.push(`${postId}:${tid}:${f}`);
        }
      }
    }
  }
  let persisted = 0;
  let moves = 0;
  let movesHeld = 0;
  for (const r of rows.filter((x) => x.status === "applied")) {
    const p = byId.get(r.postId);
    if (!p) continue;
    if (r.field === "scheduledAt") {
      moves++;
      if ((p.scheduledAt?.toISOString() ?? null) === r.after) {
        persisted++;
        movesHeld++;
      }
      continue;
    }
    const t = p.targets.find((x) => x.id === r.targetId);
    const f = r.field as "caption" | "description" | "hashtags" | "title";
    if (t && f in t && (t[f] ?? "") === (r.after ?? "")) persisted++;
  }
  const outcomes = rows.map(outcomeOfRow);
  const applied = rows.filter((r) => r.status === "applied").length;
  const blocked = outcomes.some((o) => o.result === "blocked");
  const failed = outcomes.some((o) => o.result === "failed" || o.result === "conflict");
  const status: VerifyResult["status"] = unintended.length || (applied && persisted < applied) ? "failed" : applied ? (blocked || failed ? "partial" : "done") : blocked ? "blocked" : failed ? "failed" : "done";
  return { status, touched: applied, persisted, queueSynced: moves === movesHeld, unintended, rows: outcomes };
}

/* ---------- the pipeline ---------- */

export interface PipelineOptions {
  /** Lane A's own conversion, when it has one; else entitiesOfState. */
  entities?: Entities;
  taskId?: string | null;
  conversationId?: string | null;
  now?: Date;
}

async function previewOf(req: BulkRequest, o: PipelineOptions = {}): Promise<BulkPreview & { result: PreviewResult | null }> {
  const e = o.entities ?? entitiesOfState(req.state);
  if (!e) return { operationId: "", inspected: 0, changes: [], rows: [], empty: "no_posts", needsApproval: false, result: null };
  const who = await whoOfCtx(req.ctx, o.now);
  const result = await buildPreview(who, { taskId: o.taskId ?? null, conversationId: o.conversationId ?? null, entities: e });
  if (!result.operationId) {
    return { operationId: "", inspected: result.posts, changes: [], rows: [], empty: emptyOf({ objective: req.state.objective, inspected: result.posts, resolution: req.state.resolved ?? null }), needsApproval: false, result };
  }
  await savePrint(who.ownerId, result.operationId);
  const rows = await db.agentOperationChange.findMany({ where: { operationId: result.operationId }, orderBy: { idx: "asc" } });
  const changes: PlannedChange[] = rows
    .filter((r) => r.status === "pending" && ["caption", "description", "hashtags", "scheduledAt", "title"].includes(r.field))
    .map((r) => ({ postId: r.postId, targetId: r.targetId ?? r.postId, field: r.field as PlannedChange["field"], before: r.before, after: r.after, baseRev: null }));
  const counts = countsOf(rows);
  const op = await db.agentOperation.findFirst({ where: { id: result.operationId }, select: { risk: true } });
  return {
    operationId: result.operationId,
    inspected: result.posts,
    changes,
    rows: rows.map(outcomeOfRow),
    empty: emptyOf({ objective: req.state.objective, inspected: result.posts, counts, resolution: req.state.resolved ?? null }),
    // Autopilot never skips the yes for a change that can't be undone from here (approveOperation's own rule).
    needsApproval: changes.length > 0 && (!req.autopilot || op?.risk === "high"),
    result,
  };
}

const MISSING: VerifyResult = { status: "failed", touched: 0, persisted: 0, queueSynced: false, unintended: ["operation_missing"], rows: [] };

/**
 * The operation as the CALLER may see it (REVIEW2 S10, task.ts owned()): the caller's workspace only; a member, or
 * someone acting for the owner, only reaches what they started; and an operation with a line or a post on an account
 * outside the member's scope is out of reach. Missing and out of reach look the same.
 */
async function reachable(ctx: ResolveContext, operationId: string): Promise<{ id: string } | null> {
  const all = ctx.scope === null && ctx.actorId === ctx.ownerId;
  const op = await db.agentOperation.findFirst({ where: { id: operationId, ownerId: ctx.ownerId, ...(all ? {} : { actorId: ctx.actorId }) }, select: { id: true } });
  if (!op) return null;
  if (ctx.scope === null) return op;
  const scope = ctx.scope;
  if (await db.agentOperationChange.count({ where: { operationId, ownerId: ctx.ownerId, accountId: { not: null, notIn: scope } } })) return null;
  const posts = (await db.agentOperationChange.groupBy({ by: ["postId"], where: { operationId, ownerId: ctx.ownerId } })).map((g) => g.postId);
  for (let i = 0; i < posts.length; i += 500) {
    if (await db.postTarget.count({ where: { postId: { in: posts.slice(i, i + 500) }, socialAccountId: { notIn: scope } } })) return null;
  }
  return op;
}

async function applyOp(ctx: ResolveContext, operationId: string, _correlationId: string, o: { budgetMs?: number; rounds?: number } = {}): Promise<VerifyResult> {
  if (!(await reachable(ctx, operationId))) return MISSING;
  const who = await whoOfCtx(ctx);
  await approveOperation(who, operationId);
  for (let i = 0; i < (o.rounds ?? 6); i++) {
    const after = await runOperation(ctx.ownerId, operationId, { budgetMs: o.budgetMs ?? 8_000 });
    if (!after || ["completed", "partial", "failed", "cancelled"].includes(after.status)) break;
  }
  return verifyOutcome(ctx.ownerId, operationId);
}

async function undoOp(ctx: ResolveContext, operationId: string, _correlationId: string): Promise<VerifyResult> {
  if (!(await reachable(ctx, operationId))) return MISSING;
  await undoOperation(await whoOfCtx(ctx), operationId);
  return verifyOutcome(ctx.ownerId, operationId);
}

/**
 * contract.ts BulkPipeline, with the caller's ResolveContext first on apply, verify and undo (REVIEW2 S10): an
 * operation id alone never acts. contract.ts (not lane B's) still lists the id-only signatures.
 */
export interface ScopedBulkPipeline {
  preview(req: BulkRequest): Promise<BulkPreview>;
  previewWith: typeof previewOf;
  apply(ctx: ResolveContext, operationId: string, correlationId: string): Promise<VerifyResult>;
  verify(ctx: ResolveContext, operationId: string): Promise<VerifyResult>;
  undo(ctx: ResolveContext, operationId: string, correlationId: string): Promise<VerifyResult>;
}

export const bulkPipeline: ScopedBulkPipeline = {
  preview: (req) => previewOf(req),
  previewWith: previewOf,
  apply: (ctx, id, cid) => applyOp(ctx, id, cid),
  verify: async (ctx, id) => ((await reachable(ctx, id)) ? verifyOutcome(ctx.ownerId, id) : MISSING),
  undo: (ctx, id, cid) => undoOp(ctx, id, cid),
};
