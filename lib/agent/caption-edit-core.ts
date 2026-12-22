/**
 * R1565 Outlly Agent 2.0: how the agent changes the words of an existing post. Pure, so the preview, the bulk
 * service, undo and the tests share one reading. The rules:
 *  - add: the text goes before a clearly trailing hashtag block, else after the caption on its own paragraph. The
 *    caption itself is kept character for character: links, mentions, emoji and other scripts are never touched;
 *  - a caption that already has the text is left alone. "Already has" forgives case, spacing, trailing punctuation,
 *    http:// or https://, www. and a trailing slash, and nothing else: outlly.com/pricing is a different link;
 *  - remove and replace find the text with the same forgiving match and leave everything around it as it was;
 *  - a destination that would go over its platform's limit is flagged with what to do. Nothing is ever cut short.
 * Captions are stored per destination (PostTarget); YouTube's words are its description and X keeps its hashtags
 * inside the caption, the way the publishers read them (lib/posts/quick-edit.ts, lib/client/checks.ts).
 */
import { PLATFORM_META, type Platform } from "../domain";
import type { PostFormat } from "../formats";
import { copyLimitIssues } from "../posts/limits";
import { quickFields } from "../posts/quick-edit";

export type TextOp =
  | { kind: "append"; text: string }
  | { kind: "prepend"; text: string }
  | { kind: "remove"; text: string }
  | { kind: "replace"; find: string; with: string }
  | { kind: "set"; text: string };
export type TargetOp = TextOp | { kind: "add_hashtags"; tags: string[] } | { kind: "remove_hashtags"; tags: string[] } | { kind: "set_title"; text: string };
export type EditStatus = "changed" | "already" | "not_found";
export type EditField = "caption" | "description" | "hashtags" | "title";
export type TargetText = { platform: Platform; title?: string | null; caption?: string | null; description?: string | null; hashtags?: string | null; firstComment?: string | null; thread?: string | null };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Letters, digits and the marks that join them (Hindi vowel signs, accents written as two code points). */
const WORD = "\\p{L}\\p{M}\\p{N}";
const TAG = `#[${WORD}_]+`;
const END_PUNCT = /[\s.,!?;:…。！？]+$/u;
const isLinkish = (tok: string) => /^(?:https?:\/\/|www\.)/i.test(tok) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#]\S*)?$/i.test(tok);

/**
 * A pattern that finds `text` in a caption the forgiving way. Words are matched exactly (any case), runs of spaces
 * and line breaks count as one space, punctuation at the very end is optional, and a link may come with or without
 * its scheme, www. and trailing slash. The match never starts or ends inside a longer word or a longer link.
 */
export function textPattern(text: string): RegExp | null {
  const clean = text.trim().replace(END_PUNCT, "");
  if (!clean) return null;
  const toks = clean.split(/\s+/);
  const parts = toks.map((tok, i) => {
    if (!isLinkish(tok)) return esc(tok);
    const core = tok.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "");
    return `(?:https?://)?(?:www\\.)?${esc(core)}/?`;
  });
  const first = toks[0]!;
  const last = clean[clean.length - 1]!;
  const lead = new RegExp(`^[${WORD}]`, "u").test(first) ? `(?<![${WORD}@#./])` : "";
  const trail = new RegExp(`[${WORD}]$`, "u").test(last) ? `(?![${WORD}/])(?!\\.[${WORD}])` : "";
  return new RegExp(`${lead}${parts.join("\\s+")}${trail}`, "giu");
}

/** Does the caption already carry this text (see textPattern for what "already" forgives)? */
export function hasText(caption: string | null | undefined, text: string): boolean {
  const re = textPattern(text);
  return !!re && re.test(caption ?? "");
}

/**
 * The hashtags a caption clearly ends with: a last line (or lines) made only of hashtags, or two or more hashtags
 * in a row at the very end. One hashtag closing a sentence ("Loving this #summer") is part of the sentence.
 */
export function trailingHashtags(caption: string): { head: string; gap: string; block: string } | null {
  const m = caption.match(new RegExp(`((?:${TAG}[ \\t\\r\\n]*)+)$`, "u"));
  if (!m) return null;
  const block = m[1]!.replace(/\s+$/, "");
  const before = caption.slice(0, caption.length - m[1]!.length);
  const head = before.replace(/\s+$/, "");
  const gap = before.slice(head.length);
  const count = (block.match(new RegExp(TAG, "gu")) ?? []).length;
  const ownLine = !head || gap.includes("\n");
  if (!ownLine && count < 2) return null;
  // A hashtag glued to the word before it ("word#tag") is not a block.
  if (head && !gap) return null;
  return { head, gap, block };
}

/**
 * Takes every match out and closes the gap it leaves, only there: the words on each side keep their own spacing
 * everywhere else. A match that had a line to itself takes the line with it; one inside a sentence leaves one space.
 */
function cutSpans(cur: string, re: RegExp): string {
  let out = "";
  let at = 0;
  let m: RegExpExecArray | null;
  re.lastIndex = 0;
  while ((m = re.exec(cur))) {
    if (!m[0]) {
      re.lastIndex++;
      continue;
    }
    const left = out + cur.slice(at, m.index);
    const l = left.replace(/\s+$/, "");
    const rest = cur.slice(m.index + m[0].length);
    const r = rest.replace(/^\s+/, "");
    const lg = left.slice(l.length);
    const rg = rest.slice(0, rest.length - r.length);
    const gaps = lg + rg;
    const big = (x: string) => (x.match(/\n/g) ?? []).length >= 2;
    const sep = !l || !r || !gaps ? "" : !gaps.includes("\n") ? " " : big(lg) || big(rg) ? "\n\n" : "\n";
    out = l + sep;
    at = cur.length - r.length;
  }
  return out + cur.slice(at);
}

/** One text change on one caption. `status` says whether anything had to change. */
export function editText(current: string | null | undefined, op: TextOp): { text: string; status: EditStatus } {
  const cur = current ?? "";
  if (op.kind === "set") return { text: op.text, status: op.text === cur ? "already" : "changed" };
  if (op.kind === "append" || op.kind === "prepend") {
    const add = op.text.trim();
    if (!add || hasText(cur, add)) return { text: cur, status: "already" };
    if (!cur.trim()) return { text: add, status: "changed" };
    if (op.kind === "prepend") return { text: `${add}\n\n${cur.replace(/^\s+/, "")}`, status: "changed" };
    const tags = trailingHashtags(cur);
    if (!tags) return { text: `${cur.replace(/\s+$/, "")}\n\n${add}`, status: "changed" };
    const gap = tags.gap.includes("\n") ? tags.gap : "\n\n";
    return { text: tags.head ? `${tags.head}\n\n${add}${gap}${tags.block}` : `${add}\n\n${tags.block}`, status: "changed" };
  }
  const re = textPattern(op.kind === "remove" ? op.text : op.find);
  if (!re || !re.test(cur)) return { text: cur, status: "not_found" };
  re.lastIndex = 0;
  if (op.kind === "replace") {
    const next = cur.replace(re, () => op.with);
    return { text: next, status: next === cur ? "already" : "changed" };
  }
  // remove: the text and the punctuation that closed it; a line it had to itself goes with it.
  const cut = new RegExp(`${re.source}[.!?…]*`, "giu");
  const next = cutSpans(cur, cut);
  return { text: next, status: next === cur ? "already" : "changed" };
}

/** "#Outlly, outlly  #Launch" -> ["#Outlly", "#Launch"] (first spelling wins, order kept). */
export function parseTags(raw: string | readonly string[] | null | undefined): string[] {
  const list = typeof raw === "string" ? raw.split(/[\s,]+/) : [...(raw ?? [])];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of list) {
    const name = t.trim().replace(/^#+/, "");
    if (!name || !new RegExp(`^[${WORD}_]+$`, "u").test(name)) continue;
    const k = name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(`#${name}`);
  }
  return out;
}

const tagRe = (tag: string) => new RegExp(`(?<![${WORD}_&])${esc(tag)}(?![${WORD}_])`, "giu");

/** Add or remove hashtags in a hashtags field (space separated) or inside a caption (X). Order and the rest are kept. */
export function editTags(current: string | null | undefined, tags: readonly string[], mode: "add" | "remove", inline: boolean): { text: string; status: EditStatus } {
  const cur = current ?? "";
  const want = parseTags(tags);
  if (!want.length) return { text: cur, status: "already" };
  if (mode === "add") {
    const missing = want.filter((t) => !tagRe(t).test(cur));
    if (!missing.length) return { text: cur, status: "already" };
    const add = missing.join(" ");
    if (!cur.trim()) return { text: add, status: "changed" };
    if (!inline) return { text: `${cur.replace(/\s+$/, "")} ${add}`, status: "changed" };
    const block = trailingHashtags(cur);
    return { text: block ? `${cur.replace(/\s+$/, "")} ${add}` : `${cur.replace(/\s+$/, "")}\n\n${add}`, status: "changed" };
  }
  let next = cur;
  for (const t of want) next = next.replace(tagRe(t), "");
  if (next === cur) return { text: cur, status: "not_found" };
  if (inline) {
    next = cur;
    for (const t of want) next = cutSpans(next, tagRe(t));
  }
  return { text: inline ? next : next.split(/\s+/).filter(Boolean).join(" "), status: "changed" };
}

/** The field the publisher reads this destination's words from. */
export function bodyField(t: TargetText): "caption" | "description" {
  if (quickFields(t.platform).body === "description") return "description";
  return !(t.caption ?? "").trim() && (t.description ?? "").trim() ? "description" : "caption";
}

export type PlannedEdit = {
  field: EditField;
  before: string;
  after: string;
  /** change = will be written; already / not_found = nothing to do; flagged = it would break a platform rule; unsupported = this place has no such field. */
  status: "change" | "already" | "not_found" | "flagged" | "unsupported";
  message: string | null;
};

const none = (field: EditField, before: string, status: PlannedEdit["status"], message: string | null = null): PlannedEdit => ({ field, before, after: before, status, message });

/**
 * The one change an operation makes to one destination, checked against that platform's limits with the SAME rule
 * booking uses (lib/posts/limits.ts copyLimitIssues). Over the limit is flagged, never shortened.
 */
export function planTargetEdit(t: TargetText, op: TargetOp, format: PostFormat = "video"): PlannedEdit {
  const meta = PLATFORM_META[t.platform];
  const fields = quickFields(t.platform);
  let field: EditField;
  let out: { text: string; status: EditStatus };
  if (op.kind === "set_title") {
    field = "title";
    if (!fields.title) return none("title", t.title ?? "", "unsupported", `${meta.name} posts have no title.`);
    out = { text: op.text, status: op.text === (t.title ?? "") ? "already" : "changed" };
  } else if (op.kind === "add_hashtags" || op.kind === "remove_hashtags") {
    const mode = op.kind === "add_hashtags" ? "add" : "remove";
    if (fields.hashtags) {
      field = "hashtags";
      // A hashtag already written inside the caption counts as there.
      const body = t[bodyField(t)] ?? "";
      const tags = mode === "add" ? parseTags(op.tags).filter((x) => !tagRe(x).test(body)) : parseTags(op.tags);
      out = tags.length ? editTags(t.hashtags, tags, mode, false) : { text: t.hashtags ?? "", status: "already" };
      if (mode === "remove" && out.status === "not_found") {
        const inBody = editTags(body, op.tags, "remove", true);
        if (inBody.status === "changed") {
          field = bodyField(t);
          out = inBody;
        }
      }
    } else {
      field = bodyField(t);
      out = editTags(t[field], op.tags, mode, true);
    }
  } else {
    field = bodyField(t);
    out = editText(t[field], op);
  }
  const before = t[field] ?? "";
  if (out.status !== "changed") return none(field, before, out.status);
  const next: TargetText = { ...t, [field]: out.text };
  const was = copyLimitIssues(t, format).length;
  const issues = copyLimitIssues(next, format);
  // Only a limit this change breaks (or makes worse) stops it; a post that was already over is not this edit's doing
  // when the edit makes it shorter.
  if (issues.length && (issues.length > was || out.text.length > before.length)) {
    return { field, before, after: out.text, status: "flagged", message: `${issues[0]!.message} Nothing was cut. Use shorter text, or edit this post by hand.` };
  }
  return { field, before, after: out.text, status: "change", message: null };
}

/** What an operation does, in the words shown on the preview card. */
export function describeOp(op: TargetOp): string {
  const q = (s: string) => `"${s.trim().replace(/\s+/g, " ").slice(0, 200)}"`;
  switch (op.kind) {
    case "append":
      return `Add ${q(op.text)} to the end of each caption`;
    case "prepend":
      return `Add ${q(op.text)} to the start of each caption`;
    case "remove":
      return `Remove ${q(op.text)} from each caption`;
    case "replace":
      return `Replace ${q(op.find)} with ${q(op.with)} in each caption`;
    case "set":
      return `Set the caption to ${q(op.text)}`;
    case "add_hashtags":
      return `Add ${parseTags(op.tags).join(" ")} to the hashtags`;
    case "remove_hashtags":
      return `Remove ${parseTags(op.tags).join(" ")} from the hashtags`;
    case "set_title":
      return `Set the title to ${q(op.text)}`;
  }
}
