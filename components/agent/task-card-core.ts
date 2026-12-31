/** R1565: what the task card needs to decide, with no React in it (the tests read these directly). */
import type { AccessAccount, AccessNeed, AccountCapsView, ChangeLine, OperationCounts, OperationView, RestrictedAccount, ScheduleSummary, ScheduleVerify, TaskView } from "@/lib/agent/views";
import { OUTCOME_LABEL, isOutcomeCode } from "@/lib/agent/outcome-core";
import { EMPTY_TEXT, platformName } from "@/lib/agent/outcome/empty-core";
import { actionState, makeIssue, type ActionView, type Issue } from "@/lib/client/validation-core";
import type { Tone } from "./agent-core";
import type { AccountAction, AccountState, CaptionInfo, CaptionState, DateRange, Empty, Objective, OutcomeStatus, ResolvedAccount, Resolution, ScheduledPage, TargetRow } from "@/lib/agent/contract";

/** A change that is running is read again this often; the bar moves on what the server counted, never on a timer. */
export const TASK_POLL_MS = 1_500;
export const TASK_MAX_MISSES = 5;

const LIVE = new Set(["queued", "executing", "verifying"]);
const FINAL = new Set(["completed", "partial", "failed", "cancelled", "unsupported"]);
export const isTaskLive = (status: string): boolean => LIVE.has(status);
/** R1628: a caption rewrite whose words are still being written, before there is anything to approve. */
export const isWriting = (t: Pick<TaskView, "status" | "operation">): boolean => t.status === "planning" && !!t.operation;
/** The card reads the server again while this is true. */
export const isTaskMoving = (t: Pick<TaskView, "status" | "operation">): boolean => isTaskLive(t.status) || isWriting(t);
export const isTaskFinal = (status: string): boolean => FINAL.has(status);

const TONE: Record<string, Tone> = {
  understanding: "busy",
  resolving: "busy",
  retrieving: "busy",
  planning: "busy",
  awaiting_clarification: "warn",
  awaiting_approval: "warn",
  needs_permission: "warn",
  needs_attention: "warn",
  queued: "busy",
  executing: "busy",
  verifying: "busy",
  completed: "ok",
  partial: "warn",
  failed: "bad",
  paused: "warn",
  cancelled: "idle",
  unsupported: "idle",
};
export const taskTone = (status: string): Tone => TONE[status] ?? "idle";

/* ---------- R1574: blocked posts, a time that has passed, and how a change ended ---------- */

const OUTCOME_TONE: Record<string, Tone> = { pending: "warn", completed: "ok", partial: "warn", blocked: "warn", needs_input: "warn", no_changes: "ok", not_changed: "warn", failed: "bad", cancelled: "idle" };
/** The header of a finished card says how it ended (Blocked, No changes required...), from the server's own outcome. */
export function headerStatus(t: Pick<TaskView, "status" | "statusLabel">, op: Pick<OperationView, "status" | "outcome" | "outcomeLabel"> | null, kind: CardKind | null): { tone: Tone; label: string } {
  if (kind === "writing") return { tone: "busy", label: "Writing captions" };
  if (kind === "result" && op?.outcome && op.outcomeLabel) return { tone: OUTCOME_TONE[op.outcome] ?? "idle", label: op.outcomeLabel };
  return { tone: taskTone(t.status), label: t.statusLabel };
}

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** "6 posts are blocked: the agent doesn't have permission to manage 6 of their destinations." */
export function blockedLine(op: Pick<OperationView, "counts" | "result" | "kind">): string | null {
  const b = op.counts.blocked ?? 0;
  const dest = op.result?.restricted ?? 0;
  // Only some destinations of a post are kept from the agent: those stay as they are, the rest change.
  if (!b && dest) return `${many(dest, "destination")} ${dest === 1 ? "is" : "are"} blocked: the agent doesn't have permission to manage ${dest === 1 ? "it" : "them"}, so ${dest === 1 ? "it stays" : "they stay"} as ${dest === 1 ? "it is" : "they are"}.`;
  if (!b) return null;
  const where = dest ? `${many(dest, "destination")} on ${b === 1 ? "it" : "them"}` : b === 1 ? "it" : "them";
  const stays = op.kind === "reschedule" || op.kind === "unschedule" || op.kind === "redistribute" ? `${b === 1 ? "It keeps its" : "They keep their"} original publishing time.` : `${b === 1 ? "It stays" : "They stay"} as ${b === 1 ? "it is" : "they are"}.`;
  return `${many(b, "post")} ${b === 1 ? "is" : "are"} blocked: the agent doesn't have permission to manage ${where}. ${stays}`;
}

/** "2 posts need your decision: the time you asked for has already passed on their date." */
export function needsLine(n: number | undefined): string | null {
  if (!n) return null;
  return `${many(n, "post")} ${n === 1 ? "needs" : "need"} your decision: the time you asked for has already passed on ${n === 1 ? "its" : "their"} date.`;
}

/** Why the agent can't manage this account, in a few words, for the Review permissions list. */
export function restrictionReason(a: Pick<RestrictedAccount, "source" | "platform" | "needsReconnect">, platformLabel: (p: string) => string): string {
  if (a.needsReconnect) return "Needs to be connected again";
  if (a.source === "captions") return "Caption editing is off for the agent";
  if (a.source === "schedules") return "Changing schedules is off for the agent";
  if (a.source === "platform") return `${platformLabel(a.platform)} is off for the agent`;
  return "Not on the agent's list of accounts";
}

/** The grant button says exactly what it allows. */
export function grantLabel(list: readonly Pick<RestrictedAccount, "id" | "source">[]): string {
  const accounts = list.some((a) => a.id);
  const captions = list.some((a) => a.source === "captions");
  const schedules = list.some((a) => a.source === "schedules");
  if (accounts) return list.filter((a) => a.id).length === 1 ? "Allow agent to manage this account" : "Allow agent to manage these accounts";
  if (captions) return "Allow caption editing";
  if (schedules) return "Allow agent to manage schedules";
  return "Allow access";
}
export const GRANT_LOCKED_TEXT = "Only the owner or a manager can change what the agent may manage. Ask them to review permissions.";
/** R1575: shown instead of the grant button when every blocked account is outside the ones this person manages. */
export const GRANT_OUTSIDE_TEXT = "These accounts are outside the ones you manage, so you can't allow them here. Ask the owner to review permissions.";

/** R1575: whether the grant button can allow anything for this person: a switch (captions, schedules) or an account they reach. */
export function canGrant(list: readonly Pick<RestrictedAccount, "id">[], reach: readonly { accountId: string }[]): boolean {
  // No list (not loaded, or a caller that does not pass one) never hides the button: the server still decides.
  if (!reach.length) return true;
  return list.some((a) => !a.id || reach.some((r) => r.accountId === a.id));
}

/** A row still waiting for a decision about its time: the card offers keep, next day, or a picked time. */
export const isPastRow = (l: Pick<ChangeLine, "code" | "status">): boolean => l.code === "past_time" && l.status === "flagged";
/** The short label of a row's code ("Agent permission needed"), or null. */
export const codeLabel = (code: string | null | undefined): string | null => (isOutcomeCode(code) ? OUTCOME_LABEL[code] : null);
/** The time zone this device reads clocks in, "" when the browser does not say. */
export const deviceZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
};

/**
 * R1575: a time picked on the device read back in the time zone the schedule uses, when the two differ (a phone
 * abroad), so the creator sees when the post really goes out. null when both read the same clock, or tz is unknown.
 */
export function zoneLine(at: Date | string | null, tz: string | null | undefined, device: string = deviceZone()): string | null {
  if (!at || !tz) return null;
  const d = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return null;
  try {
    const opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };
    const there = new Intl.DateTimeFormat(undefined, { ...opts, timeZone: tz }).format(d);
    // Compared as clock readings, not names: Asia/Calcutta on the device and Asia/Kolkata on the schedule are one clock.
    if (there === new Intl.DateTimeFormat(undefined, { ...opts, timeZone: device || undefined }).format(d)) return null;
    return `That is ${there} in ${tz.replace(/_/g, " ")}, the time zone your schedule uses.`;
  } catch {
    return null;
  }
}

/** A picked wall-clock time (the browser's own clock, from <input type="datetime-local">) as an instant, null when unreadable or not ahead. */
export function pickedTime(value: string, now = Date.now()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d.getTime() < now + 60_000) return null;
  return d.toISOString();
}

/**
 * Which message carries a task's card: the task's latest agent message, so the card follows the conversation down
 * (the question, then the preview, then the result) and is drawn once.
 */
export function taskAnchors(messages: { id: string; role: string; taskId?: string | null }[]): Map<string, string> {
  const last = new Map<string, string>();
  for (const m of messages) if (m.taskId && m.role !== "user") last.set(m.taskId, m.id);
  for (const m of messages) if (m.taskId && !last.has(m.taskId)) last.set(m.taskId, m.id);
  return new Map([...last].map(([taskId, msgId]) => [msgId, taskId]));
}

/** The chat's tasks with one of them replaced by what the server just answered (or added at the end). */
export function mergeTask(tasks: TaskView[] | undefined, next: TaskView): TaskView[] {
  const list = tasks ?? [];
  return list.some((t) => t.id === next.id) ? list.map((t) => (t.id === next.id ? next : t)) : [...list, next];
}

/**
 * R1569: `confirm` is a change with no stored operation waiting for a yes (an Editor change, an auto-reply switched
 * off); `outcome` is what happened after that yes was given on the card.
 */
export type CardKind = "ask" | "access" | "writing" | "preview" | "confirm" | "progress" | "paused" | "result" | "outcome" | "list" | "note" | "scheduled" | "captions" | "accounts";

/** R1595: the v2 payload, read loosely so a task stored before it existed (no `cards`) still draws its old card. */
export const cardsOf = (t: { cards?: TaskCards | null }): TaskCards | null => t.cards ?? null;
/** True when the resolution has something to say or a step to offer. */
export const resolutionNeedsCard = (r: Resolution | null | undefined): boolean =>
  !!r && (r.status !== "resolved" || [...r.accounts, ...(r.restricted ?? [])].some((a) => a.state !== "ready") || r.accounts.some((a) => !!a.matchedFrom));

/** What the card shows. null = the agent's words above already say everything, so no card. */
export function cardKind(t: Pick<TaskView, "status" | "operation" | "list" | "replies" | "error"> & Partial<Pick<TaskView, "outcome" | "access">> & { cards?: TaskCards | null }): CardKind | null {
  const v2 = cardsOf(t);
  if (isWriting(t)) return "writing";
  if (t.access && t.status === "needs_permission" && t.operation?.status !== "preview") return "access";
  if (t.status === "awaiting_clarification") return t.replies.length ? "ask" : resolutionNeedsCard(v2?.resolution) ? "accounts" : null;
  const op = t.operation;
  if (op) {
    // R1574: a preview waiting for access or a decision about some posts is still the preview, with its banner.
    if ((t.status === "awaiting_approval" || t.status === "needs_permission" || t.status === "needs_attention") && op.status === "preview") return "preview";
    if (isTaskLive(t.status)) return "progress";
    if (t.status === "paused") return "paused";
    // A change that was cancelled or replaced before anyone approved it wrote nothing: there is nothing to report.
    if (op.status === "superseded" || (op.status === "cancelled" && op.counts.done === 0)) return null;
    if (isTaskFinal(t.status)) return "result";
  }
  if (!op && t.status === "awaiting_approval") return "confirm";
  if (v2?.scheduled) return "scheduled";
  if (v2?.captions && isTaskFinal(t.status)) return "captions";
  if (t.list && t.list.lines.length) return "list";
  if (!op && t.outcome && isTaskFinal(t.status)) return "outcome";
  if (resolutionNeedsCard(v2?.resolution)) return "accounts";
  return t.error ? "note" : null;
}

export type NotePart = { text: string; href: string | null };
const APP_PATH = /(^|\s)(\/[a-z][\w\-/?=&%]*)/g;

/**
 * A task's note cut into words and the pages of this app it names ("Open it in the Editor: /editor/abc"), so the
 * card can make each one a link. Only a path that starts a word is a link; nothing outside this app ever is.
 */
export function noteParts(note: string): NotePart[] {
  const out: NotePart[] = [];
  let at = 0;
  for (const m of note.matchAll(APP_PATH)) {
    const start = m.index! + m[1]!.length;
    if (start > at) out.push({ text: note.slice(at, start), href: null });
    out.push({ text: m[2]!, href: m[2]! });
    at = start + m[2]!.length;
  }
  if (at < note.length) out.push({ text: note.slice(at), href: null });
  return out;
}

type PostNumbers = { views: number; likes: number; comments: number; shares: number; saves: number };
const NUMBER_WORDS: [keyof PostNumbers, string, string][] = [
  ["views", "view", "views"],
  ["likes", "like", "likes"],
  ["comments", "comment", "comments"],
  ["shares", "share", "shares"],
  ["saves", "save", "saves"],
];

/** A post's numbers on one line ("1,200 views · 80 likes"): only what is not zero, null when there is nothing. */
export function numbersLabel(n: PostNumbers | null | undefined): string | null {
  if (!n) return null;
  const bits = NUMBER_WORDS.filter(([k]) => n[k] > 0).map(([k, one, many]) => `${Math.round(n[k]).toLocaleString("en-US")} ${n[k] === 1 ? one : many}`);
  return bits.length ? bits.join(" · ") : null;
}

/** Progress from the database's own counts. null when there is nothing to count, so the card never says "0 of 0". */
export function progressOf(c: Pick<OperationCounts, "done" | "total">): { done: number; total: number; pct: number } | null {
  if (!c.total || c.total < 1) return null;
  const done = Math.max(0, Math.min(c.done, c.total));
  return { done, total: c.total, pct: Math.round((done / c.total) * 100) };
}

export type CountRow = { key: string; label: string; value: number; tone: Tone };

/** The numbers on a card. Matched is always there; the others only when they are not zero. */
export function countRows(c: OperationCounts, phase: "preview" | "result"): CountRow[] {
  const rows: CountRow[] = [{ key: "posts", label: "Posts matched", value: c.posts, tone: "idle" }];
  const add = (key: string, label: string, value: number, tone: Tone) => {
    if (value > 0) rows.push({ key, label, value, tone });
  };
  if (phase === "preview") add("pending", "Will change", c.pending, "busy");
  else add("changed", "Updated", c.changed, "ok");
  add("already", "Already had it", c.already, "idle");
  // R1574: never counted as "already had it": blocked and waiting posts have their own rows.
  add("blocked", "Blocked", c.blocked ?? 0, "warn");
  add("needsInput", "Needs your decision", c.needsInput ?? 0, "warn");
  add("flagged", "Over a platform limit", c.flagged, "warn");
  add("deselected", "Left out by you", c.deselected ?? 0, "idle");
  add("skipped", "Skipped", c.skipped, "idle");
  add("failed", "Failed", c.failed, "bad");
  if (phase === "result") add("pending", "Not done", c.pending, "warn");
  return rows;
}

const CHANGE: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Waiting", tone: "idle" },
  writing: { label: "Writing", tone: "busy" },
  deselected: { label: "Left out", tone: "idle" },
  applied: { label: "Updated", tone: "ok" },
  already: { label: "Already had it", tone: "idle" },
  flagged: { label: "Left alone", tone: "warn" },
  skipped: { label: "Skipped", tone: "idle" },
  conflict: { label: "Edited since the preview", tone: "warn" },
  failed: { label: "Failed", tone: "bad" },
  undone: { label: "Put back", tone: "idle" },
  undo_conflict: { label: "Edited since, not put back", tone: "warn" },
  undo_skipped: { label: "Not put back", tone: "idle" },
};
export const changeStatus = (status: string): { label: string; tone: Tone } => CHANGE[status] ?? { label: status, tone: "idle" };

const FIELD: Record<string, string> = { caption: "Caption", description: "Description", title: "Title", hashtags: "Hashtags", firstComment: "First comment", scheduledAt: "Time", status: "Status", publish: "Publishing" };
export const fieldLabel = (field: string): string => FIELD[field] ?? "Post";

/** A time field holds an ISO date (the browser shows it on the reader's clock); every other field is plain text. */
export const isTimeField = (l: Pick<ChangeLine, "field">): boolean => l.field === "scheduledAt";

const WORD: Record<string, string> = { draft: "Draft", scheduled: "Scheduled", published: "Published", failed: "Failed", queued: "Queued to publish", publishing: "Publishing", partial: "Partly published" };
/** A status word a creator reads ("draft" as "Draft"); anything else as it is. */
export const statusWord = (s: string): string => WORD[s] ?? s;

export const clip = (s: string, max = 280): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

export type ChangeTab = "all" | "changed" | "problems" | "pending";
/** The filters of the posts list: after the change ran, and on the preview (nothing is "updated" yet there). */
export const CHANGE_TABS: readonly { id: ChangeTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "changed", label: "Updated" },
  { id: "problems", label: "Needs a look" },
];
export const PREVIEW_TABS: readonly { id: ChangeTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "pending", label: "Will change" },
  { id: "problems", label: "Left out" },
];

/** "Undo" for every platform, or the platforms picked: the words on the confirm button. */
/** What Stop says: "you can undo them" only for a change the agent can put back (a retry or an unschedule can't be). */
export const stopText = (undoable?: boolean): string => (undoable === false ? "Stopped. Posts already changed stay changed." : "Stopped. Posts already changed stay changed; you can undo them.");

/** Posts in a preview whose team approval this change would reset. Empty when there are none. */
export const reapproveText = (n?: number): string => (!n || n < 1 ? "" : `${n} of these ${n === 1 ? "was" : "were"} already approved and will need approval again.`);

/** A change only the owner or a manager can start (a retry publishes), looked at by someone who can't. */
export const isLocked = (t: Pick<TaskView, "decideOnly">, canDecide: boolean): boolean => !!t.decideOnly && !canDecide;
export const LOCKED_TEXT = "Only the owner or a manager can start this change.";

/**
 * R1571: why an Approve (or another decision) didn't go through, sorted by what the button can do about it, from the
 * server's own code. "confirm": one more yes is needed, so the confirm dialog opens. "stale": what was pressed on is
 * no longer the newest (a newer preview, a newer version, already decided), so pressing again can't help and the card
 * reads the server again. "plan": the plan has no agent tasks left. "role": not this person's to decide. "retry":
 * anything else, a dropped connection included; the button offers Try again and nothing picked is lost.
 */
export type MissKind = "confirm" | "stale" | "plan" | "role" | "retry";
export interface ApproveMiss {
  kind: MissKind;
  text: string;
  /** What it was pressed on (an operation id, an approval id and version), so a newer preview clears it. */
  on: string | null;
}
const MISS: Record<string, MissKind> = {
  CONFIRM_NEEDED: "confirm",
  STALE_PREVIEW: "stale",
  APPROVAL_CHANGED: "stale",
  CHANGED: "stale",
  NOT_READY: "stale",
  APPROVAL_EXPIRED: "stale",
  NOT_PENDING: "stale",
  NOT_ACTIVE: "stale",
  NO_OPERATION: "stale",
  NOTHING_TO_DO: "stale",
  NOT_FOUND: "stale",
  AGENT_RUNS_USED_UP: "plan",
  AGENT_NOT_ON_PLAN: "plan",
  ROLE: "role",
  SCOPE: "role",
  FORBIDDEN: "role",
};
export const MISS_OFFLINE = "That didn't go through. Check your connection and try again.";
/** Said once a newer preview replaced the one that was pressed: the new one needs its own yes. */
export const CHANGED_TEXT = "This change was updated since you pressed Approve. Look it over, then approve it again.";
export const NOTHING_TEXT = "There is nothing to change in this preview.";

/** Reads an error from the API (status, code, message) without needing the client class, so it is tested on its own. */
export function approveMiss(e: unknown, on: string | null): ApproveMiss {
  const x = (e && typeof e === "object" ? e : {}) as { status?: unknown; code?: unknown; message?: unknown };
  const status = typeof x.status === "number" ? x.status : 0;
  const code = typeof x.code === "string" ? x.code : "";
  const text = status && typeof x.message === "string" && x.message.trim() ? x.message : MISS_OFFLINE;
  return { kind: MISS[code] ?? (status === 402 ? "plan" : status === 403 ? "role" : "retry"), text, on };
}

/** The miss that still belongs to what is on screen; one from an older preview or version is dropped. */
export const missFor = (m: ApproveMiss | null, on: string | null): ApproveMiss | null => (m && m.on === on ? m : null);
/** True when the thing on screen moved on since a refusal (a newer preview): the card asks for a fresh look. */
export const missMoved = (m: ApproveMiss | null, on: string | null): boolean => !!m && m.on !== on && m.kind !== "confirm" && m.kind !== "retry";

/**
 * An agent Approve button's state, through the same engine as Create's Publish (lib/client/validation-core):
 * running: processing. Plan or role: locked with the reason. Pressed on something that moved on, or nothing left to
 * change: neutral with why. A change that can't be undone: amber "Review & approve", which opens the one more yes.
 * Fields the person must fill (an edited reply left empty): "Fix 1 issue", which takes them to the field.
 */
export function approveView(o: { busy: boolean; pending: number | null; risk?: string | null; miss: ApproveMiss | null; issues?: readonly Issue[] }): ActionView {
  const m = o.miss;
  const review = o.risk === "high" ? [makeIssue({ area: "review", kind: "confirm_needed", severity: "approval", message: "This one can't be undone from here. Look it over, then start it." })] : [];
  return actionState({
    issues: [...(o.issues ?? []), ...review],
    busy: o.busy,
    locked: m && (m.kind === "plan" || m.kind === "role") ? m.text : null,
    failed: m?.kind === "retry" ? m.text : null,
    incomplete: m?.kind === "stale" ? m.text : o.pending === 0 ? NOTHING_TEXT : null,
  });
}

/** Edited fields of an agent request that must not go out empty, one blocking issue each, keyed by the field's path. */
export function emptyFieldIssues(fields: readonly { path: readonly (string | number)[]; label: string }[], values: readonly string[]): Issue[] {
  return fields.flatMap((f, i) => ((values[i] ?? "").trim() ? [] : [makeIssue({ area: "caption", kind: `empty:${f.path.join(".")}`, field: f.path.join("."), severity: "blocking", message: `${f.label} is empty. Write it, or press Cancel to keep the original.` })]));
}

export function undoLabel(picked: string[], all: string[]): string {
  if (!picked.length || picked.length >= all.length) return "Undo all";
  return `Undo on ${picked.length === 1 ? "1 platform" : `${picked.length} platforms`}`;
}

/**
 * The part of a long text where the change is: both sides cut around the first character that differs, so words
 * added at the end of a long caption are shown and never cut off.
 */
export function excerpt(before: string, after: string, max = 240, lead = 60): { before: string; after: string } {
  if (before.length <= max && after.length <= max) return { before, after };
  const min = Math.min(before.length, after.length);
  let p = 0;
  while (p < min && before[p] === after[p]) p++;
  let start = Math.max(0, Math.min(p - lead, Math.max(before.length, after.length) - max));
  // Never start in the middle of an emoji (a pair of code units).
  const low = (t: string) => start > 0 && start < t.length && t.charCodeAt(start) >= 0xdc00 && t.charCodeAt(start) <= 0xdfff;
  if (low(before) || low(after)) start -= 1;
  const cut = (t: string) => {
    if (!t) return t;
    const from = Math.min(start, Math.max(0, t.length - 1));
    const body = t.slice(from, from + max);
    return `${from > 0 ? "…" : ""}${body}${from + max < t.length ? "…" : ""}`;
  };
  return { before: cut(before), after: cut(after) };
}


/* ---------- R1588: a spread over days ---------- */

export type PlanRow = { key: string; label: string; value: string };

/** The compact plan on the card: what was found, the clashes now, what moves, the new dates, rhythm, time, accounts. */
export function planRows(s: ScheduleSummary): PlanRow[] {
  const rows: PlanRow[] = [
    { key: "found", label: "Found", value: s.destinations > s.total ? `${s.total} (${s.destinations} destinations)` : String(s.total) },
    { key: "conflicts", label: "Days over the rhythm now", value: String(s.conflictDays) },
    { key: "moving", label: "Moving", value: String(s.moving) },
  ];
  if (s.range) rows.push({ key: "range", label: "New dates", value: s.range });
  rows.push({ key: "frequency", label: "Rhythm", value: s.frequency ? s.frequency.charAt(0).toUpperCase() + s.frequency.slice(1) : "One a day" });
  rows.push({ key: "time", label: "Time", value: `${s.time ?? "Each keeps its time"}${s.tz ? ` (${s.tz})` : ""}${s.timeSource === "saved" ? ", your saved time" : ""}` });
  if (s.accounts.length) rows.push({ key: "accounts", label: "Accounts", value: s.accounts.join(", ") });
  if (s.blocked) rows.push({ key: "blocked", label: "Blocked", value: String(s.blocked) });
  if (s.noSlot) rows.push({ key: "noSlot", label: "No free day", value: String(s.noSlot) });
  return rows;
}

/** The calendar read back after a spread, as separate counts. Never "no changes" while posts are blocked or still clash. */
export function verifyRows(v: ScheduleVerify): CountRow[] {
  const rows: CountRow[] = [
    { key: "rescheduled", label: "Rescheduled", value: v.rescheduled, tone: "ok" },
    { key: "already", label: "Already correct", value: v.already, tone: "idle" },
    { key: "blocked", label: "Blocked by permissions", value: v.blocked, tone: "warn" },
    { key: "failed", label: "Failed to update", value: v.failed, tone: "bad" },
    { key: "conflicts", label: "Still over the rhythm", value: v.remainingConflicts, tone: "warn" },
  ];
  return rows.filter((r) => r.value > 0 || r.key === "rescheduled" || r.key === "conflicts");
}

/** "Change frequency": each choice is said in the chat, where the plan in play is adjusted (never started over). */
export const FREQ_CHOICES: readonly { label: string; say: string }[] = [
  { label: "One a day", say: "One per day instead" },
  { label: "Two a day", say: "Two per day instead" },
  { label: "Every other day", say: "Every other day instead" },
  { label: "Three a week", say: "Three per week instead" },
  { label: "Weekdays only", say: "Weekdays only instead" },
  { label: "Weekends only", say: "Weekends only instead" },
];
/** Shown when the plan keeps to weekdays or weekends: lifts that rule and keeps the count. */
export const ANY_DAY_CHOICE = { label: "Any day of the week", say: "Any day of the week instead" } as const;

/** "Change time": a time from the picker ("20:00") as the words the chat reads ("At 8:00 PM instead"). Null when unreadable. */
export function timeSay(value: string): string | null {
  const m = value.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `At ${h % 12 || 12}:${String(min).padStart(2, "0")} ${h < 12 ? "AM" : "PM"} instead`;
}

/* ---------- R1595: router v2 cards (scheduled list, caption summary, account chips, diagnostics) ---------- */

/** The server's v2 payload on a task (TaskView.cards). Every part is optional: a card shows only what it was given. */
export type ScheduledCard = Pick<ScheduledPage, "rows" | "total" | "nextCursor" | "restricted" | "unlinked"> & { title?: string | null };
export type CaptionCounts = { inspected: number; missing: number; generated: number; preserved: number; blocked: number; failed: number };
export type CaptionCard = CaptionCounts & { operationId: string | null; canUndo: boolean; status?: OutcomeStatus; empty?: Empty | null };
export type DiagnosticsCard = {
  objective: Objective | null;
  accounts: ResolvedAccount[];
  filters: { platforms?: string[]; contentType?: string | null; statuses?: string[]; range?: DateRange | null };
  counts: Record<string, number>;
  correlationId: string | null;
  route?: { kind: string; source: string; confidence: number } | null;
};
export type TaskCards = { scheduled?: ScheduledCard | null; captions?: CaptionCard | null; resolution?: Resolution | null; diagnostics?: DiagnosticsCard | null };

/* ---------- R1628: account access, and the review of rewritten captions ---------- */

const ACCESS_WORD: Record<AccessAccount["state"], string> = {
  agent_denied: "Permission required",
  expired: "Needs reconnecting",
  not_connected: "Disconnected",
  missing_permission: "Missing permission",
  unsupported: "Not supported",
  unavailable: "Not available",
};
export type AccessRow = { id: string; platform: string; name: string; state: string; allow: boolean; fix: { label: string; href: string } | null };

/** The accounts of one request, and no others: which can be allowed here, and what fixes the rest. */
export function accessRows(n: Pick<AccessNeed, "accounts">): AccessRow[] {
  return n.accounts.map((a) => ({
    id: a.id,
    platform: a.platform,
    name: handleText(a.handle, a.platform),
    state: ACCESS_WORD[a.state],
    allow: a.state === "agent_denied",
    fix: a.state === "not_connected" ? { label: "Connect", href: "/accounts" } : a.state === "expired" || a.state === "missing_permission" ? { label: "Reconnect", href: reconnectHref(a.platform) } : null,
  }));
}
export const canAllow = (n: Pick<AccessNeed, "accounts" | "flag">): boolean => !!n.flag || n.accounts.some((a) => a.state === "agent_denied");

const FUTURE: Record<string, string> = { read: "post-viewing", edit_captions: "caption-editing", schedule: "scheduling", publish: "publishing", delete: "deleting", reply: "replying" };
/** With the agent's own switch off, "future" turns that switch on, which reaches every account the agent manages: said here. */
export const futureLabel = (n: Pick<AccessNeed, "op" | "flag">): string => `Allow future ${FUTURE[n.op] ?? "similar"} tasks${n.flag ? " on every account the agent manages" : ""}`;

const orList = (xs: readonly string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);
export const untouchedLine = (xs: readonly string[]): string | null => (xs.length ? `No changes to ${orList(xs)}.` : null);

/** True once an account the task waits for works again (reconnected in another tab, or on the way back from the platform). */
export function accessFixed(n: Pick<AccessNeed, "accounts"> | null | undefined, accounts: readonly Pick<AccountCapsView, "accountId" | "status" | "caps">[]): boolean {
  return (n?.accounts ?? []).some((a) => {
    if (a.state !== "expired" && a.state !== "not_connected" && a.state !== "missing_permission") return false;
    const now = accounts.find((x) => x.accountId === a.id);
    return !!now && now.status === "connected" && !Object.values(now.caps).some((c) => c.state === "reconnect" || (a.state === "missing_permission" && c.state === "permission_required"));
  });
}

/** How far the writing is, in posts, from the database's own counts. */
export function writingOf(c: Pick<OperationCounts, "posts" | "writing">): { done: number; total: number; pct: number } | null {
  if (c.posts < 1) return null;
  const done = Math.max(0, c.posts - (c.writing ?? 0));
  return { done, total: c.posts, pct: Math.round((done / c.posts) * 100) };
}

export const isEditableRow = (l: Pick<ChangeLine, "status">): boolean => l.status === "pending" || l.status === "flagged" || l.status === "deselected";
export const isRewrite = (op: Pick<OperationView, "kind"> | null | undefined): boolean => op?.kind === "rewrite_captions";
/** What a refusal belongs to: a preview whose words can be edited moves on with every edit, not only with a new operation. */
export const pressedOn = (t: Pick<TaskView, "id" | "operation">): string => (t.operation ? (isRewrite(t.operation) ? `${t.operation.id}:${t.operation.rev ?? ""}` : t.operation.id) : t.id);

export type ReviewGroup = { postId: string; title: string; thumb: string | null; lines: ChangeLine[]; editable: boolean; included: boolean };
/** One entry per post, its destinations under it, in the order the server listed them. */
export function reviewGroups(lines: readonly ChangeLine[]): ReviewGroup[] {
  const by = new Map<string, ChangeLine[]>();
  for (const l of lines) by.set(l.postId, [...(by.get(l.postId) ?? []), l]);
  return [...by].map(([postId, xs]) => {
    const open = xs.filter(isEditableRow);
    return { postId, title: xs[0]!.title || "Untitled post", thumb: xs.find((x) => x.thumb)?.thumb ?? null, lines: xs, editable: open.length > 0, included: open.some((x) => x.status !== "deselected") };
  });
}

/** An edit typed and not saved: approving would send the words from before it. */
export const unsavedIssues = (ids: readonly string[]): Issue[] => ids.map((id) => makeIssue({ area: "caption", kind: `unsaved:${id}`, field: id, severity: "blocking", message: "Save your edit or discard it first." }));

export const editHref = (postId: string): string => `/create?post=${encodeURIComponent(postId)}`;
export const reconnectHref = (platform: string, returnTo = "/agent"): string => `/api/accounts/${encodeURIComponent(platform)}/connect?returnTo=${encodeURIComponent(returnTo)}`;
/** A handle reads "@name"; a display name (it has spaces, or a Facebook Page or LinkedIn name) reads as it is. */
export const handleText = (h: string | null | undefined, platform?: string | null): string => {
  if (!h) return "No account linked";
  const bare = h.replace(/^@+/, "");
  return /\s/.test(bare) || platform === "facebook" || platform === "linkedin" ? bare : `@${bare}`;
};

/** Words, not colour, carry the state; tone only backs them up. */
const CAPTION_BADGE: Record<CaptionState, { label: string; tone: Tone }> = {
  ok: { label: "Caption ready", tone: "ok" },
  missing_null: { label: "No caption", tone: "warn" },
  empty: { label: "No caption", tone: "warn" },
  whitespace: { label: "No caption", tone: "warn" },
  placeholder_filename: { label: "File name as caption", tone: "warn" },
  placeholder_series: { label: "Only a series tag", tone: "warn" },
  placeholder_title: { label: "Same as the title", tone: "warn" },
  truncated: { label: "Caption cut short", tone: "warn" },
  generation_incomplete: { label: "Caption not finished", tone: "warn" },
  destination_missing: { label: "No caption for this platform", tone: "warn" },
};
export function captionBadge(c: Pick<CaptionInfo, "state" | "field">): { label: string; tone: Tone; missing: boolean } {
  const b = CAPTION_BADGE[c.state] ?? { label: c.state.replace(/_/g, " "), tone: "warn" as Tone };
  // YouTube's caption is its description (DECISIONS 8): say the word the creator sees there.
  const label = c.field === "description" ? b.label.replace(/^Caption/, "Description").replace(/caption/, "description") : b.label;
  return { label, tone: b.tone, missing: c.state !== "ok" };
}

export type ScheduledRowView = {
  key: string;
  postId: string;
  thumb: string | null;
  title: string;
  /** ISO; the card shows it with <When>, so the date and time are read on the viewer's clock, never the server's. */
  at: string;
  platform: string;
  platformLabel: string;
  account: string;
  caption: { label: string; tone: Tone; missing: boolean };
  editHref: string;
  editLabel: string;
};

export function scheduledRow(r: TargetRow, platformLabel: (p: string) => string): ScheduledRowView {
  const title = (r.title ?? "").trim() || "Untitled post";
  return {
    key: r.targetId,
    postId: r.postId,
    thumb: r.thumbnailUrl,
    title,
    at: r.scheduledAt,
    platform: r.platform,
    platformLabel: platformLabel(r.platform),
    account: handleText(r.handle, r.platform),
    caption: captionBadge(r.caption),
    editHref: editHref(r.postId),
    editLabel: `Edit ${title} on ${platformLabel(r.platform)}`,
  };
}

/** Rows sorted by time then id, as the service pages them; a later page never repeats a row already shown. */
export function mergePage(card: ScheduledCard, page: Pick<ScheduledPage, "rows" | "total" | "nextCursor"> & Partial<Pick<ScheduledPage, "restricted" | "unlinked">>): ScheduledCard {
  const seen = new Set(card.rows.map((r) => r.targetId));
  const rows = [...card.rows, ...page.rows.filter((r) => !seen.has(r.targetId))].sort((a, b) => (a.scheduledAt === b.scheduledAt ? (a.targetId < b.targetId ? -1 : 1) : a.scheduledAt < b.scheduledAt ? -1 : 1));
  return { ...card, rows, total: page.total, nextCursor: page.nextCursor, restricted: page.restricted ?? card.restricted, unlinked: page.unlinked ?? card.unlinked };
}

/** "Show more (30 of 57 shown)", or null when every row is on the card. */
export function showMoreLabel(card: Pick<ScheduledCard, "rows" | "total" | "nextCursor">): string | null {
  if (!card.nextCursor || card.rows.length >= card.total) return null;
  return `Show more (${card.rows.length} of ${card.total} shown)`;
}

export function scheduledCountLabel(card: Pick<ScheduledCard, "total">): string {
  return card.total === 1 ? "1 scheduled post" : `${card.total.toLocaleString("en-US")} scheduled posts`;
}

/** Posts on accounts the agent may not use are counted out loud, never dropped (DECISIONS 1). */
export function restrictedLines(card: Pick<ScheduledCard, "restricted" | "unlinked">): string[] {
  const out = card.restricted
    .filter((r) => r.count > 0)
    .map((r) => {
      const on = `${handleText(r.handle, r.platform)}${r.platform ? ` (${platformName(r.platform)})` : ""}`;
      return `${many(r.count, "more scheduled post")} ${r.count === 1 ? "is" : "are"} on ${on}, ${r.reason === "not_selected" ? "which isn't selected for this chat." : "which the agent isn't allowed to use yet."}`;
    });
  if (card.unlinked > 0) out.push(`${many(card.unlinked, "scheduled post")} ${card.unlinked === 1 ? "has" : "have"} no linked account, so ${card.unlinked === 1 ? "it isn't" : "they aren't"} listed.`);
  return out;
}

/** The empty card says which empty it is; "nothing to change" only after posts were inspected and none was held back. */
export { EMPTY_TEXT };

export function captionHeadline(c: CaptionCard): string {
  if (c.empty) return EMPTY_TEXT[c.empty];
  if (c.inspected === 0) return EMPTY_TEXT.no_posts;
  const held = c.blocked + c.failed;
  if (c.generated === 0 && c.missing === 0 && held === 0) return EMPTY_TEXT.all_captioned;
  const parts = [`Checked ${many(c.inspected, "post")}`];
  if (c.generated) parts.push(`wrote ${many(c.generated, "caption")}`);
  if (c.preserved) parts.push(`kept ${c.preserved} that already had one`);
  if (c.blocked) parts.push(`${c.blocked} blocked by access`);
  if (c.failed) parts.push(`${c.failed} failed`);
  return `${parts.join(", ")}.`;
}

/** The six numbers, always in this order and always shown, so a zero is read as a zero and not as "not checked". */
export function captionRows(c: CaptionCounts): CountRow[] {
  return [
    { key: "inspected", label: "Inspected", value: c.inspected, tone: "idle" },
    { key: "missing", label: "Missing a caption", value: c.missing, tone: c.missing ? "warn" : "idle" },
    { key: "generated", label: "Generated", value: c.generated, tone: c.generated ? "ok" : "idle" },
    { key: "preserved", label: "Kept as they were", value: c.preserved, tone: "idle" },
    { key: "blocked", label: "Blocked", value: c.blocked, tone: c.blocked ? "warn" : "idle" },
    { key: "failed", label: "Failed", value: c.failed, tone: c.failed ? "bad" : "idle" },
  ];
}

export type CardAction = { id: "view" | "calendar" | "undo"; label: string; href?: string };
export function captionActions(c: CaptionCard): CardAction[] {
  const out: CardAction[] = [];
  if (c.generated > 0 && c.operationId) out.push({ id: "view", label: "View captions" });
  out.push({ id: "calendar", label: "Open Calendar", href: "/calendar" });
  if (c.canUndo && c.generated > 0 && c.operationId) out.push({ id: "undo", label: "Undo" });
  return out;
}

export type AccountChip = { key: string; action: AccountAction; label: string; text: string; href: string | null; accountId: string; platform: string };
const ACTION_OF: Record<AccountState, AccountAction | null> = { ready: null, not_connected: "connect", needs_reconnect: "reconnect", not_selected: "select_account", agent_denied: "grant_access", missing_permission: "grant_access" };
const ACTION_LABEL: Record<AccountAction, string> = { grant_access: "Grant Access", select_account: "Select Account", reconnect: "Reconnect", connect: "Connect account" };

/** One chip for an account the agent can't use as it is. null when it is ready. Never says "disconnected" unless the account is. */
export function accountChip(a: ResolvedAccount, platformLabel: (p: string) => string): AccountChip | null {
  const action = a.action ?? ACTION_OF[a.state];
  if (!action || a.state === "ready") return null;
  const who = `${handleText(a.handle, a.platform)} on ${platformLabel(a.platform)}`;
  const text =
    a.state === "not_connected" ? `${who} isn't connected to Outlly.`
    : a.state === "needs_reconnect" ? `${who} needs to be connected again before the agent can use it.`
    : a.state === "missing_permission" ? `${who} is connected, but the agent is missing ${a.missing?.length ? a.missing.map((m) => m.replace(/_/g, " ")).join(", ") : "a permission"} on it.`
    : action === "select_account" ? `${who} is connected, but it isn't selected for this chat.`
    : `${who} is connected, but the agent isn't allowed to use it yet.`;
  const href = action === "reconnect" ? reconnectHref(a.platform) : action === "connect" ? "/accounts" : null;
  return { key: `${a.id}:${action}`, action, label: ACTION_LABEL[action], text, href, accountId: a.id, platform: a.platform };
}

export type ResolutionView = { notes: string[]; chips: AccountChip[]; choices: { id: string; label: string; say: string }[] };

/** What the card says about the accounts: a typo match, a choice between accounts, and one chip per account needing a step. */
export function resolutionView(r: Resolution | null | undefined, platformLabel: (p: string) => string): ResolutionView {
  if (!r) return { notes: [], chips: [], choices: [] };
  const notes: string[] = [];
  for (const a of r.accounts) if (a.matchedFrom) notes.push(`Showing ${handleText(a.handle, a.platform)} (closest match to '${a.matchedFrom}').`);
  const choices = r.status === "ambiguous" ? (r.candidates ?? []).map((a) => ({ id: a.id, label: `${handleText(a.handle, a.platform)} on ${platformLabel(a.platform)}`, say: `On ${handleText(a.handle, a.platform)}` })) : [];
  if (r.status === "ambiguous" && choices.length) notes.push("More than one account matches. Which one did you mean?");
  if (r.status === "unresolved") {
    const near = (r.candidates ?? []).map((a) => handleText(a.handle, a.platform));
    notes.push(near.length ? `I couldn't find that account. Closest: ${near.join(", ")}.` : EMPTY_TEXT.account_unresolved);
  }
  const seen = new Set<string>();
  const chips: AccountChip[] = [];
  for (const a of [...r.accounts, ...(r.restricted ?? [])]) {
    const c = accountChip(a, platformLabel);
    if (c && !seen.has(c.key)) (seen.add(c.key), chips.push(c));
  }
  return { notes, chips, choices };
}

const STATE_WORD: Record<AccountState, string> = { ready: "Ready", not_connected: "Not connected", needs_reconnect: "Needs reconnect", not_selected: "Not selected for this chat", agent_denied: "Permission required", missing_permission: "Missing permission" };
export const accountStateWord = (s: AccountState): string => STATE_WORD[s] ?? s;

/** The collapsible diagnostics, as label/value pairs. Ids and counts only: never a caption. */
/** R1595: a range end as the creator reads it. The panel passes the viewer's own zone; without one it is labelled UTC, never a bare ISO string. */
export const utcWhen = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toLocaleString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} UTC`;
};

export function diagnosticsRows(d: DiagnosticsCard, platformLabel: (p: string) => string, when: (iso: string) => string = utcWhen): PlanRow[] {
  const rows: PlanRow[] = [{ key: "objective", label: "Objective", value: d.objective ? d.objective.replace(/_/g, " ") : "None yet" }];
  if (d.route) rows.push({ key: "route", label: "Understood as", value: `${d.route.kind} by ${d.route.source} (${Math.round(d.route.confidence * 100)}%)` });
  rows.push({ key: "accounts", label: "Accounts", value: d.accounts.length ? d.accounts.map((a) => `${handleText(a.handle, a.platform)} (${platformLabel(a.platform)}): ${accountStateWord(a.state)}`).join("; ") : "None" });
  const f = d.filters;
  const filters = [
    f.platforms?.length ? `platforms ${f.platforms.map(platformLabel).join(", ")}` : null,
    f.contentType ? `type ${f.contentType}` : null,
    f.statuses?.length ? `status ${f.statuses.join(", ")}` : null,
    f.range && (f.range.from || f.range.to) ? `from ${f.range.from ? when(f.range.from) : "now"} to ${f.range.to ? when(f.range.to) : "any time"}` : "all upcoming",
  ].filter(Boolean);
  rows.push({ key: "filters", label: "Filters", value: filters.join("; ") });
  const counts = Object.entries(d.counts).filter(([, v]) => Number.isFinite(v));
  if (counts.length) rows.push({ key: "counts", label: "Counts", value: counts.map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ") });
  rows.push({ key: "correlation", label: "Correlation id", value: d.correlationId ?? "None" });
  return rows;
}
