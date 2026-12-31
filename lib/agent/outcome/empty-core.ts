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
  /** R1598: blocked posts whose destination has no connected account linked at all: nothing to grant, an account to pick. */
  unlinked?: { posts: number; platforms: readonly string[] };
  /** R1598: cannot_analyze posts whose videos the agent is now watching (a run of analyze_uploaded_video steps). */
  watching?: number;
  /** R1628: written captions that break a platform's rule and wait for an edit on the card. */
  toFix?: number;
  /** R1628: access can be allowed on this very card, so the words point there. */
  askOnCard?: boolean;
}

/** R1598: no transcript or analysis yet: the agent watches the videos first instead of guessing (or skipping quietly). */
export const watchingText = (k: number): string =>
  `I haven't watched ${k === 1 ? "this video" : `these ${k} videos`} yet and there is nothing written about ${k === 1 ? "it" : "them"}, so I'm watching ${k === 1 ? "it" : "them"} first instead of guessing. When that finishes, ask me again and I'll write the captions from what I saw.`;

const PLATFORM_NAME: Record<string, string> = { instagram: "Instagram", youtube: "YouTube", facebook: "Facebook", linkedin: "LinkedIn", x: "X", tiktok: "TikTok", threads: "Threads", bluesky: "Bluesky", pinterest: "Pinterest", telegram: "Telegram" };
export const platformName = (p: string): string => PLATFORM_NAME[p] ?? p.charAt(0).toUpperCase() + p.slice(1);
const listOf = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** R1598: the sentence for posts held back because a destination was never linked to an account. */
export function unlinkedText(u: { posts: number; platforms: readonly string[] }): string {
  const where = u.platforms.length ? listOf(u.platforms.map(platformName)) : "one";
  const one = u.platforms.length === 1 || u.posts === 1;
  return `${n(u.posts, "post")} ${u.posts === 1 ? "has" : "have"} ${one ? `${/^[aeiou]/i.test(where) ? "an" : "a"} ${where} destination` : `${where} destinations`} that ${one ? "isn't" : "aren't"} linked to any connected account, so the agent isn't allowed to change ${u.posts === 1 ? "it" : "them"}. Open ${u.posts === 1 ? "it" : "them"} in the editor and pick the account (or connect it in Accounts), then ask again.`;
}

export function partlyUnlinkedText(u: { posts: number; platforms: readonly string[] }): string {
  const where = u.platforms.length ? listOf(u.platforms.map(platformName)) : "one";
  const one = u.platforms.length === 1 || u.posts === 1;
  return `${n(u.posts, "post")} also ${u.posts === 1 ? "has" : "have"} ${one ? `${/^[aeiou]/i.test(where) ? "an" : "a"} ${where} destination` : `${where} destinations`} that ${one ? "isn't" : "aren't"} linked to any connected account, so ${one ? "that copy stays" : "those copies stay"} as ${one ? "it is" : "they are"}. Pick ${one ? "its" : "their"} account in the editor to include ${one ? "it" : "them"}.`;
}

export interface OutsidePick {
  /** Posts the same ask matches once the chat's accounts are set aside. */
  posts: number;
  /** The chat's accounts, as shown in its account bar. */
  picked: readonly string[];
  /** Accounts the matching posts go to (named only because the posts go there); `allowed` = the agent settings let it in. */
  elsewhere: readonly { label: string; allowed: boolean }[];
  unlinked?: { posts: number; platforms: readonly string[] };
}

/** R1598: nothing matched on the chat's accounts, but the same ask matches posts elsewhere: said, never "found none". */
export function outsidePickText(scope: string, o: OutsidePick): string {
  const sc = `${scope.charAt(0).toLowerCase()}${scope.slice(1)}`;
  const on = o.picked.length ? ` (${o.picked.slice(0, 4).join(", ")}${o.picked.length > 4 ? " and more" : ""})` : "";
  const bits = [`I found ${n(o.posts, "post")} (${sc}), but ${o.posts === 1 ? "it doesn't go" : "none of them go"} to the accounts this chat is set to${on}, so I didn't change anything.`];
  if (o.unlinked?.posts) bits.push(unlinkedText(o.unlinked));
  const they = o.posts === 1 ? "It" : "They";
  const go = `${o.unlinked?.posts ? "also " : ""}${o.posts === 1 ? "goes" : "go"}`;
  const pickable = o.elsewhere.filter((a) => a.allowed).map((a) => a.label);
  const barred = o.elsewhere.filter((a) => !a.allowed).map((a) => a.label);
  if (pickable.length) bits.push(`${they} ${go} to ${listOf(pickable.slice(0, 4))}${pickable.length > 4 ? " and more" : ""}: pick ${pickable.length === 1 ? "that account" : "those accounts"} (or all accounts) for this chat to include ${o.posts === 1 ? "it" : "them"}.`);
  if (barred.length) bits.push(`${pickable.length ? "Some also go" : `${they} ${go}`} to ${listOf(barred.slice(0, 4))}${barred.length > 4 ? " and more" : ""}, which the agent isn't allowed to use yet. Grant access in Review permissions to include ${barred.length === 1 ? "that account" : "those accounts"}.`);
  return bits.join(" ");
}

/**
 * The preview sentence (replaces task-core previewText's counting). Blocked rows are counted and shown with their
 * action; "none of them needs this change" only when inspected > 0 and nothing is blocked, failed or undecided.
 */
export function previewSummaryText(what: string, scope: string, c: PreviewCounts): string {
  if (c.askOnCard) return previewSummaryText(what, scope, { ...c, askOnCard: false }).replaceAll("Grant access in Review permissions", "Allow access on the card");
  if (!c.posts) return `I looked for ${scope.charAt(0).toLowerCase()}${scope.slice(1)} and found none, so there is nothing to change.`;
  const blocked = c.blocked ?? 0;
  const deciding = c.needsInput ?? 0;
  const failed = c.failed ?? 0;
  const cannot = c.cannotAnalyze ?? 0;
  const where = c.restrictedNames?.length ? ` (${c.restrictedNames.slice(0, 4).join(", ")}${c.restrictedNames.length > 4 ? " and more" : ""})` : "";
  const held: string[] = [];
  const unlinked = Math.min(c.unlinked?.posts ?? 0, blocked);
  if (unlinked) held.push(unlinkedText({ posts: unlinked, platforms: c.unlinked!.platforms }));
  // Their other copies go to accounts the agent may not use: those are granted, so they are named.
  if (unlinked && c.restrictedNames?.length) held.push(`${unlinked === 1 ? "It also goes" : "They also go"} to ${listOf(c.restrictedNames.slice(0, 4))}${c.restrictedNames.length > 4 ? " and more" : ""}, which the agent doesn't have permission to manage. Grant access in Review permissions to include ${unlinked === 1 ? "that copy" : "those copies"}.`);
  // A post written on its other copies still has its unlinked copy said, so it is never silently left out.
  const partly = (c.unlinked?.posts ?? 0) - unlinked;
  if (partly > 0) held.push(partlyUnlinkedText({ posts: partly, platforms: c.unlinked!.platforms }));
  const rest = blocked - unlinked;
  if (rest)
    held.push(
      `${n(rest, "post")} ${rest === 1 ? "is" : "are"} blocked: ${rest === 1 ? "it goes" : "they go"} to accounts${where} the agent doesn't have permission to manage, so ${rest === 1 ? "it keeps its" : "they keep their"} ${c.moves ? "original time" : "current values"}. Grant access in Review permissions to include ${rest === 1 ? "it" : "them"}.`,
    );
  if (deciding) held.push(`${n(deciding, "post")} ${deciding === 1 ? "needs" : "need"} your decision: the time you asked for has already passed on ${deciding === 1 ? "its" : "their"} date.`);
  const watch = Math.min(c.watching ?? 0, cannot);
  if (watch) held.push(watchingText(watch));
  if (cannot - watch) held.push(`${n(cannot - watch, "post")} ${cannot - watch === 1 ? "has" : "have"} nothing I can read (no transcript, analysis or description), so I didn't guess ${cannot - watch === 1 ? "a caption" : "captions"}.`);
  if (c.toFix) held.push(`${n(c.toFix, "new caption")} ${c.toFix === 1 ? "breaks" : "break"} a platform rule. Edit ${c.toFix === 1 ? "it" : "them"} on the card to include ${c.toFix === 1 ? "it" : "them"}.`);
  if (failed) held.push(`${n(failed, "post")} couldn't be prepared. Ask again to retry ${failed === 1 ? "it" : "them"}.`);
  if (!c.toChange && held.length) return `I found ${n(c.posts, "post")} (${scope}), but I can't change any of them yet. ${held.join(" ")} Review them on the card; nothing changes until you decide.`;
  if (!c.toChange) return `I found ${n(c.posts, "post")} (${scope}), and none of them needs this change.`;
  const lead = `I found ${n(c.posts, "post")} (${scope}). ${what} on ${c.toChange === c.posts ? "all of them" : `${c.toChange} of them`}? Nothing changes until you approve.`;
  return held.length ? `${lead} ${held.join(" ")} The others ${c.moves ? "keep their original times" : "stay as they are"} if you approve.` : lead;
}

export interface HeldList {
  posts: number;
  outside: boolean;
  picked: readonly string[];
  accounts: readonly { id?: string; name: string; platform: string; allowed?: boolean }[];
  unlinked: { posts: number; platforms: readonly string[] };
  /** R1628: access can be allowed on this very card, so the words point there. */
  askOnCard?: boolean;
}

export const onAccount = (a: { name: string; platform: string }): string => `${a.name} (${platformName(a.platform)})`;

/** R1598: a list that shows nothing while posts matched leads with those posts and where they are, never "found none". */
export function heldListText(scope: string, h: HeldList): string {
  if (h.askOnCard) return heldListText(scope, { ...h, askOnCard: false }).replaceAll("Grant access in Review permissions", "Allow access on the card");
  const unlinked = h.unlinked.posts ? h.unlinked : undefined;
  if (h.outside) return outsidePickText(scope, { posts: h.posts, picked: h.picked, elsewhere: h.accounts.map((a) => ({ label: onAccount(a), allowed: a.allowed !== false })), unlinked });
  const sc = `${scope.charAt(0).toLowerCase()}${scope.slice(1)}`;
  const lead = `${h.posts === 1 ? "1 post matches" : `${h.posts} posts match`} (${sc})`;
  const bits: string[] = [];
  const barred = h.accounts.some((a) => a.allowed === false) ? h.accounts.filter((a) => a.allowed === false) : h.accounts;
  if (barred.length) bits.push(`${lead}, but ${h.posts === 1 ? "it is" : "they are"} on ${listOf(barred.slice(0, 4).map(onAccount))}${barred.length > 4 ? " and more" : ""}, which the agent isn't allowed to use yet. Grant access in Review permissions to include ${h.posts === 1 ? "it" : "them"}.`);
  else bits.push(`${lead}, but I can't show ${h.posts === 1 ? "it" : "them"} here.`);
  if (unlinked) bits.push(unlinkedText(unlinked));
  return bits.join(" ");
}
