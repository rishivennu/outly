/** R1595: shared contract for the agent router v2. Lane A owns this file; lanes B and C import it read-only.
 *  Pure: types, constants and zod only, safe on client and server. Anything persisted has a zod schema. */
import { z } from "zod";
import { PLATFORMS, type Platform } from "../domain";
import type { Capability } from "./views";
import type { OutcomeCode } from "./outcome-core";

export type { Platform, Capability, OutcomeCode };

/* ---------- objectives and routing ---------- */

export const OBJECTIVES = [
  "retrieve_scheduled",
  "retrieve_published",
  /** Drafts, failed or a mix: the statuses are in TaskState.statuses. */
  "retrieve_posts",
  "generate_missing_captions",
  "update_captions",
  /** R1628: existing captions in another language or style. */
  "rewrite_captions",
  "generate_hashtags",
  "reschedule",
  "redistribute",
  "check_conflicts",
  "analytics",
  "manage_connections",
  "create_content",
  "answer",
] as const;
export type Objective = (typeof OBJECTIVES)[number];

/** R1595: only these may go to the run planner (DECISIONS 5). */
export const PLANNER_OBJECTIVES: readonly Objective[] = ["create_content", "answer"];

export const ROUTE_KINDS = ["new", "refine", "approve", "cancel", "question"] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export const ROUTER_MODES = ["v2", "legacy"] as const;
export type RouterMode = (typeof ROUTER_MODES)[number];

/* ---------- accounts ---------- */

export const ACCOUNT_STATES = ["not_connected", "needs_reconnect", "not_selected", "agent_denied", "missing_permission", "ready"] as const;
export type AccountState = (typeof ACCOUNT_STATES)[number];

export const ACCOUNT_ACTIONS = ["grant_access", "select_account", "reconnect", "connect"] as const;
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

/** How the user pointed at accounts. "selected" and "attached" mean the conversation pick, else the agent-permitted set (DECISIONS 1). */
export const accountRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("handle"), text: z.string().min(1).max(100), platform: z.enum(PLATFORMS).optional() }),
  z.object({ kind: z.literal("selected") }),
  z.object({ kind: z.literal("attached") }),
  z.object({ kind: z.literal("all_connected") }),
  z.object({ kind: z.literal("this") }),
  z.object({ kind: z.literal("platform"), platform: z.enum(PLATFORMS) }),
]);
export type AccountRef = z.infer<typeof accountRefSchema>;

export const resolvedAccountSchema = z.object({
  id: z.string(),
  platform: z.enum(PLATFORMS),
  handle: z.string(),
  state: z.enum(ACCOUNT_STATES),
  /** Capabilities the agent lacks on this account (state missing_permission). */
  missing: z.array(z.string()).optional(),
  action: z.enum(ACCOUNT_ACTIONS).optional(),
  /** Set when a typo match picked this account: what the user typed. */
  matchedFrom: z.string().optional(),
});
export type ResolvedAccount = z.infer<typeof resolvedAccountSchema>;

export const RESOLUTION_STATUSES = ["resolved", "ambiguous", "unresolved"] as const;
export type ResolutionStatus = (typeof RESOLUTION_STATUSES)[number];

export const resolutionSchema = z.object({
  status: z.enum(RESOLUTION_STATUSES),
  /** Every account in scope, with its state. Only state "ready" ones may be queried or written. */
  accounts: z.array(resolvedAccountSchema),
  /** Ambiguous: the choices to show as buttons. Unresolved: nearest handles. */
  candidates: z.array(resolvedAccountSchema).optional(),
  /** Connected accounts outside the scope that the agent may not use: shown as a count + action, never dropped silently. */
  restricted: z.array(resolvedAccountSchema).optional(),
  /** Typed names that matched no account (said even when another name is the question). */
  unresolved: z.array(z.string()).optional(),
  refs: z.array(accountRefSchema),
});
export type Resolution = z.infer<typeof resolutionSchema>;

/** Tenancy is the owner (lib/agent/posts.ts Who), not a workspace table. */
export interface ResolveContext {
  ownerId: string;
  actorId: string;
  /** The member's own account limit (SessionUser.scope); null = every account of the owner. */
  scope: string[] | null;
  /** AgentConversation.accountIds, the composer pick; null = the agent-permitted set. */
  pick: string[] | null;
}

export interface AccountResolver {
  resolve(ctx: ResolveContext, refs: AccountRef[], need: Capability | null): Promise<Resolution>;
}

/* ---------- task state (persisted in AgentConversation.taskState as JSON text) ---------- */

export const CONTENT_TYPES = ["reel", "video", "short", "post", "story", "carousel", "text"] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

/** PostTarget.platformStatus values that count as still scheduled. */
export const SCHEDULED_TARGET_STATUSES = ["pending", "queued"] as const;
export const TARGET_STATUSES = ["pending", "queued", "uploading", "processing", "published", "failed"] as const;
export type TargetStatus = (typeof TARGET_STATUSES)[number];

export const dateRangeSchema = z.object({ from: z.string().datetime().nullable(), to: z.string().datetime().nullable() });
export type DateRange = z.infer<typeof dateRangeSchema>;

export const CAPTION_EDIT_KINDS = ["append", "prepend", "replace", "remove", "set", "generate"] as const;

export const operationSpecSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("generate_captions"), onlyMissing: z.boolean() }),
  z.object({
    kind: z.literal("edit_captions"),
    edit: z.enum(CAPTION_EDIT_KINDS),
    /** Literal text to use, or null when it must be generated (e.g. "a website CTA"). */
    text: z.string().max(2200).nullable(),
    /** What to generate when text is null, in the user's words. */
    brief: z.string().max(300).optional(),
    find: z.string().max(300).optional(),
  }),
  z.object({ kind: z.literal("generate_hashtags"), count: z.number().int().min(1).max(30).optional(), mode: z.enum(["add", "replace"]) }),
  z.object({
    kind: z.literal("reschedule"),
    /** Local time of day HH:MM in the user's zone. */
    time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    day: z.string().optional(),
    shiftMinutes: z.number().int().optional(),
  }),
  z.object({ kind: z.literal("redistribute"), perDay: z.number().int().min(1).max(50), time: z.string().regex(/^\d{2}:\d{2}$/).optional() }),
  z.object({ kind: z.literal("check_conflicts"), sameDay: z.boolean() }),
  z.object({ kind: z.literal("analytics"), question: z.string().max(500) }),
]);
export type OperationSpec = z.infer<typeof operationSpecSchema>;

export const outcomeStatusSchema = z.enum(["done", "partial", "blocked", "failed", "empty", "waiting_approval"]);
export type OutcomeStatus = z.infer<typeof outcomeStatusSchema>;

export const EMPTIES = [
  "no_posts",
  "all_captioned",
  "access_restricted",
  "generation_failed",
  "query_failed",
  "account_unresolved",
  "cannot_analyze",
] as const;
export type Empty = (typeof EMPTIES)[number];

export const outcomeSummarySchema = z.object({
  objective: z.enum(OBJECTIVES),
  status: outcomeStatusSchema,
  empty: z.enum(EMPTIES).nullable(),
  inspected: z.number().int(),
  changed: z.number().int(),
  preserved: z.number().int(),
  blocked: z.number().int(),
  failed: z.number().int(),
  operationId: z.string().nullable(),
  at: z.string().datetime(),
});
export type OutcomeSummary = z.infer<typeof outcomeSummarySchema>;

export const taskStateSchema = z.object({
  v: z.literal(1),
  objective: z.enum(OBJECTIVES).nullable(),
  contentType: z.enum(CONTENT_TYPES).optional(),
  platforms: z.array(z.enum(PLATFORMS)).optional(),
  accountRefs: z.array(accountRefSchema).optional(),
  resolved: resolutionSchema.optional(),
  /** Destination statuses to match; absent = the objective's default (scheduled -> pending|queued). */
  statuses: z.array(z.enum(TARGET_STATUSES)).optional(),
  /** null or absent = all upcoming. */
  range: dateRangeSchema.nullable().optional(),
  operation: operationSpecSchema.optional(),
  /** Last retrieval, so "these" / "them" refer to it. Capped; the service re-queries for bulk work. */
  postIds: z.array(z.string()).max(2000).optional(),
  targetIds: z.array(z.string()).max(2000).optional(),
  pendingApprovalOpId: z.string().nullable().optional(),
  lastResult: outcomeSummarySchema.optional(),
  /** R1595: the legacy execution spec (intent-core Entities) the deterministic tools run, rebuilt every turn. Lane A only. */
  exec: z.record(z.string(), z.unknown()).optional(),
  /** R1628: the last caption change asked for, so "use the caption engine" after a list still knows what was wanted. Entities, as in exec. */
  wish: z.record(z.string(), z.unknown()).optional(),
  /** R1628: why the last request did not go through, in the words the creator was shown. */
  lastFail: z.object({ text: z.string().max(1200), at: z.string().datetime() }).optional(),
  /** Correlation id of the turn that last wrote this state. */
  correlationId: z.string().optional(),
  turn: z.number().int().min(0),
  updatedAt: z.string().datetime(),
});
export type TaskState = z.infer<typeof taskStateSchema>;

/** A change to TaskState. A field set to null clears it; an absent field keeps it. Built by hand: zod .partial() would fill defaults. */
export const statePatchSchema = z.object({
  objective: z.enum(OBJECTIVES).nullable().optional(),
  contentType: z.enum(CONTENT_TYPES).nullable().optional(),
  platforms: z.array(z.enum(PLATFORMS)).nullable().optional(),
  accountRefs: z.array(accountRefSchema).nullable().optional(),
  statuses: z.array(z.enum(TARGET_STATUSES)).nullable().optional(),
  range: dateRangeSchema.nullable().optional(),
  operation: operationSpecSchema.nullable().optional(),
});
export type StatePatch = z.infer<typeof statePatchSchema>;

export const routeOutSchema = z.object({
  kind: z.enum(ROUTE_KINDS),
  objective: z.enum(OBJECTIVES).optional(),
  patch: statePatchSchema,
  confidence: z.number().min(0).max(1),
  /** Which decider produced it, for diagnostics. */
  source: z.enum(["rules", "model", "fallback"]),
});
export type RouteOut = z.infer<typeof routeOutSchema>;

/**
 * Injectable model for the router (DECISIONS 7): one JSON completion, validated by lib/agent/router/router-core.ts
 * RouterModelOut. Production wraps lib/agent/ai.ts agentModel; tests install a fake with router/route.ts setRouterModel.
 * `message` is the creator's text as typed, so a fake can answer by message.
 */
export interface RouterModel {
  complete(input: { ownerId: string; system: string; prompt: string; message: string }): Promise<unknown | null>;
}

/* ---------- scheduled retrieval (lane B) ---------- */

export interface ScheduledQuery {
  ownerId: string;
  /** The member's account limit, as in ResolveContext. */
  scope: string[] | null;
  /** Resolved accounts with state "ready" only. */
  accountIds: string[];
  platforms?: Platform[];
  contentType?: ContentType;
  from?: Date | null;
  to?: Date | null;
  /** Opaque keyset cursor (scheduledAt, targetId). */
  cursor?: string | null;
  /** Default 30 for display; bulk work pages until nextCursor is null. */
  pageSize?: number;
}

export interface TargetRow {
  postId: string;
  targetId: string;
  platform: Platform;
  accountId: string | null;
  handle: string | null;
  scheduledAt: string;
  status: TargetStatus;
  title: string | null;
  thumbnailUrl: string | null;
  contentType: ContentType | null;
  caption: CaptionInfo;
}

export interface ScheduledPage {
  rows: TargetRow[];
  /** All matching rows across pages, not just this page. */
  total: number;
  nextCursor: string | null;
  /** Scheduled targets on accounts the agent may not use, by account. */
  /** R1598: `platform` tells the same handle on two platforms apart; `reason` = not picked for this chat vs not allowed by the agent settings. */
  restricted: { accountId: string; handle: string; count: number; platform?: string; reason?: "not_selected" | "not_allowed" }[];
  /** Scheduled targets with no linked account. */
  unlinked: number;
}

export interface ScheduledService {
  scheduledTargets(q: ScheduledQuery): Promise<ScheduledPage>;
}

/* ---------- caption state (lane B) ---------- */

export const CAPTION_STATES = [
  "ok",
  "missing_null",
  "empty",
  "whitespace",
  "placeholder_filename",
  "placeholder_series",
  "placeholder_title",
  "truncated",
  "generation_incomplete",
  "destination_missing",
] as const;
export type CaptionState = (typeof CAPTION_STATES)[number];
export const isCaptionMissing = (s: CaptionState): boolean => s !== "ok";

export interface CaptionInput {
  platform: Platform;
  caption: string | null;
  description: string | null;
  title: string | null;
}

export interface CaptionContext {
  filename?: string | null;
  postTitle?: string | null;
  hook?: string | null;
  genStatus?: string | null;
  /** The user typed or edited this caption: always "ok". */
  userEdited?: boolean;
}

export interface CaptionInfo {
  state: CaptionState;
  /** PostTarget column the publisher reads for this platform. */
  field: "caption" | "description";
  length: number;
  /** "Part N of M" to keep when generating (DECISIONS 4). */
  seriesTag: string | null;
}

export interface CaptionStateService {
  captionField(platform: Platform): "caption" | "description";
  captionState(t: CaptionInput, ctx: CaptionContext): CaptionInfo;
}

export type SourceKind = "transcript" | "analysis" | "media" | "metadata";
export interface CaptionSources {
  postId: string;
  kinds: SourceKind[];
  /** false = cannot_analyze: report it, never guess from title or filename. */
  analyzable: boolean;
}

/* ---------- bulk pipeline and verification (lane B) ---------- */

export const ROW_RESULTS = ["changed", "preserved", "blocked", "failed", "conflict", "skipped"] as const;
export type RowResult = (typeof ROW_RESULTS)[number];

export interface PlannedChange {
  postId: string;
  targetId: string;
  field: "caption" | "description" | "hashtags" | "scheduledAt" | "title";
  before: string | null;
  after: string | null;
  baseRev: number | null;
}

export interface RowOutcome {
  targetId: string;
  result: RowResult;
  code: OutcomeCode | null;
  action?: AccountAction;
  reason?: string;
}

export interface BulkRequest {
  ctx: ResolveContext;
  state: TaskState;
  correlationId: string;
  autopilot: boolean;
}

export interface BulkPreview {
  operationId: string;
  inspected: number;
  changes: PlannedChange[];
  rows: RowOutcome[];
  empty: Empty | null;
  needsApproval: boolean;
}

export interface VerifyResult {
  status: Exclude<OutcomeStatus, "empty" | "waiting_approval">;
  touched: number;
  persisted: number;
  queueSynced: boolean;
  /** Fields outside the change set that differ after apply (schedule, media, thumbnail). Must be empty. */
  unintended: string[];
  rows: RowOutcome[];
}

export interface BulkPipeline {
  preview(req: BulkRequest): Promise<BulkPreview>;
  apply(operationId: string, correlationId: string): Promise<VerifyResult>;
  verify(operationId: string): Promise<VerifyResult>;
  undo(operationId: string, correlationId: string): Promise<VerifyResult>;
}

/* ---------- evaluator (lane A) ---------- */

export const MAX_RETRIES = 2;

export type Evaluation =
  | { ok: true }
  | { ok: false; reason: string; fix: StatePatch | null; retry: "read" | "generate" | "none" };

export interface Evaluator {
  /** Never asks to re-apply a mutation: retry is limited to reads and generation. */
  evaluate(state: TaskState, outcome: OutcomeSummary, attempt: number): Evaluation;
}

/* ---------- logging (lane C) ---------- */

export const AGENT_LOG_STAGES = ["route", "resolve", "state", "service", "evaluate", "outcome"] as const;
export type AgentLogStage = (typeof AGENT_LOG_STAGES)[number];

export interface AgentLogEntry {
  correlationId: string;
  stage: AgentLogStage;
  /** Redacted: caption bodies as length + short hash, no tokens, emails or phone numbers. */
  data: Record<string, unknown>;
  ms?: number;
}

/* ---------- helpers ---------- */

export const emptyTaskState = (now: Date): TaskState => ({ v: 1, objective: null, turn: 0, updatedAt: now.toISOString() });

/** Reads AgentConversation.taskState text. Bad or missing JSON = null, never a throw. */
export function parseTaskState(raw: string | null | undefined): TaskState | null {
  if (!raw) return null;
  try {
    const r = taskStateSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
