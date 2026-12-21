/**
 * R1552 (12-21): the pure rules behind the redesigned Auto-replies page: which automations need attention and why,
 * the filter, search and sort of the management grid, the comment-to-tap conversion with honest denominators, the
 * four delivery states of the Recent activity panel, and the overlap check of the builder. No React, no database, so
 * every rule here is unit tested (tests/round-1552-auto-replies-redesign.test.ts).
 */
import { cleanKeywords, normalize, type HitView, type PostMode, type RuleView } from "./core";

/* ------------------------------------------------------------------ health */

export type RuleHealth = "active" | "paused" | "attention" | "restricted";

export interface HealthView {
  state: RuleHealth;
  label: string;
  /** Why it needs attention or is restricted, in plain words; null when it simply runs or is off. */
  why: string | null;
  /** Where the creator fixes it, when a page can. */
  fix: { label: string; href: string } | null;
  /** What it comes from, so a cause the page already names once (the plan, a signed-out account) is not repeated per card. */
  cause: "plan" | "account" | "failures" | null;
}

/** Failed answers at or above this share of the matched ones (with at least FAIL_MIN failures) flag an automation. */
export const FAIL_SHARE = 0.25;
export const FAIL_MIN = 3;

/**
 * One state per automation, the most urgent first: the plan or switch closes it (restricted), its account is signed out
 * (attention), many of its answers failed (attention), else on or off. Never two warnings for the same cause.
 */
export function ruleHealth(r: Pick<RuleView, "active" | "socialAccountId" | "stats">, ctx: { allowed: boolean; lostAccounts: ReadonlySet<string> }): HealthView {
  if (!ctx.allowed) return { state: "restricted", label: "Restricted", why: "Your plan does not include auto-replies right now, so nothing is sent.", fix: { label: "See plans", href: "/billing" }, cause: "plan" };
  if (ctx.lostAccounts.has(r.socialAccountId)) return { state: "attention", label: "Needs attention", why: "Instagram signed this account out. Reconnect it so replies can go out again.", fix: { label: "Reconnect", href: "/accounts" }, cause: "account" };
  const { failed, matched } = r.stats;
  if (r.active && failed >= FAIL_MIN && matched > 0 && failed / matched >= FAIL_SHARE)
    return { state: "attention", label: "Needs attention", why: `${failed.toLocaleString("en-US")} of ${matched.toLocaleString("en-US")} answers were not sent. Open the activity to see why.`, fix: null, cause: "failures" };
  return r.active ? { state: "active", label: "Active", why: null, fix: null, cause: null } : { state: "paused", label: "Paused", why: null, fix: null, cause: null };
}

/* ------------------------------------------------------------------ filter, search, sort */

export const RULE_FILTERS = ["all", "active", "paused", "attention"] as const;
export type RuleFilter = (typeof RULE_FILTERS)[number];
export const RULE_FILTER_LABEL: Record<RuleFilter, string> = { all: "All", active: "Active", paused: "Paused", attention: "Needs attention" };

export const RULE_SORTS = ["recent", "performance", "created"] as const;
export type RuleSort = (typeof RULE_SORTS)[number];
export const RULE_SORT_LABEL: Record<RuleSort, string> = { recent: "Recent activity", performance: "Performance", created: "Newest first" };

export const isRuleFilter = (x: unknown): x is RuleFilter => typeof x === "string" && (RULE_FILTERS as readonly string[]).includes(x);
export const isRuleSort = (x: unknown): x is RuleSort => typeof x === "string" && (RULE_SORTS as readonly string[]).includes(x);

/** Restricted automations count as needing attention in the filter: both want the creator to act. */
export function matchesFilter(state: RuleHealth, f: RuleFilter): boolean {
  if (f === "all") return true;
  if (f === "attention") return state === "attention" || state === "restricted";
  return state === f;
}

/** Search reads the name, the keywords, the post title and the account's username, accents and case ignored. */
export function matchesQuery(r: Pick<RuleView, "name" | "keywords" | "mediaTitle">, username: string, q: string): boolean {
  const needle = normalize(q);
  if (!needle) return true;
  return [r.name, ...r.keywords, r.mediaTitle ?? "", username].some((s) => normalize(s).includes(needle));
}

const time = (s: string | null | undefined) => (s ? Date.parse(s) || 0 : 0);

/** Recent activity: last match first, never-matched last (newest made first among them). Performance: messages then taps. */
export function sortRules<R extends Pick<RuleView, "id" | "createdAt" | "stats">>(rules: readonly R[], by: RuleSort): R[] {
  const out = [...rules];
  const created = (a: R, b: R) => time(b.createdAt) - time(a.createdAt) || a.id.localeCompare(b.id);
  if (by === "created") return out.sort(created);
  if (by === "recent") return out.sort((a, b) => time(b.stats.lastAt) - time(a.stats.lastAt) || created(a, b));
  return out.sort((a, b) => b.stats.dms - a.stats.dms || b.stats.clicks - a.stats.clicks || b.stats.matched - a.stats.matched || created(a, b));
}

/* ------------------------------------------------------------------ conversion */

/**
 * A stage-to-stage rate as a whole percent, or null when it cannot be told: nothing reached the earlier stage, or a
 * count is missing. Capped at 100 so a stage counted differently can never read as more than everyone.
 */
export function stageRate(part: number | null | undefined, whole: number | null | undefined): number | null {
  if (part == null || whole == null || !Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0 || part < 0) return null;
  return Math.round((Math.min(part, whole) / whole) * 100);
}

export const rateWords = (rate: number | null) => (rate === null ? "Not available yet" : `${rate}%`);

export interface FlowStage {
  label: string;
  /** null when this count is not known (an answer read before unique taps were counted). */
  value: number | null;
  /** The rate from the stage before; null on the first stage and when it cannot be told. */
  rate: number | null;
}

/**
 * Comments matched, then messages sent, then people who tapped. The last stage counts messages tapped at least once
 * (unique), so a person tapping three times is one conversion; total taps are shown apart.
 */
export function ruleFlow(s: Pick<RuleView["stats"], "matched" | "dms" | "tapped">): FlowStage[] {
  const tapped = typeof s.tapped === "number" ? s.tapped : null;
  return [
    { label: "Comments matched", value: s.matched, rate: null },
    { label: "Messages sent", value: s.dms, rate: stageRate(s.dms, s.matched) },
    { label: "Tapped the button", value: tapped, rate: stageRate(tapped, s.dms) },
  ];
}

/* ------------------------------------------------------------------ delivery */

export const DELIVERY = ["delivered", "pending", "failed", "skipped"] as const;
export type Delivery = (typeof DELIVERY)[number];
export const DELIVERY_LABEL: Record<Delivery, string> = { delivered: "Delivered", pending: "Pending", failed: "Failed", skipped: "Skipped" };
export const DELIVERY_TONE: Record<Delivery, "ok" | "idle" | "bad" | "warn"> = { delivered: "ok", pending: "idle", failed: "bad", skipped: "warn" };

/** The engine's six answer states folded into the four a creator reads. "Too late" (past Instagram's window) is skipped, not failed. */
export function deliveryOf(status: string): Delivery {
  if (status === "sent") return "delivered";
  if (status === "failed") return "failed";
  if (status === "expired" || status === "skipped") return "skipped";
  return "pending";
}

export const ACTIVITY_FILTERS = ["all", ...DELIVERY] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

/** What each part of one answer did, in order: the public reply, then the message, then taps. */
export function hitActions(h: Pick<HitView, "dmStatus" | "replyStatus" | "clicks">): string[] {
  const out: string[] = [];
  if (h.replyStatus === "sent") out.push("Public reply posted");
  else if (h.replyStatus === "failed") out.push("Public reply not posted");
  else if (h.replyStatus === "unknown") out.push("Public reply not confirmed by Instagram");
  if (h.dmStatus === "sent") out.push("Message sent");
  else if (h.dmStatus === "failed") out.push("Message not sent");
  else if (h.dmStatus === "unknown") out.push("Message not confirmed by Instagram");
  if (h.clicks > 0) out.push(h.clicks === 1 ? "Button tapped once" : `Button tapped ${h.clicks.toLocaleString("en-US")} times`);
  return out;
}

/**
 * Whether Outlly tries the answer again by itself. A waiting answer with attempts behind it is being retried with a
 * back-off; a failed, skipped or delivered one is final (permanent refusals are never retried blindly).
 */
export function retryWords(h: Pick<HitView, "status" | "attempts">): string {
  if (h.status === "pending" || h.status === "sending") return (h.attempts ?? 0) > 0 ? "Outlly is trying again on its own, with a pause between tries." : "Waiting to send.";
  if (h.status === "failed") return "Not retried: Instagram refused it, so sending again would fail the same way.";
  if (h.status === "expired") return "Not retried: Instagram only allows a private reply within 7 days of the comment.";
  if (h.status === "skipped") return "Not retried: this comment was skipped on purpose.";
  return "Nothing left to send.";
}

/* ------------------------------------------------------------------ keyboard */

/** Arrow keys, Home and End along a radio group: the option a key moves to (wrapping), or null for any other key. */
export function radioStep<T>(list: readonly T[], value: T, key: string): T | null {
  if (!list.length) return null;
  const i = Math.max(0, list.indexOf(value));
  const to = ({ ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: list.length - 1 } as Record<string, number>)[key];
  return to === undefined ? null : list[(to + list.length) % list.length]!;
}

/* ------------------------------------------------------------------ overlap */

export interface OverlapCandidate {
  id: string;
  socialAccountId: string;
  postMode: PostMode;
  mediaId: string | null;
  keywords: string[];
  active: boolean;
}

/** Two automations can catch the same comment when they watch the same account and post and share a word (or one takes any comment). */
export function overlapping<R extends OverlapCandidate & { name: string }>(draft: Omit<OverlapCandidate, "id" | "active">, rules: readonly R[], selfId: string | null = null): R[] {
  const words = new Set(cleanKeywords(draft.keywords).map(normalize));
  const posts = (r: Pick<OverlapCandidate, "postMode" | "mediaId">) => (r.postMode === "specific" ? r.mediaId : r.postMode);
  const samePosts = (r: OverlapCandidate) => {
    if (draft.postMode === "any" || r.postMode === "any") return true;
    if (draft.postMode === "next" || r.postMode === "next") return draft.postMode === r.postMode;
    return !!draft.mediaId && posts(r) === posts(draft);
  };
  return rules.filter((r) => {
    if (r.id === selfId || !r.active || r.socialAccountId !== draft.socialAccountId || !samePosts(r)) return false;
    if (!words.size || !r.keywords.length) return true;
    return r.keywords.some((k) => words.has(normalize(k)));
  });
}

/** The name a duplicate gets, inside the name limit. */
export function copyName(name: string, fallback: string, max = 60): string {
  const base = (name.trim() || fallback).replace(/^Copy of /, "");
  return `Copy of ${base}`.slice(0, max).trim();
}
