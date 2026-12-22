import type { Platform } from "@/lib/domain";

/**
 * R1571: one validation model for every action that sends, books, approves or runs something (Create's Continue and
 * Publish, a batch's Schedule all, an agent preview's Approve). Each screen turns what it knows into `Issue`s once;
 * the button, the step row, the counts and the fix popup all read that same list, so two of them can never disagree.
 * Pure: no React, no fetch, so every rule here is tested on its own (tests/round-1571-smart-validation.test.ts).
 *
 * Only what applies is ever an issue: a platform that is not selected adds nothing, and an optional field left empty
 * (a first comment, hashtags, a thumbnail) is not one. A warning is shown and never blocks.
 */
export type Severity = "blocking" | "warning" | "pending" | "approval";
/** Where an issue is fixed. The popup has an inline editor for caption, account, schedule, review and destinations. */
export type FixArea = "caption" | "account" | "schedule" | "review" | "destinations" | "media" | "plan" | "other";

export interface Issue {
  /** Stable across renders and checks (area, kind, place, account, post), so a fix can be followed until it clears. */
  id: string;
  severity: Severity;
  /** What exactly is wrong, as a code: "caption_missing", "token_expired", "schedule_past"... */
  kind: string;
  area: FixArea;
  /** Plain words for the person, never a code. */
  message: string;
  platform?: Platform;
  accountId?: string | null;
  postId?: string | null;
  /** The field it is about (title, body, hashtags...), so the editor can open on it. */
  field?: string;
  /** The step or screen it is fixed on when the popup cannot fix it right there. */
  step?: string;
  /** True when the popup can fix it without leaving. */
  inline: boolean;
  /** "server": found by the authoritative check before running; it stays until the next server check. */
  source: "client" | "server";
}

export const issueId = (area: FixArea, kind: string, platform?: string | null, accountId?: string | null, postId?: string | null) =>
  [area, kind, platform ?? "", accountId ?? "", postId ?? ""].join(":");

export function makeIssue(i: Omit<Issue, "id" | "source" | "inline"> & { inline?: boolean; source?: Issue["source"] }): Issue {
  return { inline: true, source: "client", ...i, id: issueId(i.area, i.kind, i.platform, i.accountId, i.postId) };
}

/** Later lists win: a server issue replaces the client one with the same id, and duplicates collapse. */
export function mergeIssues(...lists: readonly (readonly Issue[])[]): Issue[] {
  const out = new Map<string, Issue>();
  for (const l of lists) for (const i of l) out.set(i.id, i);
  return [...out.values()];
}

export interface IssueSummary {
  blocking: number;
  warnings: number;
  pending: number;
  approvals: number;
  /** Everything the person has to act on: blocking plus approvals. */
  toResolve: number;
}

export function summarize(issues: readonly Issue[]): IssueSummary {
  const n = (s: Severity) => issues.filter((i) => i.severity === s).length;
  const blocking = n("blocking");
  const approvals = n("approval");
  return { blocking, warnings: n("warning"), pending: n("pending"), approvals, toResolve: blocking + approvals };
}

/**
 * The eight states every action button can be in. Exactly one at a time, picked in this order:
 * processing (running now) > done > locked (a plan or a role stops it) > failed (the last try did not work) >
 * incomplete (nothing to act on yet, or work still running) > error > approval > ready.
 */
export type ActionState = "incomplete" | "approval" | "error" | "ready" | "processing" | "done" | "failed" | "locked";

export interface ActionInput {
  issues: readonly Issue[];
  busy?: boolean;
  done?: boolean;
  /** The last try failed, in plain words. Kept until the next try; what was entered stays. */
  failed?: string | null;
  /** A plan, a role or a switched-off platform stops it, in plain words. */
  locked?: string | null;
  /** Not enough to act on yet (no video, nothing picked): neutral, never an error. */
  incomplete?: string | null;
}

export interface ActionView {
  state: ActionState;
  summary: IssueSummary;
  /** The one line that says why, for the note beside the button and screen readers. Null when ready. */
  reason: string | null;
  /** A press does something: runs it, opens the fixes, retries, or explains a lock. */
  actionable: boolean;
  /** A press opens the fix popup instead of running anything. */
  resolves: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function actionState(i: ActionInput): ActionView {
  const summary = summarize(i.issues);
  const firstOf = (s: Severity) => i.issues.find((x) => x.severity === s)?.message ?? null;
  const v = (state: ActionState, reason: string | null, actionable: boolean, resolves = false): ActionView => ({ state, summary, reason, actionable, resolves });
  if (i.busy) return v("processing", null, false);
  if (i.done) return v("done", null, false);
  if (i.locked) return v("locked", i.locked, true);
  if (i.failed) return v("failed", i.failed, true, summary.toResolve > 0);
  if (i.incomplete) return v("incomplete", i.incomplete, false);
  if (summary.blocking) return v("error", summary.blocking === 1 ? firstOf("blocking") : `${plural(summary.blocking, "issue")} to fix first.`, true, true);
  // Captions still being written, a check still running: wait for it, never guess.
  if (summary.pending) return v("incomplete", firstOf("pending"), false);
  if (summary.approvals) return v("approval", summary.approvals === 1 ? firstOf("approval") : `${plural(summary.approvals, "item")} to review and approve.`, true, true);
  return v("ready", null, true);
}

/**
 * One button's look from the issues it waits on and the page's own gate. `hard` is what no fix popup can help with
 * (offline, no video yet, an upload still going): the button stays neutral and says so, and an old failure doesn't
 * offer a retry that can't work. Otherwise the issues decide; a button the gate still holds with no issue to show
 * stays neutral with the gate's words, so a check the issues don't cover can never turn it lime.
 */
export function barView(gate: { disabled: boolean; hint: string | null }, issues: readonly Issue[], o: Omit<ActionInput, "issues" | "incomplete"> & { hard?: string | null } = {}): ActionView {
  const s = summarize(issues);
  const open = s.blocking + s.approvals + s.pending > 0;
  const incomplete = o.hard ?? (gate.disabled && !open && !o.busy ? (gate.hint ?? "Not ready yet.") : null);
  return actionState({ issues, busy: o.busy, done: o.done, failed: o.hard ? null : o.failed, locked: o.locked, incomplete });
}

export interface ActionLabels {
  /** What the button says when everything is in order: "Publish to 3 accounts". */
  ready: string;
  processing: string;
  done: string;
  /** Default "Review & approve". */
  approval?: string;
  /** Default "Try again". */
  failed?: string;
  /** Default "Unlock". */
  locked?: string;
  /** Default: the ready label. */
  incomplete?: string;
}

/** The words on the button for each state. "Fix 2 issues" counts what really blocks, never warnings. */
export function actionLabel(v: ActionView, l: ActionLabels): string {
  switch (v.state) {
    case "error":
      return `Fix ${plural(v.summary.blocking, "issue")}`;
    case "approval":
      return l.approval ?? "Review & approve";
    case "processing":
      return l.processing;
    case "done":
      return l.done;
    case "failed":
      // Only real issues are "issues": a failed try with nothing but an approval left says Try again (and opens the review).
      return v.resolves && v.summary.blocking ? `Fix ${plural(v.summary.blocking, "issue")}` : (l.failed ?? "Try again");
    case "locked":
      return l.locked ?? "Unlock";
    case "incomplete":
      return l.incomplete ?? l.ready;
    default:
      return l.ready;
  }
}

/* ---------------- grouping, for batches and the popup ---------------- */

/** How a group of the same issue reads: "8 posts missing captions", "1 account needs reconnecting". */
const GROUP_TEXT: Record<string, (n: number) => string> = {
  caption_missing: (n) => `${plural(n, "post")} missing ${n === 1 ? "a caption" : "captions"}`,
  caption_long: (n) => `${plural(n, "caption")} over the limit`,
  title_missing: (n) => `${plural(n, "post")} missing ${n === 1 ? "a title" : "titles"}`,
  title_long: (n) => `${plural(n, "title")} over the limit`,
  hashtags: (n) => `${plural(n, "post")} with too many hashtags`,
  caption_ai_failed: (n) => `${plural(n, "caption")} Pip couldn't write`,
  account_missing: (n) => `${plural(n, "account")} not connected`,
  account_expired: (n) => `${plural(n, "account")} ${n === 1 ? "needs" : "need"} reconnecting`,
  token_expired: (n) => `${plural(n, "account")} ${n === 1 ? "needs" : "need"} reconnecting`,
  account_permission: (n) => `${plural(n, "account")} missing permission to post`,
  missing_permission: (n) => `${plural(n, "account")} missing permission to post`,
  account_gone: (n) => `${plural(n, "account")} no longer connected`,
  schedule_past: (n) => `${plural(n, "time")} in the past`,
  schedule_missing: (n) => `${plural(n, "post")} without a time`,
  schedule_conflict: (n) => `${plural(n, "time")} clashing with another post`,
  upload_failed: (n) => `${plural(n, "video")} that didn't upload`,
  review: (n) => `${plural(n, "caption")} to approve`,
  suggestion: (n) => `${plural(n, "suggestion")} waiting`,
};

export interface IssueGroup {
  key: string;
  kind: string;
  area: FixArea;
  severity: Severity;
  label: string;
  items: Issue[];
  /** Distinct posts in the group (a batch), else distinct places. */
  count: number;
}

/** One group per kind of problem, the ones that block first, so a batch reads as "8 posts missing captions". */
export function groupIssues(issues: readonly Issue[]): IssueGroup[] {
  const by = new Map<string, Issue[]>();
  for (const i of issues) {
    const k = `${i.severity}|${i.kind}`;
    by.set(k, [...(by.get(k) ?? []), i]);
  }
  const rank: Record<Severity, number> = { blocking: 0, approval: 1, pending: 2, warning: 3 };
  return [...by.entries()]
    .map(([key, items]) => {
      const first = items[0]!;
      const posts = new Set(items.map((i) => i.postId ?? i.accountId ?? i.platform ?? i.id)).size;
      const text = GROUP_TEXT[first.kind];
      return { key, kind: first.kind, area: first.area, severity: first.severity, items, count: posts, label: text ? text(posts) : items.length === 1 ? first.message : `${plural(items.length, "issue")}: ${first.message}` };
    })
    .sort((a, b) => rank[a.severity] - rank[b.severity] || b.count - a.count);
}

/** The issues of one area, in the order the popup shows its sections. */
export const AREA_ORDER: FixArea[] = ["account", "destinations", "caption", "review", "schedule", "media", "plan", "other"];
export function byArea(issues: readonly Issue[]): { area: FixArea; items: Issue[] }[] {
  return AREA_ORDER.map((area) => ({ area, items: issues.filter((i) => i.area === area) })).filter((g) => g.items.length > 0);
}

/* ---------------- each fix's own state, in the popup ---------------- */

/** One issue in the popup: unresolved, being edited, being checked, then resolved or failed. */
export type FixStatus = "unresolved" | "editing" | "validating" | "resolved" | "failed";

export interface FixTrack {
  /** Ids the person has touched in this popup (typed, generated, picked). */
  touched: ReadonlySet<string>;
  /** Ids whose check is running (an account being refreshed, a server check). */
  checking: ReadonlySet<string>;
  /** Ids whose last action failed, with why (Pip couldn't write it, the connection didn't go through). */
  failed: ReadonlyMap<string, string>;
}
export const NO_TRACK: FixTrack = { touched: new Set(), checking: new Set(), failed: new Map() };

/**
 * An issue is resolved when the same checks, run again over what is in the popup now, no longer find it. Nothing is
 * marked fixed because it was looked at: only the checks clear it.
 */
export function fixStatus(id: string, live: readonly Pick<Issue, "id">[], t: FixTrack): FixStatus {
  if (t.checking.has(id)) return "validating";
  if (t.failed.has(id)) return "failed";
  if (!live.some((i) => i.id === id)) return "resolved";
  return t.touched.has(id) ? "editing" : "unresolved";
}

export interface ResolverProgress {
  total: number;
  resolved: number;
  /** Blocking issues still open that the popup can fix. */
  remaining: number;
  /** Open ones the popup can't fix (a video to replace): they need their own step. */
  elsewhere: number;
  /** Open ones that only need an approval (words to approve), so every open item is counted somewhere. */
  approvals: number;
  /** Save fixes: every inline blocking issue checks out and nothing is still being checked. */
  canSave: boolean;
}

/** `opened` = the issues the popup opened with; `live` = the same checks over the popup's edits now. */
export function resolverProgress(opened: readonly Issue[], live: readonly Issue[], t: FixTrack = NO_TRACK): ResolverProgress {
  const st = opened.map((i) => ({ i, s: fixStatus(i.id, live, t) }));
  const open = st.filter((x) => x.s !== "resolved");
  const remaining = open.filter((x) => x.i.inline && x.i.severity === "blocking").length;
  const elsewhere = open.filter((x) => !x.i.inline && x.i.severity === "blocking").length;
  const newOnes = live.filter((i) => i.severity === "blocking" && i.inline && !opened.some((o) => o.id === i.id)).length;
  const approvals = open.filter((x) => x.i.severity === "approval").length;
  return { total: opened.length, resolved: st.length - open.length, remaining: remaining + newOnes, elsewhere, approvals, canSave: remaining + newOnes === 0 && t.checking.size === 0 };
}

export interface StepCount {
  blocking: number;
  approvals: number;
  /** Still being written or checked: the step shows a spinner, never a tick. */
  pending: number;
}

/** Per step: how many blocking, approval and pending issues it holds, for the counts beside the step row. */
export function stepCounts<S extends string>(issues: readonly Issue[], steps: readonly S[]): Record<S, StepCount> {
  const out = Object.fromEntries(steps.map((s) => [s, { blocking: 0, approvals: 0, pending: 0 }])) as Record<S, StepCount>;
  for (const i of issues) {
    const s = i.step as S | undefined;
    if (!s || !out[s]) continue;
    if (i.severity === "blocking") out[s].blocking += 1;
    else if (i.severity === "approval") out[s].approvals += 1;
    else if (i.severity === "pending") out[s].pending += 1;
  }
  return out;
}
