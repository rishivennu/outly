import { z } from "zod";
import { cleanKeywords, keywordHit, normalize } from "../auto-replies/core";

/*
 * R1481: "Hide replies that contain any of these words" on a connected Threads account, the pure part.
 * Off by default. Matching is the auto-replies keyword match (whole word or phrase, not case sensitive).
 * Only replies the rule hid are listed, so switching it off (or dropping a word) shows exactly those again.
 */

export const AUTO_HIDE = {
  words: 30,
  wordChars: 60,
  /** The newest auto-hidden replies kept; past it the oldest drop off the list (they stay hidden on Threads). */
  remembered: 200,
  /** The background check of an account's newest posts, at most this often. */
  everyMs: 3 * 60_000,
  /** Newest posts read by the background check and by "Check now". */
  sweepPosts: 3,
  checkPosts: 5,
} as const;

export interface HiddenReply {
  id: string;
  mediaId: string;
  word: string;
  text: string;
  author: string;
  at: number;
}

export interface AutoHideRule {
  on: boolean;
  words: string[];
  hidden: HiddenReply[];
  /** Last background or "Check now" read of the account's posts (ms). */
  checkedAt: number | null;
}

export const EMPTY_RULE: AutoHideRule = { on: false, words: [], hidden: [], checkedAt: null };

export const autoHideAction = z
  .object({
    accountId: z.string().regex(/^c[a-z0-9]{20,}$/, "Unknown account"),
    action: z.enum(["check", "unhide"]),
    replyId: z.string().regex(/^[\w.-]{1,200}$/, "Unknown reply").optional(),
  })
  .strict();

/** Trimmed, no repeats ignoring case, at most AUTO_HIDE.words. */
export function cleanWords(list: readonly string[]): string[] {
  return cleanKeywords(list.map((w) => w.slice(0, AUTO_HIDE.wordChars))).slice(0, AUTO_HIDE.words);
}

/** The rule word this reply contains, or null. An off rule matches nothing. */
export function hideHit(rule: Pick<AutoHideRule, "on" | "words">, text: string): string | null {
  return rule.on && rule.words.length ? keywordHit(text, rule.words) : null;
}

/** Hidden replies whose word the rule no longer has (or all of them once it is off): these are shown again. */
export function toUnhide(rule: AutoHideRule): HiddenReply[] {
  if (!rule.on) return rule.hidden;
  const keep = new Set(rule.words.map(normalize));
  return rule.hidden.filter((h) => !keep.has(normalize(h.word)));
}

export function remember(list: readonly HiddenReply[], h: HiddenReply): HiddenReply[] {
  return [h, ...list.filter((x) => x.id !== h.id)].slice(0, AUTO_HIDE.remembered);
}

export function parseRule(raw: string | null | undefined): AutoHideRule {
  if (!raw) return { ...EMPTY_RULE };
  try {
    const o = JSON.parse(raw) as Partial<AutoHideRule>;
    const hidden = Array.isArray(o.hidden)
      ? o.hidden
          .filter((h): h is HiddenReply => !!h && typeof h.id === "string" && typeof h.word === "string")
          .map((h) => ({ id: h.id, mediaId: String(h.mediaId ?? ""), word: h.word, text: String(h.text ?? "").slice(0, 300), author: String(h.author ?? ""), at: Number(h.at) || 0 }))
          .slice(0, AUTO_HIDE.remembered)
      : [];
    return { on: o.on === true, words: Array.isArray(o.words) ? cleanWords(o.words.filter((w): w is string => typeof w === "string")) : [], hidden, checkedAt: typeof o.checkedAt === "number" ? o.checkedAt : null };
  } catch {
    return { ...EMPTY_RULE };
  }
}

/** Due for the background check: on with words, or unhides left over from a failed save, and not read in the last AUTO_HIDE.everyMs. */
export function sweepDue(rule: AutoHideRule, now: number): boolean {
  const work = (rule.on && rule.words.length > 0) || toUnhide(rule).length > 0;
  return work && (rule.checkedAt === null || now - rule.checkedAt >= AUTO_HIDE.everyMs);
}
