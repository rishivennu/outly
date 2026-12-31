/**
 * R1574 Outlly Agent 2.0: why each post in a bulk change ended where it did, as codes a machine can read, and the
 * words, counts and next steps built from them. Pure: the chat, the card and the "why did it fail?" answer all read
 * the same codes, so they never disagree.
 *
 * A row's `code` (AgentOperationChange.code) says why it was left alone. Rows stored before R1574 have no code; their
 * reason text is read back into one (codeOf), so an older change still explains itself.
 */

export const OUTCOME_CODES = [
  /** The agent settings keep the agent away from this account, platform or kind of change. */
  "blocked_agent_permission",
  /** The account has to be connected again before anything can change on it. */
  "blocked_account_auth",
  /** The requested time on this post's own date has already passed. */
  "past_time",
  /** The post is going out, or went out, so it was left as it is. */
  "already_publishing",
  /** Someone edited the post after the preview. */
  "concurrent_edit",
  /** A platform rule, a clash, a missing time or missing text: the change can't be made as asked. */
  "validation_failed",
  /** The post isn't there any more. */
  "deleted",
  /** Saving it didn't work. */
  "failed",
  /** Stopped before it was changed. */
  "cancelled",
  /** The creator chose to keep the original value. */
  "kept_original",
  /** Saved, still being checked. */
  "verification_pending",
  /** R1595: nothing to write from (no transcript, analysis or description), so nothing was guessed. */
  "cannot_analyze",
  /** R1628: the writer gave nothing for this one yet (busy, or the AI allowance is used up); it can be tried again. */
  "not_written",
  /** R1628: a field the approved kind of change may never touch. */
  "contract_violation",
] as const;
export type OutcomeCode = (typeof OUTCOME_CODES)[number];
export const isOutcomeCode = (s: unknown): s is OutcomeCode => typeof s === "string" && (OUTCOME_CODES as readonly string[]).includes(s);

/** A short label for a group of posts with this code (cards, the "why" answer). */
export const OUTCOME_LABEL: Record<OutcomeCode, string> = {
  blocked_agent_permission: "Agent permission needed",
  blocked_account_auth: "Account needs reconnecting",
  past_time: "Time already passed",
  already_publishing: "Already going out",
  concurrent_edit: "Edited since the preview",
  validation_failed: "Can't be changed as asked",
  deleted: "Post deleted",
  failed: "Couldn't save",
  cancelled: "Stopped before it changed",
  kept_original: "Kept as it was",
  verification_pending: "Still checking",
  cannot_analyze: "Nothing to write from",
  not_written: "Couldn't be written",
  contract_violation: "Not part of what you approved",
};

/** Codes that block a change until the creator does something (grant access, reconnect, pick a time). */
export const BLOCKING: ReadonlySet<OutcomeCode> = new Set(["blocked_agent_permission", "blocked_account_auth"]);
export const isBlocking = (c: string | null | undefined): boolean => !!c && BLOCKING.has(c as OutcomeCode);

/** Reads a code back from the reason text of a row stored before R1574. Null for a row that has nothing to explain. */
export function codeOf(status: string, reason: string | null | undefined, code?: string | null): OutcomeCode | null {
  if (isOutcomeCode(code)) return code;
  const r = (reason ?? "").toLowerCase();
  if (status === "conflict" || /edited after|moved after/.test(r)) return "concurrent_edit";
  if (/isn't allowed to use|isn't allowed to manage|isn't allowed to edit|agent settings/.test(r)) return "blocked_agent_permission";
  if (/reconnect|connect it again|connected again/.test(r)) return "blocked_account_auth";
  if (/already passed|in the past/.test(r)) return "past_time";
  if (/already gone out|going out|already been published/.test(r)) return "already_publishing";
  if (/isn't there any more/.test(r)) return "deleted";
  if (/cancelled before|stopped before/.test(r)) return "cancelled";
  if (status === "failed") return "failed";
  if (status === "flagged" || status === "skipped") return r ? "validation_failed" : null;
  return null;
}

/**
 * How a whole operation ended, in the words of spec section 34. "pending" while it waits for a yes or runs.
 *  completed    every post that needed it changed
 *  partial      some changed, some were blocked, conflicted, failed or wait for a decision
 *  blocked      nothing can change until access is granted (or an account is reconnected)
 *  needs_input  nothing can change until the creator decides about some posts (a time that has passed)
 *  no_changes   every post already holds the requested value
 *  not_changed  nothing changed: every post hit a clash, a platform rule or an edit after the preview
 *  failed       nothing could be saved
 *  cancelled    stopped
 */
export type OperationOutcome = "pending" | "completed" | "partial" | "blocked" | "needs_input" | "no_changes" | "not_changed" | "failed" | "cancelled";

export type OutcomeTally = { pending: number; changed: number; already: number; flagged: number; skipped: number; failed: number; conflicts: number; blocked: number; needsInput: number };

export function outcomeOf(status: string, t: OutcomeTally): OperationOutcome {
  if (status === "cancelled") return "cancelled";
  const finished = ["completed", "partial", "failed"].includes(status);
  const left = t.blocked + t.needsInput + t.failed + t.conflicts + t.flagged + t.skipped;
  if (!finished) {
    // A preview with nothing to approve says why straight away.
    if (status === "preview" && t.pending === 0) {
      if (t.blocked) return "blocked";
      if (t.needsInput) return "needs_input";
      if (!left) return "no_changes";
    }
    return "pending";
  }
  if (t.changed === 0) {
    if (t.failed) return "failed";
    if (t.blocked) return "blocked";
    if (t.needsInput) return "needs_input";
    if (!left) return "no_changes";
    // Every post hit a clash, a platform rule or an edit: nothing changed, and that is not "partly done".
    return t.conflicts || t.flagged || t.skipped ? "not_changed" : "no_changes";
  }
  return left || t.pending ? "partial" : "completed";
}

export const OUTCOME_TITLE: Record<OperationOutcome, string> = {
  pending: "Waiting",
  completed: "Completed",
  partial: "Partially completed",
  blocked: "Blocked",
  needs_input: "Needs your decision",
  no_changes: "No changes required",
  not_changed: "Not changed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export type Reason = { code: OutcomeCode; posts: number };
export type Recovery = { id: "review_permissions" | "reconnect" | "pick_time" | "retry" | "open_calendar" | "undo"; label: string };

/** The next step for each code that has one, in the order the card offers them. */
export function recoveryOf(reasons: readonly Reason[], o: { canUndo?: boolean; canRetry?: boolean } = {}): Recovery[] {
  const has = (c: OutcomeCode) => reasons.some((r) => r.code === c && r.posts > 0);
  const out: Recovery[] = [];
  if (has("blocked_agent_permission")) out.push({ id: "review_permissions", label: "Review permissions" });
  if (has("blocked_account_auth")) out.push({ id: "reconnect", label: "Reconnect account" });
  if (has("past_time")) out.push({ id: "pick_time", label: "Choose a time" });
  if (o.canRetry || has("failed")) out.push({ id: "retry", label: "Retry failed" });
  else if (has("not_written")) out.push({ id: "retry", label: "Try writing again" });
  if (o.canUndo) out.push({ id: "undo", label: "Undo" });
  return out;
}

const n = (c: number, one: string, many = `${one}s`) => `${c} ${c === 1 ? one : many}`;
const isMove = (kind: string) => kind === "reschedule" || kind === "unschedule" || kind === "redistribute";

/**
 * The answer to "why did it fail?", "why can't you change them?": the real blocker from the stored rows, what stayed
 * as it was, and what to do next. Never a question back when the operation is known (spec section 90).
 */
export function blockerText(o: { kind: string; finished: boolean; changed: number; reasons: readonly Reason[]; canGrant: boolean; restrictedNames?: readonly string[] }): string {
  const total = o.reasons.reduce((s, r) => s + r.posts, 0);
  if (!total) {
    if (o.finished && o.changed) return `Nothing failed in the last change: ${n(o.changed, "post")} ${o.changed === 1 ? "was" : "were"} updated. Open the card to see each one.`;
    return "Nothing is blocking that change. Every post it found already holds what you asked for, so there was nothing to update.";
  }
  const stays = isMove(o.kind) ? "Their original publishing times remain unchanged." : "Their captions remain unchanged.";
  const bits: string[] = [];
  for (const r of o.reasons) {
    const them = r.posts === 1 ? "this post" : `these ${r.posts} posts`;
    const it = r.posts === 1 ? "it" : "they";
    switch (r.code) {
      case "blocked_agent_permission": {
        const where = o.restrictedNames?.length ? ` (${o.restrictedNames.slice(0, 4).join(", ")}${o.restrictedNames.length > 4 ? " and more" : ""})` : "";
        bits.push(`I couldn't update ${them} because ${it} ${r.posts === 1 ? "has" : "have"} destinations${where} that I don't currently have permission to manage. ${stays} ${o.canGrant ? "You can grant access through Review permissions on the card." : "Ask the owner or a manager to grant access in Agent settings."}`);
        break;
      }
      case "blocked_account_auth":
        bits.push(`${r.posts === 1 ? "One post is" : `${r.posts} posts are`} on an account that needs to be connected again. Reconnect it in Settings, then ask again.`);
        break;
      case "past_time":
        bits.push(`The time you asked for has already passed on ${r.posts === 1 ? "one post's date" : `${r.posts} posts' dates`}. Choose on the card: keep the original time, move to the next day, or pick another time.`);
        break;
      case "already_publishing":
        bits.push(`${r.posts === 1 ? "One post is" : `${r.posts} posts are`} already going out or published, so ${it} ${r.posts === 1 ? "was" : "were"} left as ${r.posts === 1 ? "it is" : "they are"}.`);
        break;
      case "concurrent_edit":
        bits.push(`${r.posts === 1 ? "One post was" : `${r.posts} posts were`} edited after the preview, so I left ${r.posts === 1 ? "it" : "them"} alone. Ask again to include the new version.`);
        break;
      case "validation_failed":
        bits.push(`${r.posts === 1 ? "One post" : `${r.posts} posts`} can't take this change as asked (a platform rule, a clash or missing details). Open the card to see the reason on each one.`);
        break;
      case "deleted":
        bits.push(`${r.posts === 1 ? "One post was" : `${r.posts} posts were`} deleted before the change.`);
        break;
      case "failed":
        bits.push(`${r.posts === 1 ? "One post" : `${r.posts} posts`} couldn't be saved. Press Retry failed on the card, or say try again.`);
        break;
      case "cancelled":
        bits.push(`The change was stopped before ${r.posts === 1 ? "one post was" : `${r.posts} posts were`} changed.`);
        break;
      case "kept_original":
        bits.push(`You chose to keep ${r.posts === 1 ? "one post" : `${r.posts} posts`} as ${r.posts === 1 ? "it was" : "they were"}.`);
        break;
      case "verification_pending":
        bits.push(`${r.posts === 1 ? "One post is" : `${r.posts} posts are`} still being checked.`);
        break;
      case "cannot_analyze":
        bits.push(`${r.posts === 1 ? "One post has" : `${r.posts} posts have`} nothing I can read (no transcript, video analysis or description), so I didn't guess. Add a few words about ${r.posts === 1 ? "it" : "them"} in the editor, or analyse the video first.`);
        break;
      case "not_written":
        bits.push(`The new caption for ${r.posts === 1 ? "one post" : `${r.posts} posts`} couldn't be written, so ${r.posts === 1 ? "it keeps its" : "they keep their"} words. Press Try writing again on the card.`);
        break;
      case "contract_violation":
        bits.push(`${r.posts === 1 ? "One post was" : `${r.posts} posts were`} left alone because the change would have touched something you didn't approve.`);
        break;
    }
  }
  const lead = o.finished && o.changed ? `${n(o.changed, "post")} ${o.changed === 1 ? "was" : "were"} updated. ` : "";
  return `${lead}${bits.join(" ")}`.trim();
}

/** "Why did it fail?", "why are you unable to change?", "what went wrong?": a question about the last change. */
export const WHY_FAILED = /^(?:but |so |and |ok,? |okay,? )?(?:why|how come|what)\b.*\b(?:fail(?:ed|ing|s)?|unable|can'?t|cannot|could ?n'?t|could not|didn'?t|did not|won'?t|not (?:able|working|changed?|updated?|moved?)|went wrong|blocked|stuck|skipped|nothing (?:changed|happened)|no changes?)\b/i;
export const isWhyFailed = (text: string): boolean => {
  const s = text.trim().replace(/\s+/g, " ");
  if (s.length > 200 || !WHY_FAILED.test(s)) return false;
  // A question about the posts' numbers is a diagnosis (lib/agent/diagnose-core.ts), not about a change.
  return !/\b(?:perform|views?|reach|engagement|likes|followers|growing|grow|doing well|analytics|watch time)\b/i.test(s);
};
