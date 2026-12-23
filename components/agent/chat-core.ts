/**
 * R1572: the rules behind the conversational Agent workspace, with no React in them (tests read these directly).
 * Availability and automation as two separate things, when the composer is really blocked, the panels, how messages
 * group and when a time is worth showing, when a run is only a question, live progress from the task's own status
 * and counts, the account scope, drafts and the welcome actions.
 */
import { isRunFinal } from "@/lib/agent/state-core";
import type { AccessView, AccountCapsView, MessageView, RunListItem, SettingsView, TaskView } from "@/lib/agent/views";
import { fmtHandle } from "@/lib/handle";
import { accountChip, asksForAccounts, platformName, type QuickAction, type Tone } from "./agent-core";
import type { Suggestion } from "./workspace-core";

/* ------------------------------------------------------------------ availability vs automation */

export type Availability = { label: string; tone: Tone };
export type Automation = { state: "on" | "paused" | "off"; label: string; tone: Tone; line: string };

/**
 * Whether the agent can talk to you. Pausing automation does not take it away: a paused or switched-off agent still
 * answers, reads and prepares changes. Only a suspended account or the admin switch makes it unavailable.
 */
export function availability(access: Pick<AccessView, "code">, working: boolean): Availability {
  if (access.code === "suspended" || access.code === "admin_off" || access.code === "not_on_plan") return { label: "Unavailable", tone: "idle" };
  return working ? { label: "Working", tone: "busy" } : { label: "Available", tone: "ok" };
}

/** Whether changes run: on, paused (the workspace Pause), or off (the switch in Settings). */
export function automation(settings: Pick<SettingsView, "enabled" | "stoppedAt" | "stopReason">, access: Pick<AccessView, "code">): Automation {
  if (settings.stoppedAt || access.code === "stopped") return { state: "paused", label: "Automation paused", tone: "idle", line: settings.stopReason ? `Paused: ${settings.stopReason}.` : "Nothing runs, posts or replies until you activate it. You can still chat and prepare changes." };
  if (!settings.enabled || access.code === "disabled") return { state: "off", label: "Automation off", tone: "idle", line: "The agent is off in Settings. You can still chat and prepare changes." };
  return { state: "on", label: "Automation on", tone: "ok", line: "Approved changes run, and replies go out as your settings allow." };
}

/** What only blocks the composer for real; a paused or switched-off agent, or a used-up allowance, never does. */
export function composerBlock(access: Pick<AccessView, "ok" | "code" | "reason">, archived: boolean): string | null {
  if (archived) return "This chat is archived. Bring it back from Archived to continue it, or start a new chat.";
  if (access.ok || access.code === "stopped" || access.code === "disabled" || access.code === "runs_used_up") return null;
  return access.reason ?? "The agent can't take instructions right now.";
}

/** The one short line the composer shows when automation will hold what is asked. */
export function composerNote(auto: Pick<Automation, "state">, access: Pick<AccessView, "code">): string | null {
  if (auto.state === "paused") return "Automation paused. Changes wait until you activate it.";
  if (auto.state === "off") return "Automation off. Changes wait until you turn it on.";
  if (access.code === "runs_used_up") return "This month's tasks are used up. Questions and lookups still work.";
  return null;
}

/* ------------------------------------------------------------------ panels */

/** history: the chat list is shown; side: the activity panel may open by itself when work starts; pin: it stays open. */
export type Panels = { history: boolean; side: boolean; pin: boolean };

export function readPanels2(raw: string | null | undefined): Panels {
  try {
    const p = JSON.parse(raw ?? "null") as Partial<Record<keyof Panels, unknown>> | null;
    if (p && typeof p === "object") return { history: p.history !== false, side: p.side !== false, pin: p.pin === true };
  } catch {
    /* a bad saved value keeps the defaults */
  }
  return { history: true, side: true, pin: false };
}

/**
 * The activity panel: pinned stays open; otherwise what the creator did by hand on this visit wins; otherwise it
 * opens while there is work to watch or decide (if they allow that) and folds away when the work is done.
 */
export function activityOpen(p: Pick<Panels, "side" | "pin">, active: boolean, hand: "open" | "closed" | null): boolean {
  if (p.pin) return true;
  if (hand) return hand === "open";
  return p.side && active;
}

/* ------------------------------------------------------------------ the message list */

export type MessageRow = { m: MessageView; first: boolean; last: boolean; divider: string | null };
const GROUP_MS = 5 * 60_000;
const BREAK_MS = 30 * 60_000;

/** "Today, 3:36 PM", "Yesterday, 9:02 AM", "Mon 22 Dec, 3:36 PM": a divider between turns that are far apart. */
export function dividerLabel(at: string, now: number): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const t = d.getTime();
  if (t >= day.getTime()) return `Today, ${time}`;
  if (t >= day.getTime() - 86_400_000) return `Yesterday, ${time}`;
  const date = d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() !== day.getFullYear() ? { year: "numeric" as const } : {}) });
  return `${date}, ${time}`;
}

/**
 * Consecutive messages from the same side within five minutes read as one group (one avatar, tighter spacing). A
 * gap of half an hour or more starts with a divider that says when; the very first message always has one.
 */
export function groupMessages(messages: MessageView[], now: number): MessageRow[] {
  return messages.map((m, i) => {
    const prev = messages[i - 1];
    const next = messages[i + 1];
    const gap = prev ? Date.parse(m.createdAt) - Date.parse(prev.createdAt) : Infinity;
    const gapNext = next ? Date.parse(next.createdAt) - Date.parse(m.createdAt) : Infinity;
    const divider = !prev || gap >= BREAK_MS ? dividerLabel(m.createdAt, now) || null : null;
    const same = (a?: MessageView) => !!a && (a.role === "user") === (m.role === "user");
    return { m, divider, first: !same(prev) || gap > GROUP_MS || !!divider, last: !same(next) || gapNext > GROUP_MS || gapNext >= BREAK_MS };
  });
}

/** Within this many pixels of the end the list counts as "at the latest" and follows new messages. */
export const NEAR_BOTTOM_PX = 96;
export const nearBottom = (el: { scrollTop: number; scrollHeight: number; clientHeight: number }) => el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;

/** After older messages are put on top, the scroll position that keeps the same message in view. */
export const keepOffset = (before: { scrollTop: number; scrollHeight: number }, afterHeight: number) => Math.max(0, afterHeight - before.scrollHeight + before.scrollTop);

/** Older messages merged in front of what is on screen: no message twice, oldest first. */
export function mergeOlder<T extends { id: string }>(older: T[], current: T[]): T[] {
  const have = new Set(current.map((m) => m.id));
  return [...older.filter((m) => !have.has(m.id)), ...current];
}

/**
 * The height that fills the screen under the page's own top bars and above its bottom room (the phone's tab bar,
 * the dock), so the page itself never scrolls.
 */
export function workspaceHeight(o: { viewport: number; top: number; bottomRoom: number; min?: number }): number {
  // R1574: the layout viewport with no keyboard open; an open one is lib/use-mobile-keyboard.ts and app/keyboard.css.
  return Math.max(o.min ?? 360, Math.round(o.viewport - o.top - o.bottomRoom));
}

/* ------------------------------------------------------------------ cards in the chat */

/** A run that only asks something and has no steps yet: a question in the chat, never an empty plan card. */
export const isClarification = (r: Pick<RunListItem, "status" | "stepsTotal">) => r.status === "awaiting_info" && r.stepsTotal === 0;

/** A run's card is drawn only when there is a plan to show: steps, or a failure to explain. Questions are messages. */
export const showRunCard = (r: Pick<RunListItem, "status" | "stepsTotal">) => !isClarification(r) && (r.stepsTotal > 0 || r.status === "failed" || (!isRunFinal(r.status) && r.status !== "planning"));

const DATE_Q = /\b(when|which (day|days|date|dates|week|weeks|month)|what (day|date|dates|week|time)|date range|time ?frame|period)\b/i;
export const DATE_REPLIES = ["Today", "This week", "Next week", "All upcoming posts"];

/** Quick answers for a question: date questions get the usual ranges; account questions are answered with the account chips. */
export function quickReplies(question: string | null | undefined): string[] {
  if (!question) return [];
  if (asksForAccounts(question)) return [];
  return DATE_Q.test(question) ? DATE_REPLIES : [];
}

export type Phase = { key: string; label: string; state: "done" | "active" | "waiting" | "failed" };

/**
 * Live progress for a change on posts, read only from what the server reports: the posts were found (the change
 * exists), each one is written (the database's own done count), then each is checked. No percentages are made up.
 */
export function phasesOf(t: Pick<TaskView, "status"> & { operation: Pick<NonNullable<TaskView["operation"]>, "status" | "counts" | "kind"> | null }): Phase[] {
  const op = t.operation;
  if (!op) return [];
  const c = op.counts;
  const verifying = t.status === "verifying" || op.status === "verifying";
  const finished = ["completed", "partial", "failed", "cancelled"].includes(op.status) || ["done", "completed", "partial", "failed", "cancelled"].includes(t.status);
  const writing = !finished && !verifying;
  const failed = finished && (op.status === "failed" || t.status === "failed");
  const what = op.kind.includes("caption") ? "captions" : "posts";
  return [
    { key: "find", label: `Found ${c.posts === 1 ? "1 post" : `${c.posts} posts`}`, state: "done" },
    { key: "check", label: c.already > 0 ? `Checked existing ${what}: ${c.already} already done` : `Checked existing ${what}`, state: "done" },
    { key: "write", label: c.total > 0 ? `Updating eligible posts: ${c.done} of ${c.total}` : "Updating eligible posts", state: writing ? "active" : failed && c.done === 0 ? "failed" : "done" },
    { key: "verify", label: "Verifying the changes", state: verifying ? "active" : finished ? (failed ? "failed" : "done") : "waiting" },
  ];
}

/* ------------------------------------------------------------------ account scope */

const norm = (s: string) => s.trim().toLowerCase().replace(/^@/, "");
export const scopeName = (a: Pick<AccountCapsView, "handle" | "displayName" | "platform">) => fmtHandle(a.handle) || a.displayName || platformName(a.platform);

type ScopeAccount = Pick<AccountCapsView, "accountId" | "handle" | "displayName" | "platform">;

/**
 * The accounts a change would touch that are outside the ones picked in the composer (none picked: no limit), by
 * account id, so the same handle on two platforms is told apart. A change stored before ids were recorded falls back
 * to comparing names.
 */
export function outsideScope(op: { accounts: string[]; accountIds?: string[] }, picked: ScopeAccount[], all: ScopeAccount[] = []): string[] {
  if (!picked.length) return [];
  if (op.accountIds?.length) {
    const mine = new Set(picked.map((a) => a.accountId));
    const names = op.accountIds.filter((id) => !mine.has(id)).map((id) => {
      const a = all.find((x) => x.accountId === id);
      return a ? `${scopeName(a)} on ${platformName(a.platform)}` : "an account you did not pick";
    });
    return [...new Set(names)];
  }
  const mine = new Set(picked.flatMap((a) => [a.handle, a.displayName, scopeName(a)].filter((x): x is string => !!x).map(norm)));
  return op.accounts.filter((x) => !mine.has(norm(x)));
}

export type ScopeLabel = { text: string; platforms: AccountCapsView["platform"][] };

/** What the account selector says: "All accounts", one account, "All Instagram", or "3 accounts". */
export function scopeLabel(accounts: Pick<AccountCapsView, "accountId" | "platform" | "handle" | "displayName" | "caps" | "status" | "practice">[], picked: string[]): ScopeLabel {
  const chosen = accounts.filter((a) => picked.includes(a.accountId));
  if (!chosen.length) return { text: "All accounts", platforms: [...new Set(accounts.map((a) => a.platform))] };
  const platforms = [...new Set(chosen.map((a) => a.platform))];
  if (chosen.length === 1) return { text: scopeName(chosen[0]!), platforms };
  if (platforms.length === 1) {
    const usable = accounts.filter((a) => a.platform === platforms[0] && !accountChip(a).disabled);
    if (usable.length === chosen.length) return { text: `All ${platformName(platforms[0]!)}`, platforms };
  }
  return { text: `${chosen.length} accounts`, platforms };
}

/** Pick or unpick every usable account on one platform. */
export function togglePlatform(accounts: Pick<AccountCapsView, "accountId" | "platform" | "caps" | "status" | "practice">[], picked: string[], platform: string): string[] {
  const ids = accounts.filter((a) => a.platform === platform && !accountChip(a).disabled).map((a) => a.accountId);
  const all = ids.length > 0 && ids.every((x) => picked.includes(x));
  return all ? picked.filter((x) => !ids.includes(x)) : [...new Set([...picked, ...ids])];
}

/* ------------------------------------------------------------------ drafts */

export const DRAFT_PREFIX = "outlly-agent-draft:";
export const draftKey = (conversationId: string | null) => `${DRAFT_PREFIX}${conversationId ?? "new"}`;
/** A saved draft, or "" for anything unreadable or too long. */
export const readDraft = (raw: string | null | undefined, max: number) => (typeof raw === "string" && raw.length <= max ? raw : "");

/* ------------------------------------------------------------------ welcome */

/**
 * The welcome grid: what this workspace can really do now (suggestions from real counts first, then the actions its
 * accounts and tools allow), no repeats, at most six, in a two-column grid.
 */
export function welcomeCards(suggested: Suggestion[], actions: QuickAction[], max = 6): { id: string; label: string; line: string; prompt: string }[] {
  const out: { id: string; label: string; line: string; prompt: string }[] = [];
  const seen = new Set<string>();
  const add = (c: { id: string; label: string; line: string; prompt: string }) => {
    const k = c.label.toLowerCase();
    if (seen.has(k) || seen.has(c.prompt.toLowerCase()) || out.length >= max) return;
    seen.add(k);
    seen.add(c.prompt.toLowerCase());
    out.push(c);
  };
  for (const s of suggested) add({ id: `s-${s.id}`, label: s.label, line: "From your workspace", prompt: s.prompt });
  for (const a of actions) add({ id: a.id, label: a.label, line: a.line, prompt: a.prompt });
  return out;
}

/** A short time for the chat list: "3:36 PM" today, "Yesterday", a weekday this week, else "22 Dec". */
export function shortWhen(at: string, now: number): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const t = d.getTime();
  if (t >= day.getTime()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (t >= day.getTime() - 86_400_000) return "Yesterday";
  if (t >= day.getTime() - 6 * 86_400_000) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** A chat's status is worth a word in the list only while it is going, waiting for you, or failed. */
export const listStatusShown = (s: string | null | undefined) => !!s && !["completed", "cancelled", "done", "draft"].includes(s);

/** The one line a finished change opens with, from its own counts: "5 captions updated", "3 of 5 posts updated, 2 failed". */
/**
 * R1574: `outcome` is the server's own word for how it ended (lib/agent/outcome-core.ts); blocked posts and posts
 * waiting for a decision are said as such, and "No changes required" only when nothing is held back.
 */
export function resultLine(op: { status: string; kind: string; outcome?: string | null; counts: { done: number; total: number; failed: number; skipped: number; blocked?: number; needsInput?: number } }): string | null {
  const c = op.counts;
  const what = (n: number) => (op.kind.includes("caption") ? (n === 1 ? "caption" : "captions") : n === 1 ? "post" : "posts");
  const blocked = c.blocked ?? 0;
  const deciding = c.needsInput ?? 0;
  const posts = (n: number) => `${n} ${n === 1 ? "post" : "posts"}`;
  const held = `${blocked > 0 ? `, ${blocked} blocked` : ""}${deciding > 0 ? `, ${deciding} waiting for your decision` : ""}`;
  if (op.outcome === "blocked") return `${posts(blocked)} blocked: permission needed`;
  if (op.outcome === "needs_input") return `${posts(deciding)} ${deciding === 1 ? "needs" : "need"} your decision`;
  if (op.outcome === "no_changes") return "No changes required";
  if (op.outcome === "not_changed") return `Nothing was changed${c.skipped > 0 ? `, ${c.skipped} skipped` : ""}${held}`;
  if (op.status === "completed") return c.done > 0 ? `${c.done} ${what(c.done)} updated${held}` : blocked || deciding ? `Nothing was changed${held}` : "No changes required";
  if (op.status === "partial") return `${c.done} of ${c.total} ${what(c.total)} updated${c.failed > 0 ? `, ${c.failed} failed` : ""}${c.skipped > 0 ? `, ${c.skipped} skipped` : ""}${held}`;
  if (op.status === "failed") return c.done > 0 ? `${c.done} of ${c.total} ${what(c.total)} updated before it stopped` : "Nothing was changed";
  if (op.status === "cancelled") return c.done > 0 ? `Stopped after ${c.done} ${what(c.done)}` : "Cancelled before anything changed";
  return null;
}
