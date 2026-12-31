/**
 * R1410 Outlly Agent: shared vocabulary. Pure (no server imports) so client components, *-core.ts files and
 * tests can all use it. Anything that touches the DB, a platform or a model lives in the server files.
 */
import type { z } from "zod";
import type { Platform } from "../domain";
import type { OpPerm } from "./operations-core";

export const RUN_STATUSES = [
  "draft",
  "planning",
  "awaiting_info",
  "awaiting_approval",
  "queued",
  "running",
  "paused",
  "partial",
  "completed",
  "failed",
  "cancelled",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const STEP_STATUSES = [
  "pending",
  "ready",
  "running",
  "done",
  "failed",
  "skipped",
  "cancelled",
  "waiting",
  "waiting_approval",
  "blocked",
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/** What a tool says happened. Only "ok" means the platform or the DB confirmed it. */
export const OUTCOMES = [
  "ok",
  "waiting",
  "needs_approval",
  "needs_info",
  "needs_client",
  "not_supported",
  "permission_required",
  "rate_limited",
  "out_of_credits",
  "failed",
  "unknown",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const TOOL_CATEGORIES = ["content", "publishing", "community", "analytics", "workflow"] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export const TOOL_NAMES = [
  // content
  "analyze_uploaded_video",
  "analyze_uploaded_image",
  "generate_hook",
  "generate_caption",
  "adapt_caption_for_platform",
  "generate_hashtags",
  "generate_subtitles",
  "generate_thumbnail",
  "detect_video_moments",
  "generate_short_clips",
  // publishing
  "list_connected_accounts",
  "check_platform_capabilities",
  "validate_content_for_platform",
  "create_post_draft",
  "schedule_post",
  "publish_approved_post",
  "get_post_status",
  "cancel_scheduled_post",
  // community
  "retrieve_comments",
  "retrieve_inbox_messages",
  "classify_message",
  "retrieve_conversation_context",
  "generate_reply",
  "validate_reply",
  "send_approved_reply",
  "mark_conversation_status",
  "escalate_conversation",
  "monitor_comments",
  "reply_to_comments",
  // analytics
  "retrieve_post_analytics",
  "compare_content_performance",
  "retrieve_creator_insights",
  "generate_growth_recommendation",
  "update_creator_learning_profile",
  // workflow (engine-internal; the planner never needs to list these)
  "request_user_approval",
  "send_notification",
  "create_audit_event",
] as const;
export type AgentToolName = (typeof TOOL_NAMES)[number];

export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];
export type ToolRisk = "none" | Risk;

export const REPLY_MODES = ["suggest", "approval", "autopilot"] as const;
export type ReplyMode = (typeof REPLY_MODES)[number];

export const APPROVAL_KINDS = [
  "publish",
  "schedule",
  "caption",
  "clip",
  "comment_reply",
  "dm_reply",
  "escalation",
  "decision",
] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export const APPROVAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "changes_requested",
  "expired",
  "superseded",
  "executed",
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const INBOX_STATUSES = [
  "new",
  "drafted",
  "awaiting_approval",
  "replied",
  "escalated",
  "ignored",
  "resolved",
  "failed",
] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export const KNOWLEDGE_KINDS = [
  "faq",
  "fact",
  "product",
  "price",
  "policy",
  "hours",
  "prohibited",
  "template",
  "avoid",
  "escalation",
  "greeting",
  "signoff",
] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

/** Message categories the classifier may return (closed list: model output is checked against it). */
export const MESSAGE_CATEGORIES = [
  "greeting",
  "thanks",
  "question",
  "faq",
  "pricing",
  "availability",
  "feedback",
  "complaint",
  "refund",
  "legal",
  "medical",
  "financial",
  "personal_data",
  "security",
  "collaboration",
  "sponsorship",
  "abuse",
  "threat",
  "spam",
  "other",
] as const;
export type MessageCategory = (typeof MESSAGE_CATEGORIES)[number];

export const EVENT_ACTORS = ["creator", "agent", "system", "admin"] as const;
export type EventActor = (typeof EVENT_ACTORS)[number];
export const EVENT_LEVELS = ["info", "warn", "error"] as const;
export type EventLevel = (typeof EVENT_LEVELS)[number];

/** What the creator lets the agent do. Stored as JSON on AgentSettings.permissions; parsed with defaults. */
export type AgentPermissions = {
  /** Account ids the agent may act on. Empty = every connected account the actor may use. */
  accounts: string[];
  /** Platforms the agent may act on. Empty = all. */
  platforms: Platform[];
  /** May create drafts without asking (internal side effect only). */
  drafts: boolean;
  /** Publishing and scheduling ALWAYS need an approval in v1; this only allows the agent to prepare them. */
  publishing: boolean;
  /** Comment replies may be drafted. */
  commentReplies: boolean;
  /** DM replies may be drafted. Autopilot for DMs needs dmAutopilot too. */
  dmReplies: boolean;
  dmAutopilot: boolean;
  /** Categories autopilot may answer on its own (still only low risk with a verified answer). */
  replyCategories: MessageCategory[];
  /** R1574: may change captions, titles and hashtags of posts that have not gone out (bulk edits). */
  editCaptions: boolean;
  /** R1574: may move posts to another time or take them off the schedule. Separate from publishing. */
  manageSchedules: boolean;
  /** R1628: accounts outside `accounts` allowed for some kinds of change only (operations-core OpPerm), by account id. */
  grants?: Record<string, OpPerm[]>;
};

export const DEFAULT_PERMISSIONS: AgentPermissions = {
  accounts: [],
  platforms: [],
  drafts: true,
  publishing: true,
  commentReplies: true,
  dmReplies: false,
  dmAutopilot: false,
  replyCategories: ["greeting", "thanks", "faq"],
  editCaptions: true,
  manageSchedules: true,
};

/** Operating hours for external actions, in the creator's timezone. null = any time. */
export type AgentHours = { days: number[]; start: string; end: string } | null;

/** R1568: how much the agent may do on its own. "ask" asks before every change; "auto_reversible" applies small edits that can be undone without a yes. */
export const AUTONOMY = ["ask", "auto_reversible"] as const;
export type Autonomy = (typeof AUTONOMY)[number];

/**
 * R1568: what the creator told the agent to remember. Saved only when they say so ("remember this CTA") or set it in
 * the agent settings; never learned by watching. times are HH:MM in the creator's timezone, accounts are account ids.
 */
/** `captionLanguage` (R1598): the language agent captions are written in; absent or "video" = the creator's own language. */
export type AgentPrefs = { cta: string | null; hashtags: string[]; times: string[]; accounts: string[]; captionLanguage?: import("../ai/adapt-core").CaptionLanguage };

/** Parsed AgentSettings row (what tools and the engine read). */
export type AgentSettingsView = {
  enabled: boolean;
  replyMode: ReplyMode;
  permissions: AgentPermissions;
  hours: AgentHours;
  maxActionsDay: number;
  maxRepliesDay: number;
  stoppedAt: Date | null;
  stopReason: string | null;
  autonomy: Autonomy;
  /** The most posts one auto-run change may touch; a bigger change asks first. */
  autoMaxPosts: number;
  preferences: AgentPrefs;
};

export type Availability = { ok: true } | { ok: false; outcome: Outcome; reason: string };

export type ApprovalRequest = {
  kind: ApprovalKind;
  platform?: Platform | null;
  accountId?: string | null;
  summary: string;
  /** The exact action. Hashed; approving binds to this and nothing else. */
  payload: unknown;
  risk: Risk;
  reason: string;
  context?: unknown;
};

export type ToolResult<O = unknown> = {
  outcome: Outcome;
  output?: O;
  /** Plain words for the creator, true to what happened. */
  message: string;
  retryAfterMs?: number;
  approval?: ApprovalRequest;
  question?: string;
};

export type ToolCtx = {
  ownerId: string;
  actorId: string;
  /** Account ids the actor may use (team scope). null = all of the owner's accounts. */
  scope: string[] | null;
  tz: string;
  now: Date;
  runId: string;
  stepId: string;
  idemKey: string;
  settings: AgentSettingsView;
  signal?: AbortSignal;
  /** Outputs of finished steps this step depends on, by step key. */
  deps: Record<string, unknown>;
  /**
   * Set when the engine re-runs a step after the creator approved its request: the exact payload they approved
   * (already re-checked against the current state by actionHash). Only now may the tool do the external action.
   */
  approved?: { approvalId: string; version: number; payload: unknown };
  /** Data the open Agent tab sent for a needs_client step (frames of a video, a transcript). */
  client?: unknown;
  /** R1453: true when accounts were picked for this task and narrowed `settings`. Only changes how a refusal is worded. */
  picked?: boolean;
  log(type: string, summary: string, data?: Record<string, unknown>): Promise<void>;
};

export type AgentTool<I = unknown, O = unknown> = {
  name: AgentToolName;
  category: ToolCategory;
  title: string;
  description: string;
  input: z.ZodType<I>;
  risk: ToolRisk;
  sideEffect: "none" | "internal" | "external";
  /** never = runs straight away; always = needs a creator approval first; settings = depends on AgentSettings. */
  approval: "never" | "always" | "settings";
  platforms?: Platform[];
  timeoutMs: number;
  maxAttempts: number;
  idempotent: boolean;
  /** Can be cancelled by the emergency stop while waiting. */
  cancellable: boolean;
  available(ctx: Pick<ToolCtx, "ownerId" | "actorId" | "scope" | "settings" | "now">): Promise<Availability>;
  run(ctx: ToolCtx, input: I): Promise<ToolResult<O>>;
  /**
   * Tools that ask for approval: rebuild the action from the CURRENT DB state (the post as it is now, the reply
   * draft as stored), so the engine can compare its actionHash with the approved one. null = it is gone.
   */
  current?(ctx: ToolCtx, input: I, approval: { kind: ApprovalKind; accountId: string | null; platform: string | null; payload: unknown }): Promise<{ kind: ApprovalKind; accountId?: string | null; platform?: string | null; payload: unknown } | null>;
  /**
   * Edit-and-approve: write the creator's change into the underlying draft (caption, reply text) and return a
   * fresh needs_approval result with the new payload. The engine supersedes the old request with it.
   */
  edit?(ctx: ToolCtx, input: I, approval: { payload: unknown }, changes: unknown): Promise<ToolResult<O>>;
};

/** A planned step before it is stored. */
export type PlannedStep = { key: string; tool: AgentToolName; title: string; input: unknown; dependsOn: string[] };

export type RunIntent = {
  goal: string;
  platforms: Platform[];
  when: string | null;
  monitor: boolean;
  autoReplySimple: boolean;
  escalate: string[];
};

export type AgentPlan = { intent: RunIntent; steps: PlannedStep[]; questions: string[]; source: "model" | "keywords" };
