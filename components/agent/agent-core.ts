/**
 * R1410: pure rules behind the /agent page (polling, chips, approval previews, status words), unit-tested without a
 * browser. Client-safe: types and pure state-core helpers only.
 */
import { isRunActive, isRunFinal, RUN_LABEL } from "@/lib/agent/state-core";
import type { Platform } from "@/lib/domain";
import type { ApprovalKind, InboxStatus, KnowledgeKind, Outcome, ReplyMode, Risk, RunStatus, StepStatus } from "@/lib/agent/types";
import type { AccessView, AccountCapsView, ApprovalView, Capability, CapabilityState, RunView, SettingsView } from "@/lib/agent/views";

export const POLL_MS = 3_000;

/** The open tab polls (and nudges the engine) only while the run is working and the tab can be seen. */
export function shouldPoll(status: RunStatus | null | undefined, visible: boolean): boolean {
  return !!status && visible && isRunActive(status);
}

/** Routes answer either with the object itself or wrapped under a key ({ run }, { settings }); both are read. */
export function unwrap<T>(r: unknown, key: string): T {
  if (r && typeof r === "object" && key in (r as Record<string, unknown>)) return (r as Record<string, unknown>)[key] as T;
  return r as T;
}

/** A run in the answer of any run action, or null when the answer carries none. */
export function runOf(r: unknown): RunView | null {
  const v = unwrap<RunView | null>(r, "run");
  return v && typeof v === "object" && typeof v.id === "string" && Array.isArray(v.steps) ? v : null;
}

/** One key per send, so a double tap or a retry after a lost answer creates one run. */
export function newClientKey(rand: () => string = () => Math.random().toString(36).slice(2, 10), now = Date.now()) {
  return `ui-${now.toString(36)}-${rand()}`;
}

export type Tone = "ok" | "busy" | "warn" | "bad" | "idle";

export const STEP_TONE: Record<StepStatus, Tone> = {
  pending: "idle",
  ready: "idle",
  running: "busy",
  done: "ok",
  failed: "bad",
  skipped: "idle",
  cancelled: "idle",
  waiting: "busy",
  waiting_approval: "warn",
  blocked: "bad",
};

export const RUN_TONE: Record<RunStatus, Tone> = {
  draft: "idle",
  planning: "busy",
  awaiting_info: "warn",
  awaiting_approval: "warn",
  queued: "busy",
  running: "busy",
  paused: "idle",
  partial: "warn",
  completed: "ok",
  failed: "bad",
  cancelled: "idle",
};

/** The dot next to a status word. The word is always shown too: colour never carries the meaning alone. */
export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-success",
  busy: "bg-accent motion-safe:animate-pulse",
  warn: "bg-warning",
  bad: "bg-destructive",
  idle: "bg-muted-foreground",
};

export const canRetryStep = (s: StepStatus) => s === "failed" || s === "blocked";
export const canPause = (s: RunStatus) => ["planning", "queued", "running", "awaiting_approval", "awaiting_info"].includes(s);
export const canResume = (s: RunStatus) => s === "paused";
export const canCancel = (s: RunStatus) => !["completed", "failed", "cancelled", "partial"].includes(s);

export type AgentPill = { label: string; tone: Tone };

/** The header's one status word. */
export function agentPill(o: { settings: Pick<SettingsView, "enabled" | "stoppedAt">; access: Pick<AccessView, "ok" | "code">; run: Pick<RunView, "status"> | null }): AgentPill {
  if (o.settings.stoppedAt || o.access.code === "stopped") return { label: "Stopped", tone: "bad" };
  if (!o.access.ok) {
    const label = o.access.code === "not_on_plan" ? "Not on your plan" : o.access.code === "runs_used_up" ? "Tasks used up" : o.access.code === "suspended" ? "Account on hold" : o.access.code === "admin_off" ? "Paused by Outlly" : "Off";
    return { label, tone: o.access.code === "runs_used_up" ? "warn" : "idle" };
  }
  if (!o.settings.enabled) return { label: "Off", tone: "idle" };
  if (o.run) return { label: RUN_LABEL[o.run.status], tone: RUN_TONE[o.run.status] };
  return { label: "Ready", tone: "ok" };
}

/** Locked = the page shows what the agent does and how to get it, never demo data. Runs used up still lets them look. */
export const isLocked = (a: Pick<AccessView, "ok" | "code" | "aiOn">) => a.code === "not_on_plan" || (!a.aiOn && a.code !== "stopped");

const CHIP_ORDER: CapabilityState[] = ["reconnect", "out_of_credits", "permission_required", "not_on_plan", "blocked_by_settings", "unavailable"];
const CAP_ORDER: Capability[] = ["publish_video", "publish_image", "publish_text", "schedule", "reply_comments", "reply_dms", "read_comments", "read_dms", "analytics"];

/**
 * An account chip in the composer. Usable when the agent can do at least one thing there; otherwise it is disabled
 * and says why, the most fixable reason first (reconnect before "the platform does not offer it").
 */
export function accountChip(a: Pick<AccountCapsView, "caps" | "status" | "practice">): { disabled: boolean; hint: string | null } {
  const cells = CAP_ORDER.map((c) => a.caps[c]).filter(Boolean);
  const on = cells.filter((c) => c.state === "enabled");
  if (a.status === "needs_reconnect" || a.status === "disconnected") {
    const r = cells.find((c) => c.state === "reconnect");
    return { disabled: true, hint: r?.reason ?? "Reconnect this account first." };
  }
  if (on.length) {
    const credits = cells.find((c) => c.state === "out_of_credits");
    return { disabled: false, hint: credits ? credits.reason : null };
  }
  for (const st of CHIP_ORDER) {
    const c = cells.find((x) => x.state === st);
    if (c) return { disabled: true, hint: c.reason };
  }
  return { disabled: true, hint: "The agent can't act on this account yet." };
}

export const CAP_LABEL: Record<Capability, string> = {
  publish_video: "Videos",
  publish_image: "Photos",
  publish_text: "Text posts",
  schedule: "Scheduling",
  read_comments: "Read comments",
  reply_comments: "Comment replies",
  read_dms: "Read DMs",
  reply_dms: "DM replies",
  analytics: "Analytics",
};

export const EXAMPLES = [
  "Write captions for this video and schedule it for tomorrow at 7 pm",
  "Post this to Instagram and YouTube, then watch the comments for a day",
  "Draft replies to new comments on my last post",
  "Which of my last posts did best, and why?",
];

export const MODE_COPY: Record<ReplyMode, { label: string; line: string }> = {
  suggest: { label: "Suggest", line: "The agent drafts. You send everything yourself." },
  approval: { label: "Approval", line: "The agent prepares each action and waits for your yes." },
  autopilot: { label: "Autopilot", line: "Simple low-risk replies with a verified answer go out on their own. Everything else waits for you." },
};

export const RISK_LABEL: Record<Risk, string> = { low: "Low risk", medium: "Medium risk", high: "High risk" };
export const RISK_TONE: Record<Risk, Tone> = { low: "ok", medium: "warn", high: "bad" };

export const KIND_LABEL: Record<ApprovalKind, string> = {
  publish: "Publish",
  schedule: "Schedule",
  caption: "Caption",
  clip: "Clip",
  comment_reply: "Comment reply",
  dm_reply: "DM reply",
  escalation: "Needs you",
  decision: "Decision",
};

export const INBOX_TABS: { id: InboxStatus; label: string }[] = [
  { id: "new", label: "New" },
  { id: "drafted", label: "Drafted" },
  { id: "awaiting_approval", label: "Awaiting approval" },
  { id: "escalated", label: "Escalated" },
  { id: "replied", label: "Replied" },
];

export const KNOWLEDGE_LABEL: Record<KnowledgeKind, string> = {
  faq: "FAQ",
  fact: "Fact",
  product: "Product",
  price: "Price",
  policy: "Policy",
  hours: "Hours",
  prohibited: "Never say",
  template: "Template",
  avoid: "Avoid",
  escalation: "Send to me",
  greeting: "Greeting",
  signoff: "Sign-off",
};

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** An approval past its expiry can no longer be decided, whatever its stored status says. */
export function approvalState(a: Pick<ApprovalView, "status" | "expiresAt">, now: number): "open" | "expired" | "closed" {
  if (a.status === "expired") return "expired";
  if (a.status !== "pending") return "closed";
  if (a.expiresAt && Date.parse(a.expiresAt) <= now) return "expired";
  return "open";
}

const HUMAN: Record<string, string> = {
  caption: "Caption",
  title: "Title",
  text: "Text",
  description: "Description",
  hashtags: "Hashtags",
  when: "When",
  scheduledAt: "When",
  mediaIds: "Media",
  platform: "Platform",
  accountId: "Account",
  commentId: "Comment",
  firstComment: "First comment",
};

const humanKey = (k: string) => HUMAN[k] ?? k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const PLATFORM_NAME: Record<Platform, string> = { instagram: "Instagram", youtube: "YouTube", x: "X", tiktok: "TikTok", threads: "Threads", facebook: "Facebook", linkedin: "LinkedIn", bluesky: "Bluesky", telegram: "Telegram" };
export const platformName = (p: string | null | undefined) => (p && p in PLATFORM_NAME ? PLATFORM_NAME[p as Platform] : p ?? "");

export type PreviewRow = { label: string; value: string; kind?: "datetime" };

const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const DATE_KEYS = new Set(["when", "at", "scheduledAt"]);
const MODE_PHRASE: Record<string, string> = { schedule: "Schedule for later", now: "Publish now", draft: "Save as draft" };

/** One payload value in words; a date-time stays ISO and is marked, so the browser shows it in the viewer's own time. */
function valueRow(k: string, label: string, v: string | number | boolean | bigint | symbol): PreviewRow {
  if (typeof v === "boolean") return { label, value: v ? "Yes" : "No" };
  const s = String(v);
  if (typeof v === "string" && (ISO_DATETIME.test(s) || DATE_KEYS.has(k)) && !Number.isNaN(Date.parse(s))) return { label, value: s, kind: "datetime" };
  if (k === "mode" && s in MODE_PHRASE) return { label, value: MODE_PHRASE[s]! };
  if (k === "format" && s) return { label, value: s.charAt(0).toUpperCase() + s.slice(1) };
  return { label, value: s };
}

/**
 * The exact action an approval covers, as label and value rows. Nothing is hidden or reworded: every field of the
 * payload appears (ids as counts), so what the creator reads is what gets sent.
 */
export function previewRows(payload: unknown, prefix = "", depth = 0): PreviewRow[] {
  if (payload === null || payload === undefined) return [];
  if (typeof payload !== "object") return [valueRow("", prefix || "Value", payload as string)];
  if (Array.isArray(payload)) {
    if (payload.every((x) => typeof x !== "object" || x === null)) return [{ label: prefix || "Items", value: payload.map(String).join(", ") }];
    return payload.flatMap((x, i) => {
      const p = x && typeof x === "object" && "platform" in x ? platformName(String((x as { platform: unknown }).platform)) : `${prefix || "Item"} ${i + 1}`;
      return depth >= 3 ? [{ label: p, value: JSON.stringify(x) }] : previewRows(x, p, depth + 1);
    });
  }
  const rows: PreviewRow[] = [];
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (v === null || v === undefined || v === "") continue;
    const label = prefix ? `${prefix} · ${humanKey(k)}` : humanKey(k);
    if (k === "mediaIds" && Array.isArray(v)) rows.push({ label, value: `${v.length} ${v.length === 1 ? "file" : "files"}` });
    else if (k === "platform" && typeof v === "string") rows.push({ label, value: platformName(v) });
    else if (/Id$/.test(k) && typeof v === "string") continue;
    else if (Array.isArray(v) && v.every((x) => typeof x === "string") && k === "hashtags") rows.push({ label, value: v.map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ") });
    else if (typeof v === "object") rows.push(...(depth >= 3 ? [{ label, value: JSON.stringify(v) }] : previewRows(v, label, depth + 1)));
    else rows.push(valueRow(k, label, v as string));
  }
  return rows;
}

const EDITABLE = new Set(["caption", "title", "text", "description", "firstComment"]);
export type EditField = { path: (string | number)[]; label: string; value: string };

/** The words in a payload a creator may change before approving (captions, titles, reply text). */
export function editableFields(payload: unknown, path: (string | number)[] = [], label = ""): EditField[] {
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload)) {
    return payload.flatMap((x, i) => {
      const l = x && typeof x === "object" && "platform" in x ? platformName(String((x as { platform: unknown }).platform)) : `${label || "Item"} ${i + 1}`;
      return editableFields(x, [...path, i], l);
    });
  }
  const out: EditField[] = [];
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (typeof v === "string" && EDITABLE.has(k)) out.push({ path: [...path, k], label: label ? `${label} · ${humanKey(k)}` : humanKey(k), value: v });
    else if (v && typeof v === "object") out.push(...editableFields(v, [...path, k], label ? `${label} · ${humanKey(k)}` : label));
  }
  return out;
}

/** The payload with the edited words put back at their paths; everything else stays exactly as it was. */
export function applyEdits<T>(payload: T, edits: { path: (string | number)[]; value: string }[]): T {
  const copy = structuredClone(payload) as unknown;
  for (const e of edits) {
    let node = copy as Record<string | number, unknown>;
    for (const k of e.path.slice(0, -1)) node = node?.[k] as Record<string | number, unknown>;
    const last = e.path[e.path.length - 1];
    if (node && typeof node === "object" && last !== undefined) node[last] = e.value;
  }
  return copy as T;
}

/** The incoming comment or message an approval answers, when the context carries it. */
export function originalText(context: unknown): { text: string; author: string | null } | null {
  if (!context || typeof context !== "object") return null;
  const c = context as Record<string, unknown>;
  const inner = (c.comment ?? c.message ?? c.original) as Record<string, unknown> | string | undefined;
  if (typeof inner === "string") return { text: inner, author: typeof c.author === "string" ? c.author : null };
  if (inner && typeof inner === "object" && typeof inner.text === "string") return { text: inner.text, author: typeof inner.author === "string" ? inner.author : null };
  if (typeof c.text === "string") return { text: c.text, author: typeof c.author === "string" ? c.author : null };
  return null;
}

/** "3 of 10" usage words; a 0 limit is shown as not included rather than as a full bar. */
export function usageLine(used: number, limit: number): string {
  if (limit <= 0) return "Not on your plan";
  return `${used} of ${limit}`;
}
/**
 * A reply whose last send could not be confirmed may already be on the platform. Sending again needs an explicit
 * yes, and only after the send failed: any other unconfirmed status may still be in flight, so the server refuses
 * every resend (409 UNCONFIRMED) and the creator can only resolve it.
 */
export function resendPlan(it: { unconfirmed?: boolean | null; platform: string; status: string }): { warn: string | null; sendLabel: string; confirm: boolean; canSend: boolean } {
  if (!it.unconfirmed) return { warn: null, sendLabel: "Send reply", confirm: false, canSend: true };
  if (it.status !== "failed") return { warn: "An earlier send may still be going through. Check the platform, then resolve this.", sendLabel: "Send again", confirm: false, canSend: false };
  return { warn: `We couldn't confirm your last reply reached ${platformName(it.platform)}. Check the post there before you send again.`, sendLabel: "Send again", confirm: true, canSend: true };
}
/** A ?run= value from a notification link, or null when it cannot be a run id (then the page shows its active run). */
export function linkedRunId(v: string | string[] | null | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(s) ? s : null;
}

/**
 * Which run the card shows after /api/agent/home answers. A run the creator opened (a link or a tap on Recent runs) stays
 * until they open another or send a new instruction; otherwise a finished run gives way to the newest working one.
 */
export function shownRun<R extends { id: string; status: RunStatus }>(current: R | null, active: R | null, pinnedId: string | null): R | null {
  if (!active) return current;
  if (!current || current.id === active.id) return active;
  if (pinnedId && current.id === pinnedId) return current;
  return isRunFinal(current.status) ? active : current;
}

export const isUnconfirmedAnswer = (e: unknown) => !!e && typeof e === "object" && (e as { status?: unknown }).status === 409 && (e as { code?: unknown }).code === "UNCONFIRMED";

export const usagePct = (used: number, limit: number) => (limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0);

/** The settings fields that changed, so a PATCH never resets what the creator did not touch. */
export function settingsPatch(before: SettingsView, after: SettingsView): Partial<Pick<SettingsView, "replyMode" | "permissions" | "hours" | "maxActionsDay" | "maxRepliesDay" | "enabled">> {
  const out: Record<string, unknown> = {};
  for (const k of ["enabled", "replyMode", "permissions", "hours", "maxActionsDay", "maxRepliesDay"] as const) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = after[k];
  }
  return out;
}

/** "HH:MM" inside a day. */
export const validClock = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** Plain words for an error code the agent routes send that has its own upgrade answer. */
export const UPGRADE_CODES = new Set(["AGENT_NOT_ON_PLAN", "AGENT_RUNS_USED_UP"]);

/**
 * The small note under a step's title: what its tool last reported. Once the step ended another way (done, turned
 * down, expired, cancelled) that report is old news and would contradict the status beside it ("Skipped" next to
 * "Needs your approval"), so nothing is shown; the step's own message says what happened.
 */
export function outcomeNote(status: StepStatus, outcome: Outcome | null | undefined): Outcome | null {
  if (!outcome || outcome === "ok") return null;
  if (status === "done" || status === "skipped" || status === "cancelled") return null;
  return outcome;
}
