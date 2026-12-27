import type { CaptionState, Empty, Objective, Resolution } from "../contract";

/**
 * R1595: why a result is empty, and the preview sentence built from real counts. Pure.
 * "Nothing to change" is only said after posts were inspected and none was blocked, failed or left undecided
 * (spec section 8): a blocked row is a held row with its action, never "none needs this change".
 */

export type EmptyCounts = Partial<Record<CaptionState | "blocked" | "failed" | "cannot_analyze" | "changed", number>>;

export interface EmptyInput {
  objective?: Objective | null;
  inspected: number;
  counts?: EmptyCounts;
  resolution?: Pick<Resolution, "status" | "accounts" | "restricted"> | null;
  queryFailed?: boolean;
}

const MISSING: readonly CaptionState[] = ["missing_null", "empty", "whitespace", "placeholder_filename", "placeholder_series", "placeholder_title", "truncated", "generation_incomplete", "destination_missing"];
const CAPTION_OBJECTIVES: readonly Objective[] = ["generate_missing_captions", "update_captions", "generate_hashtags"];

export const missingCount = (c: EmptyCounts = {}): number => MISSING.reduce((s, k) => s + (c[k] ?? 0), 0);

export function emptyOf(x: EmptyInput): Empty | null {
  const c = x.counts ?? {};
  if (x.queryFailed) return "query_failed";
  if (x.resolution?.status === "unresolved") return "account_unresolved";
  const ready = x.resolution ? x.resolution.accounts.some((a) => a.state === "ready") : true;
  if (x.inspected <= 0) {
    const held = !!x.resolution && (x.resolution.accounts.some((a) => a.state !== "ready") || !!x.resolution.restricted?.length);
    return !ready && held ? "access_restricted" : "no_posts";
  }
  const changed = c.changed ?? 0;
  if (changed > 0) return null;
  const blocked = c.blocked ?? 0;
  const failed = c.failed ?? 0;
  const cannot = c.cannot_analyze ?? 0;
  if (x.objective === "generate_missing_captions") {
    const missing = missingCount(c);
    if (!missing && !blocked && !failed && !cannot) return "all_captioned";
    if (blocked && blocked >= missing) return "access_restricted";
    if (cannot && cannot + blocked >= missing) return "cannot_analyze";
    if (failed) return "generation_failed";
    return null;
  }
  if (cannot && !failed) return blocked > cannot ? "access_restricted" : "cannot_analyze";
  if (blocked && !failed) return "access_restricted";
  if (failed) return x.objective && CAPTION_OBJECTIVES.includes(x.objective) ? "generation_failed" : null;
  return null;
}

/** The one wording of each empty state (REVIEW2 N8): the cards (components/agent/task-card-core.ts) read it from here. */
export const EMPTY_TEXT: Record<Empty, string> = {
  no_posts: "No scheduled posts match this.",
  all_captioned: "Every post I checked already has a caption, so nothing was changed.",
  access_restricted: "The agent isn't allowed to use the accounts these posts go to, so nothing was changed. Grant access in Review permissions to include them.",
  generation_failed: "I couldn't write the captions this time. Nothing was changed. Try again in a moment.",
  query_failed: "I couldn't read your calendar just now. Nothing was changed. Try again in a moment.",
  account_unresolved: "I couldn't tell which account you meant.",
  cannot_analyze: "I couldn't analyse these videos (no transcript, analysis or media to read), so I didn't guess a caption. Add a few words about each in the editor, or analyse the video first.",
};

const n = (c: number, one: string, many = `${one}s`) => `${c} ${c === 1 ? one : many}`;

export interface PreviewCounts {
  /** Posts found and inspected (blocked ones included). */
  posts: number;
  toChange: number;
  blocked?: number;
  needsInput?: number;
  failed?: number;
  cannotAnalyze?: number;
  moves?: boolean;
  /** Accounts that hold the blocked rows, shown so the creator knows what to grant. */
  restrictedNames?: readonly string[];
}

/**
 * The preview sentence (replaces task-core previewText's counting). Blocked rows are counted and shown with their
 * action; "none of them needs this change" only when inspected > 0 and nothing is blocked, failed or undecided.
 */
export function previewSummaryText(what: string, scope: string, c: PreviewCounts): string {
  if (!c.posts) return `I looked for ${scope.charAt(0).toLowerCase()}${scope.slice(1)} and found none, so there is nothing to change.`;
  const blocked = c.blocked ?? 0;
  const deciding = c.needsInput ?? 0;
  const failed = c.failed ?? 0;
  const cannot = c.cannotAnalyze ?? 0;
  const where = c.restrictedNames?.length ? ` (${c.restrictedNames.slice(0, 4).join(", ")}${c.restrictedNames.length > 4 ? " and more" : ""})` : "";
  const held: string[] = [];
  if (blocked)
    held.push(
      `${n(blocked, "post")} ${blocked === 1 ? "is" : "are"} blocked: ${blocked === 1 ? "it goes" : "they go"} to accounts${where} the agent doesn't have permission to manage, so ${blocked === 1 ? "it keeps its" : "they keep their"} ${c.moves ? "original time" : "current values"}. Grant access in Review permissions to include ${blocked === 1 ? "it" : "them"}.`,
    );
  if (deciding) held.push(`${n(deciding, "post")} ${deciding === 1 ? "needs" : "need"} your decision: the time you asked for has already passed on ${deciding === 1 ? "its" : "their"} date.`);
  if (cannot) held.push(`${n(cannot, "post")} ${cannot === 1 ? "has" : "have"} nothing I can read (no transcript, analysis or description), so I didn't guess ${cannot === 1 ? "a caption" : "captions"}.`);
  if (failed) held.push(`${n(failed, "post")} couldn't be prepared. Ask again to retry ${failed === 1 ? "it" : "them"}.`);
  if (!c.toChange && held.length) return `I found ${n(c.posts, "post")} (${scope}), but I can't change any of them yet. ${held.join(" ")} Review them on the card; nothing changes until you decide.`;
  if (!c.toChange) return `I found ${n(c.posts, "post")} (${scope}), and none of them needs this change.`;
  const lead = `I found ${n(c.posts, "post")} (${scope}). ${what} on ${c.toChange === c.posts ? "all of them" : `${c.toChange} of them`}? Nothing changes until you approve.`;
  return held.length ? `${lead} ${held.join(" ")} The others ${c.moves ? "keep their original times" : "stay as they are"} if you approve.` : lead;
}
