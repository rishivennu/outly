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
  AgentPrefs,
  Autonomy,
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
  /** R1574: the admin's global autopilot switch (agentConfig().autopilot). Off: Autopilot can't be picked. */
  autopilot?: boolean;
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
  /** R1568: "ask" (ask before every change) or "auto_reversible" (small reversible edits run without a yes). */
  autonomy: Autonomy;
  autoMaxPosts: number;
  /** R1568: what the creator asked the agent to remember (accounts are account ids). */
  preferences: AgentPrefs;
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

/** `taskId` (R1565): the Agent 2.0 task this turn belongs to; its card sits under the task's last agent message. */
/** R1574: what an agent answer carries beyond its words (AgentMessage.data): the follow-ups it offers. */
/** R1595 `accounts`: accounts the answer is about that need an action (Grant Access, Select Account, Reconnect). */
export type MessageData = { suggestions?: { label: string; prompt: string }[]; accounts?: import("./contract").ResolvedAccount[] };
export type MessageView = { id: string; role: "user" | "agent" | "system"; text: string; runId: string | null; taskId?: string | null; createdAt: string; data?: MessageData | null };
/** `archived` and `runs` (R1554): the runs started in this chat, oldest first, so their cards sit under their turn. */
/** R1572 `hasMore`: older messages than these exist (GET ?before=<oldest message id> pages back). */
/** R1574 `accountIds`: the chat's account scope; null = every account the agent may use. It narrows, never grants. */
export type ConversationView = { id: string; title: string; createdAt: string; updatedAt: string; archived?: boolean; messages: MessageView[]; hasMore?: boolean; runs?: RunListItem[]; tasks?: TaskView[]; accountIds?: string[] | null };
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
/** `task` (R1565): set when the turn was work on existing posts; `run` is null then. */
/** R1574 `scope`: set when the message switched the chat's account scope ("only my YouTube"), with no run. */
export type SendResult = { message: MessageView; reply: MessageView | null; run: RunView | null; task?: TaskView | null; scope?: { accountIds: string[] | null } | null };

/* ---------- R1565 Agent 2.0: tasks on existing posts ---------- */

/** One post in a list the agent found. */
export type PostLine = {
  id: string;
  title: string;
  status: string;
  at: string | null;
  platforms: string[];
  hasCaption: boolean;
  /** R1569: the numbers Outlly holds for a published post, when the list is about how posts did. */
  numbers?: { views: number; likes: number; comments: number; shares: number; saves: number } | null;
};

/** One field of one post (or one destination of it) inside an operation. */
export type ChangeLine = {
  id: string;
  postId: string;
  title: string;
  platform: string | null;
  account: string | null;
  field: string;
  before: string;
  after: string;
  /** pending | applied | already | flagged | skipped | conflict | failed | undone | undo_conflict | undo_skipped */
  status: string;
  reason: string | null;
  at: string | null;
  /** R1574: why it was left alone (lib/agent/outcome-core.ts OUTCOME_CODES), null when it changed or had nothing to do. */
  code?: string | null;
  /** R1574: what was asked for, when the post still holds `before` (blocked, waiting for a decision, failed). */
  requested?: string | null;
  /** R1588: the post's cover or file thumbnail (a gateway path), null when it has none. */
  thumb?: string | null;
};

/** R1588: a spread over days, as the card shows it before anything changes. Counts are posts (content items), not destinations. */
export type ScheduleSummary = {
  /** Content items asked about, and the destinations they go to (one reel to three platforms = 1 and 3). */
  total: number;
  destinations: number;
  /** Days that break the rhythm now, and the posts on them. */
  conflictDays: number;
  conflictPosts: number;
  moving: number;
  already: number;
  blocked: number;
  /** Posts with no free day under the rhythm within two years. */
  noSlot: number;
  /** "Sat 26 Dec 2026 to Sun 24 Jan 2027", null when nothing is placed. */
  range: string | null;
  first: string | null;
  last: string | null;
  /** "one video a day", "two posts a day, weekdays only". */
  frequency: string;
  /** "10:00 PM", or null when each post keeps its own time of day. */
  time: string | null;
  timeSource: "asked" | "saved" | "kept";
  tz: string;
  /** The first new date: "today", "tomorrow" or "Mon 28 Dec". */
  start: string;
  order: "original" | "only_conflicts";
  /** Other posts on these accounts that use up their day and are not moved. */
  fixed: number;
  /** The accounts the rhythm is held on, by name ("@studio"). */
  accounts: string[];
};

/** R1588: the calendar read back after a spread ran. */
export type ScheduleVerify = {
  rescheduled: number;
  already: number;
  blocked: number;
  failed: number;
  /** Clashes with the rhythm still on the calendar that involve the posts asked about. */
  remainingConflicts: number;
  /** Posts that were part of the change and are no longer on the calendar. */
  lost: number;
  /** New posts with the same file as a moved one, made since the approval (should be 0). */
  duplicated: number;
  /** Moved posts still scheduled at exactly their new time (their publishing job is the one that claims them). */
  queued: number;
  checkedAt: string;
};

/** R1574: an account (or a kind of change) the agent settings keep the agent away from, as Review permissions lists it. */
export type RestrictedAccount = {
  /** null for a switch that covers every account (Edit captions, Manage schedules). */
  id: string | null;
  name: string;
  platform: string;
  avatarUrl: string | null;
  /** What keeps the agent away: the account list, the platform list, or the switch for this kind of change. */
  source: "account" | "platform" | "schedules" | "captions";
  needsReconnect?: boolean;
};

/** R1574 (spec section 35): the full result of a bulk change, beyond the post counts. */
export type OperationResult = {
  /** Destinations on the matched posts, those the agent may manage, and those it may not. */
  destinations: number;
  authorized: number;
  restricted: number;
  /** Posts held back by access, edited since the preview, and waiting for a decision. */
  blocked: number;
  conflicts: number;
  needsInput: number;
  /** Saved, not yet read back. */
  pendingVerification: number;
  timezone: string | null;
  /** Posts per reason, most first. */
  reasons: { code: string; label: string; posts: number }[];
  restrictedAccounts: RestrictedAccount[];
  /** What the creator can do next: review_permissions, reconnect, pick_time, retry, undo. */
  recovery: { id: string; label: string }[];
};

export type OperationCounts = {
  /** Posts the scope matched. */
  posts: number;
  /** Changes to make (one per destination or per post) and how many are finished: the progress, straight from the database. */
  total: number;
  done: number;
  /** Posts, each counted once. `pending`: posts with a change still to make (before approval: what will change). */
  pending: number;
  changed: number;
  already: number;
  flagged: number;
  skipped: number;
  failed: number;
  /** R1574: posts the agent may not change yet (access), and posts waiting for a decision (a time that has passed). */
  blocked?: number;
  needsInput?: number;
  /** R1628: captions still being written, and posts the creator left out of the preview. */
  writing?: number;
  deselected?: number;
};

export type OperationView = {
  id: string;
  kind: string;
  /** The exact change, in words: Add "..." to the end of each caption. */
  what: string;
  /** Which posts, in words, with the resolved date range. */
  scope: string;
  risk: "reversible" | "high";
  /** preparing | preview | approved | executing | verifying | completed | partial | failed | cancelled | superseded */
  status: string;
  counts: OperationCounts;
  platforms: string[];
  accounts: string[];
  /** R1572: the account ids behind `accounts` (empty for a change stored before this was recorded). */
  accountIds?: string[];
  /** What this operation never touches, said on the preview. */
  unchanged: string[];
  examples: ChangeLine[];
  canUndo: boolean;
  canRetry: boolean;
  undo: { undone: number; conflicts: number; skipped: number; platforms: string[] | null; at: string } | null;
  /** R1588: a spread over days: the plan before, and the calendar read back after (null until it ran). */
  schedule?: ScheduleSummary;
  verify?: ScheduleVerify | null;
  /** More posts matched than one operation takes; the rest were left out. */
  truncated: boolean;
  /** R1568: applied without a yes because the creator turned on "Auto-run reversible edits". */
  auto?: boolean;
  /** False when Undo can't put this kind of change back (off the schedule, a retry, a new draft): the card says so before the yes. */
  undoable?: boolean;
  /** Posts in this change that a teammate already approved: saving new words sends them back for approval. */
  reapprove?: number;
  /** R1628: the words of this preview can be reworded and posts left out, before the yes. */
  editable?: boolean;
  /** R1628: the version on screen; an approval sends it back so a yes is never for a preview that moved on. */
  rev?: string;
  createdAt: string;
  finishedAt: string | null;
  /** R1574: how it ended (lib/agent/outcome-core.ts OperationOutcome) and its title: Completed, Blocked, No changes required... */
  outcome?: string;
  outcomeLabel?: string;
  result?: OperationResult;
};

/** R1628: what a task needs before it can go on, kept on the task so the answer to it resumes the same request. */
export type AccessNeed = {
  /** lib/agent/operations-core.ts OpPerm: the one kind of work asked for. */
  op: string;
  action: string | null;
  /** "Rewrite scheduled captions in Tenglish" */
  what: string;
  unchanged: string[];
  accounts: AccessAccount[];
  /** The agent's own switch for this kind of change is off ("Edit captions"). */
  flag?: "editCaptions" | "manageSchedules" | null;
};
export type AccessAccount = {
  id: string;
  platform: string;
  handle: string;
  name: string | null;
  state: "agent_denied" | "expired" | "not_connected" | "missing_permission" | "unsupported" | "unavailable";
  /** The request can't reach any post without it. */
  required: boolean;
};

export type TaskView = {
  id: string;
  conversationId: string | null;
  /** lib/agent/task-core.ts TASK_STATUSES. */
  status: string;
  statusLabel: string;
  action: string | null;
  objective: string;
  /** Set while the task waits for an answer, with the quick replies to offer. */
  question: string | null;
  replies: string[];
  scope: string | null;
  operation: OperationView | null;
  /** A "show me" task's posts (first page) and how many there are. `title` names the list when it is not a plain search. */
  list: { lines: PostLine[]; total: number; title?: string | null } | null;
  /** Why nothing ran, when the agent can't do this yet or found nothing. */
  note: string | null;
  /**
   * R1569: what happened after a yes given on the card to a change with no `operation` (an Editor change, an
   * auto-reply switched off). No chat message carries it, so the card shows it. null in every other case.
   */
  outcome?: string | null;
  /** R1598: a caption preview's language ("video" = the creator's own), for the card's language switch. null on any other task. */
  captionLanguage?: import("../ai/adapt-core").CaptionLanguage | null;
  /** Only the owner or a manager may approve, retry or continue this one (a retry publishes; an auto-reply speaks for the brand). */
  decideOnly?: boolean;
  /** R1628: set while the task waits for access. */
  access?: AccessNeed | null;
  /** R1595: the router v2 cards (scheduled list, caption summary, accounts, diagnostics). Pure type from the card model. */
  cards?: import("@/components/agent/task-card-core").TaskCards | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Every /api/agent error body (HttpError shape). */
export type AgentError = { error: string; code?: string };
