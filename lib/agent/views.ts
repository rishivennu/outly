/**
 * R1410 Outlly Agent: the JSON the /api/agent routes return and the /agent page reads. Lead-owned contract:
 * routes build these, components render them. Dates are ISO strings. Client-safe (types only).
 * Never put message bodies of other people, tokens, storage keys or raw platform errors in an event summary.
 */
import type { Platform } from "../domain";
import type { WorkspaceRole } from "../team/roles";
import type {
  AgentHours,
  AgentPermissions,
  AgentToolName,
  ApprovalKind,
  ApprovalStatus,
  EventActor,
  EventLevel,
  InboxStatus,
  KnowledgeKind,
  MessageCategory,
  Outcome,
  ReplyMode,
  Risk,
  RunStatus,
  StepStatus,
} from "./types";

export const CAPABILITIES = [
  "publish_video",
  "publish_image",
  "publish_text",
  "schedule",
  "read_comments",
  "reply_comments",
  "read_dms",
  "reply_dms",
  "analytics",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type CapabilityState =
  | "enabled"
  | "unavailable"
  | "reconnect"
  | "permission_required"
  | "out_of_credits"
  | "not_on_plan"
  | "blocked_by_settings";

export type CapabilityCell = { state: CapabilityState; reason: string };

export type AccountCapsView = {
  accountId: string;
  platform: Platform;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  practice: boolean;
  status: string;
  caps: Record<Capability, CapabilityCell>;
};

export type AccessCode = "ok" | "not_on_plan" | "runs_used_up" | "suspended" | "admin_off" | "stopped" | "disabled";

export type AccessView = {
  ok: boolean;
  code: AccessCode;
  /** Plain words, null when ok. */
  reason: string | null;
  runsLimit: number;
  runsUsed: number;
  repliesLimit: number;
  repliesUsed: number;
  aiOn: boolean;
  role: WorkspaceRole;
  /** Owner or manager: may approve, send and change settings. */
  canDecide: boolean;
};

export type SettingsView = {
  enabled: boolean;
  replyMode: ReplyMode;
  permissions: AgentPermissions;
  hours: AgentHours;
  maxActionsDay: number;
  maxRepliesDay: number;
  stoppedAt: string | null;
  stopReason: string | null;
  updatedAt: string | null;
};

export type LinkView = { label: string; href: string };

export type StepView = {
  id: string;
  key: string;
  idx: number;
  tool: AgentToolName;
  title: string;
  status: StepStatus;
  outcome: Outcome | null;
  /** What happened, in plain words (from the tool's ToolResult.message). */
  message: string | null;
  attempts: number;
  maxAttempts: number;
  nextAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  approvalId: string | null;
  /** Display-safe summary of the output (captions, per-platform results), never secrets. */
  output: unknown;
  links: LinkView[];
  /** The open tab has to do this step's work (frames for video analysis). */
  needsClient: { kind: "frames"; mediaId: string } | null;
};

export type ApprovalView = {
  id: string;
  runId: string | null;
  stepId: string | null;
  kind: ApprovalKind;
  platform: Platform | null;
  accountId: string | null;
  accountLabel: string | null;
  summary: string;
  /** The exact action the creator approves (display-safe copy of AgentApproval.payload). */
  payload: unknown;
  risk: Risk;
  reason: string | null;
  context: unknown;
  status: ApprovalStatus;
  version: number;
  practice: boolean;
  expiresAt: string | null;
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
};

export type RunListItem = {
  id: string;
  instruction: string;
  status: RunStatus;
  stepsDone: number;
  stepsTotal: number;
  createdAt: string;
  updatedAt: string;
};

export type RunView = RunListItem & {
  conversationId: string | null;
  type: string;
  question: string | null;
  outcome: string | null;
  error: string | null;
  completedAt: string | null;
  practice: boolean;
  steps: StepView[];
  approvals: ApprovalView[];
};

export type MessageView = { id: string; role: "user" | "agent" | "system"; text: string; runId: string | null; createdAt: string };
/** `archived` and `runs` (R1554): the runs started in this chat, oldest first, so their cards sit under their turn. */
export type ConversationView = { id: string; title: string; createdAt: string; updatedAt: string; archived?: boolean; messages: MessageView[]; runs?: RunListItem[] };
/**
 * `createdAt`, `archived` and `status` (R1554): `status` is the newest run's in this chat, null before the first.
 * `mine`: the viewer may rename, archive or delete it (they started it, or they are the owner or a manager).
 */
export type ConversationListItem = { id: string; title: string; updatedAt: string; createdAt?: string; archived?: boolean; status?: RunStatus | null; mine?: boolean };

export type InboxItemView = {
  id: string;
  accountId: string;
  platform: Platform;
  kind: "comment" | "dm";
  itemId: string;
  threadRef: string;
  /** The incoming text as the existing inbox shows it, when it is still available. */
  text: string | null;
  author: string | null;
  category: MessageCategory | null;
  risk: Risk | null;
  language: string | null;
  status: InboxStatus;
  draft: string | null;
  replyText: string | null;
  approvalId: string | null;
  repliedAt: string | null;
  practice: boolean;
  /**
   * The last send could not be confirmed: the reply may or may not be on the platform (an unknown result, or a
   * send that never reported back). Nothing re-sends it on its own; the creator checks the platform, then either
   * resolves the item or sends again with `confirmResend: true`.
   */
  unconfirmed: boolean;
  createdAt: string;
};

export type KnowledgeView = {
  id: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  language: string | null;
  source: string;
  verified: boolean;
  active: boolean;
  updatedAt: string;
};

export type EventView = {
  id: string;
  at: string;
  actor: EventActor;
  type: string;
  level: EventLevel;
  summary: string;
  runId: string | null;
  stepId: string | null;
};

export type UsageView = {
  /** YYYY-MM in the creator's timezone. */
  month: string;
  runs: { used: number; limit: number };
  /** `extra` (R1440): this month's top-up replies, sent and still left, on top of the plan's `limit` (`used` counts both). */
  replies: { used: number; limit: number; extra?: number };
  stepsDone: number;
  aiCalls: number;
  /** Estimated cost in paise (CostEvent.inrMinor summed for feature "agent"), rounded. */
  costMinor: number;
};

export type AgentHomeView = {
  settings: SettingsView;
  access: AccessView;
  usage: UsageView;
  accounts: AccountCapsView[];
  runs: RunListItem[];
  /** The newest run that is not final, with its steps. */
  activeRun: RunView | null;
  approvals: { pending: number; first: ApprovalView[] };
  activity: EventView[];
  conversations: ConversationListItem[];
};

/** POST /api/agent/conversations/:id/messages (and POST /api/agent/runs) answer with this. */
export type SendResult = { message: MessageView; reply: MessageView | null; run: RunView | null };

/** Every /api/agent error body (HttpError shape). */
export type AgentError = { error: string; code?: string };
