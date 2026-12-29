/**
 * R1619: the one Needs attention list (spec 19) and the publishing progress bar (spec 20), pure and client-safe.
 * lib/posts/issues.ts reads the rows; this decides which become items, their order, their status word and actions,
 * so Home, the calendar and the tests all agree. Every action is something Outlly already does.
 */
import { PLATFORM_META, isPlatform } from "../domain";
import { ACCOUNT_STATE_COPY, accountState, type AccountState, type AccountStateSync } from "../account-state";
import { failureClass, fixActions, type FailClass, type FixAction } from "./failure-core";
import { PUBLISH_WORD, inFlight, targetState, type PublishState, type StateTarget } from "./lifecycle";
import { connectHref } from "../social/switch-help";

export const ISSUE_DAYS = 30;
export const ISSUE_MAX = 50;
const DAY = 86_400_000;

export type IssueTarget = StateTarget & {
  id: string;
  postId: string;
  platform: string;
  updatedAt: Date | string;
  accountId: string | null;
  handle: string | null;
  postTitle: string | null;
  /** The first words of the post (caption or story), when it has no title. */
  postText: string | null;
  postStatus: string;
  /** Day of the post's slot in the creator's timezone (YYYY-MM-DD), so Reschedule opens that calendar day. */
  postDay: string | null;
  /** Some destination of the post is live: a stop on one of them is the creator's choice, not a problem. */
  postWentLive: boolean;
};

export type IssueAccount = {
  id: string;
  platform: string;
  username: string | null;
  status: string;
  refreshError?: string | null;
  refreshErrorAt?: Date | string | null;
  updatedAt: Date | string;
  sync?: AccountStateSync;
};

export type IssueAction = { kind: FixAction; label: string; href?: string; post?: string };

export type Issue = {
  key: string;
  kind: "destination" | "account";
  targetId: string | null;
  postId: string | null;
  accountId: string | null;
  platform: string;
  handle: string | null;
  title: string;
  state: PublishState | AccountState;
  status: string;
  reason: string;
  failClass: FailClass | null;
  /** Nothing to do (a retry is already booked, or the platform paused itself): shown, never alarming. */
  info: boolean;
  retryAt: string | null;
  at: string;
  actions: IssueAction[];
};

export type IssueInput = {
  targets: IssueTarget[];
  accounts: IssueAccount[];
  now: number;
  /** Platforms switched off on Outlly for this studio (provider_restricted). */
  restricted?: readonly string[];
  /** Plain words for why a destination stopped (failureCopy in lib/retention/publishing-push.ts). */
  reason: (platform: string, code: string | null | undefined) => string;
};

const nameOf = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);
const iso = (d: Date | string) => new Date(d).toISOString();
const ms = (d: Date | string | null | undefined) => (d == null ? NaN : new Date(d).getTime());

/** The post's title, else its first words, else a neutral name. Never empty. */
export function issueTitle(title: string | null, text: string | null) {
  const t = title?.trim();
  if (t) return t.slice(0, 80);
  const words = (text ?? "").split(/\s+/).filter(Boolean);
  if (!words.length) return "Your post";
  const s = words.slice(0, 10).join(" ");
  return s.length > 80 ? `${s.slice(0, 79).trimEnd()}...` : words.length > 10 ? `${s}...` : s;
}

const ACTION_LABEL: Record<FixAction, string> = {
  reconnect: "Reconnect",
  fix_media: "Fix media",
  edit_caption: "Edit caption",
  retry: "Retry",
  reschedule: "Reschedule",
  details: "Details",
};

const reconnectHref = (platform: string, accountId: string | null) =>
  isPlatform(platform) ? connectHref(platform, accountId ? { intent: "reconnect", expect: accountId } : {}) : "/accounts";

/** A fix as something real: a link (composer, calendar, reconnect) or the retry route; Details reads the history. */
export function issueAction(kind: FixAction, t: Pick<IssueTarget, "id" | "postId" | "platform" | "accountId" | "postDay">): IssueAction {
  const label = ACTION_LABEL[kind];
  const edit = `/create?post=${encodeURIComponent(t.postId)}`;
  switch (kind) {
    case "reconnect":
      return { kind, label, href: reconnectHref(t.platform, t.accountId) };
    case "fix_media":
    case "edit_caption":
      return { kind, label, href: edit };
    case "retry":
      return { kind, label, post: `/api/targets/${encodeURIComponent(t.id)}/retry` };
    case "reschedule":
      // The calendar opens the post on its day, where "Pick a new time" lives; a post never booked has no day there.
      return { kind, label, href: t.postDay ? `/calendar?post=${encodeURIComponent(t.postId)}&day=${t.postDay}` : edit };
    case "details":
      return { kind, label };
  }
}

const ACCOUNT_ISSUES: AccountState[] = ["reconnect_required", "missing_permissions", "temporarily_unavailable", "provider_restricted"];

function targetIssue(t: IssueTarget, input: IssueInput): Issue | null {
  const state = targetState(t, t.postStatus);
  const base = {
    key: `t:${t.id}`,
    kind: "destination" as const,
    targetId: t.id,
    postId: t.postId,
    accountId: t.accountId,
    platform: t.platform,
    handle: t.handle,
    title: issueTitle(t.postTitle, t.postText),
    state,
    status: PUBLISH_WORD[state],
    at: iso(t.updatedAt),
  };
  if (state === "retry_scheduled") {
    return { ...base, reason: `${nameOf(t.platform)} didn't answer. Outlly tries again by itself.`, failClass: failureClass(t.errorCode), info: true, retryAt: iso(t.retryAt!), actions: [issueAction("details", t)] };
  }
  if (t.status !== "failed") return null;
  if (input.now - ms(t.updatedAt) > ISSUE_DAYS * DAY) return null;
  // A stop matters only when nothing of the post went anywhere; stopping one place of a live post was a choice.
  if (state === "cancelled" && t.postWentLive) return null;
  const reason = state === "cancelled" ? `You stopped it before it reached ${nameOf(t.platform)}. Nothing of this post went out.` : input.reason(t.platform, t.errorCode);
  return { ...base, reason, failClass: failureClass(t.errorCode), info: false, retryAt: null, actions: fixActions(t.errorCode).map((k) => (k === "retry" && t.errorCode === "MISSED_SLOT" ? { ...issueAction(k, t), label: "Send now" } : issueAction(k, t))) };
}

function accountIssue(a: IssueAccount, input: IssueInput): Issue | null {
  const state = accountState(a, a.sync, { now: input.now, restricted: input.restricted?.includes(a.platform) });
  if (!ACCOUNT_ISSUES.includes(state)) return null;
  const copy = ACCOUNT_STATE_COPY[state];
  const fix = state === "reconnect_required" || state === "missing_permissions";
  const at = state === "temporarily_unavailable" && a.refreshErrorAt ? a.refreshErrorAt : a.updatedAt;
  return {
    key: `a:${a.id}`,
    kind: "account",
    targetId: null,
    postId: null,
    accountId: a.id,
    platform: a.platform,
    handle: a.username,
    title: `${nameOf(a.platform)} account`,
    state,
    status: copy.label,
    reason: copy.body,
    failClass: null,
    info: !fix,
    retryAt: null,
    at: iso(at),
    actions: fix ? [{ kind: "reconnect", label: ACTION_LABEL.reconnect, href: reconnectHref(a.platform, a.id) }] : [],
  };
}

/** Newest first, at most ISSUE_MAX. Destinations still failed (a resent one is queued or live, so it drops out). */
export function buildIssues(input: IssueInput): Issue[] {
  const out: Issue[] = [];
  for (const t of input.targets) {
    const i = targetIssue(t, input);
    if (i) out.push(i);
  }
  for (const a of input.accounts) {
    const i = accountIssue(a, input);
    if (i) out.push(i);
  }
  return out.sort((x, y) => ms(y.at) - ms(x.at) || x.key.localeCompare(y.key)).slice(0, ISSUE_MAX);
}

/* ---------- spec 20: one bar for everything sending right now ---------- */

export type SendingPostLike = { status: string; targets: StateTarget[] };
export type SendProgress = { done: number; total: number; waiting: number; trouble: number; label: string; text: string };

/**
 * Over the posts with something still in flight: destinations live (done) out of all of them, a stopped one left
 * out. A retry that is booked counts as waiting, not done. Null when nothing is in flight: the bar goes away.
 */
export function sendProgress(posts: SendingPostLike[]): SendProgress | null {
  const moving = posts.filter((p) => p.targets.some(inFlight));
  if (!moving.length) return null;
  let done = 0;
  let total = 0;
  let waiting = 0;
  let trouble = 0;
  for (const p of moving)
    for (const t of p.targets) {
      const s = targetState(t, p.status);
      if (s === "cancelled") continue;
      total++;
      if (s === "published") done++;
      else if (s === "retry_scheduled") waiting++;
      else if (s === "failed" || s === "needs_attention") trouble++;
    }
  const extra = [waiting ? `${waiting} retry scheduled` : "", trouble ? `${trouble} need${trouble === 1 ? "s" : ""} a hand` : ""].filter(Boolean).join(", ");
  return { done, total, waiting, trouble, label: `Sending ${done} of ${total}`, text: `${done} of ${total} destinations published${extra ? `, ${extra}` : ""}` };
}
