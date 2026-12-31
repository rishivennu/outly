import { ApiError } from "./api";
import type { CaptionPlan, Detection, Merged, Version } from "../captions/multilingual-core";
import type { RewriteAnswer } from "../captions/rewrite-post";
import type { Platform } from "../domain";

/** R1607: the calendar's Captions sheet, talking to POST /api/captions/post. Pure apart from the error type. */

export type SheetPlace = {
  targetId: string;
  platform: Platform;
  before: string;
  after: string;
  hashtags: string;
  status: "write" | "kept" | "out" | "applied" | "conflict" | "same" | "failed" | "empty";
  hashtagsBefore?: string;
  why?: string;
  merged?: boolean;
  tagsChange?: boolean;
};
export type SheetAnswer =
  | { status: "needs_language"; det: Detection | null }
  | { status: "no_source" }
  | { status: "ok"; main: string; languages: string[]; versions: Version[]; rows: SheetPlace[]; charged: boolean; applied: number; merged?: Merged | null; mergeFailed?: boolean; /** R1628: these rows are a rewrite in one language: applied through /api/captions/rewrite. */ rewrite?: boolean };

/** "keep" = the languages already on the post (or the creator's default). */
export type SheetLanguages = { kind: "keep" } | { kind: "plan"; plan: CaptionPlan };
export type ApplyMode = "fill" | "replace";

export function sheetBody(o: { postId: string; languages: SheetLanguages; pick?: string; apply?: boolean; mode?: ApplyMode; merge?: boolean }) {
  return {
    postId: o.postId,
    ...(o.languages.kind === "plan" ? { plan: o.languages.plan } : {}),
    ...(o.pick ? { pick: o.pick } : {}),
    ...(o.apply ? { apply: true } : {}),
    // The preview shows what Replace would change, so it is sent with the preview too.
    ...(o.mode === "replace" ? { replace: true } : {}),
    ...(o.merge ? { merge: true } : {}),
  };
}

export const PLACE_STATUS: Record<SheetPlace["status"], string> = {
  write: "Will change",
  kept: "Your own words, kept",
  out: "Already sent, not changed",
  applied: "Updated",
  conflict: "Changed since, left as it is",
  same: "Already in this language",
  failed: "Didn't come out right, not changed",
  empty: "No caption here yet",
};

/** R1628: a rewrite preview in the sheet's own shape. */
export const rewriteSheet = (a: Extract<RewriteAnswer, { status: "ok" }>): SheetAnswer => ({
  status: "ok",
  main: a.language,
  languages: [a.language],
  versions: [],
  charged: a.charged,
  applied: 0,
  rewrite: true,
  rows: a.rows.map((r) => ({ targetId: r.targetId, platform: r.platform, before: r.before, after: r.after, hashtags: r.hashtags ?? r.hashtagsBefore, hashtagsBefore: r.hashtagsBefore, status: r.status, ...(r.hashtags !== undefined && r.hashtags !== r.hashtagsBefore ? { tagsChange: true } : {}) })),
});
/** What Apply sends: only the places that change, each with what it held in the preview. */
export const rewriteSave = (rows: readonly SheetPlace[]) =>
  rows
    .filter((r) => r.status === "write" && (r.after !== r.before || !!r.tagsChange))
    .map((r) => ({ targetId: r.targetId, before: r.before, after: r.after, ...(r.tagsChange ? { hashtagsBefore: r.hashtagsBefore ?? "", hashtags: r.hashtags } : {}) }));

/** What the Apply button would change: the places marked write whose words or hashtags differ. Fill missing keeps the creator's own words. */
export const toChange = (rows: readonly SheetPlace[]) => rows.filter((r) => r.status === "write" && (r.after !== r.before || !!r.tagsChange)).length;

/** An error in plain words: out of AI requests, a plan limit, offline, or the server's own message. */
export function sheetError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 402) return e.message || "You're out of AI requests for now. Captions can still be written by hand.";
    if (e.status === 429) return e.message || "Too many tries just now. Wait a minute and try again.";
    return e.message || "That didn't go through. Try again.";
  }
  return "Couldn't reach Outlly. Check your connection and try again.";
}
