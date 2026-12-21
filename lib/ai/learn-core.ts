/**
 * R1544 + R1545: Outlly learns from what the creator does with its captions. Each launch compares Outlly's caption
 * with the one that went out (kept as is, edited, or replaced by their own words), and each Regenerate caption says
 * why the last one was turned down. A habit seen again and again (they always cut it shorter, always take the emoji
 * out, always delete "Ready to...") becomes a rule for the next caption, and a phrase deleted from two captions is
 * never written again. Old signals count less (half as much every HALF_LIFE_DAYS), so a changed habit wins.
 * Pure: tested in tests/round-1543-voice-learning.test.ts.
 */
import { bodyOf } from "./voice-profile-core";
import { contentWords } from "./grounding-core";

export type SignalKind = "generated" | "regenerated" | "published" | "edited" | "replaced";

export interface CaptionSignalIn {
  kind: SignalKind;
  aiText: string | null;
  finalText: string | null;
  reason: string | null;
  at: Date | string | number;
}

export interface Learned {
  /** Plain rules for the prompt. */
  rules: string[];
  /** Phrases the creator deleted from two or more captions. */
  avoid: string[];
  /** Signals the rules came from (launches and redos), for the settings page. */
  from: number;
}

export const LEARNED_EMPTY: Learned = { rules: [], avoid: [], from: 0 };

/** The most recent signals the learner reads. */
export const LEARN_WINDOW = 40;
export const HALF_LIFE_DAYS = 45;
/** A habit needs this much (decayed) weight, and over half of the launches it could show in. */
const MIN_WEIGHT = 2.5;

const EMOJI = /\p{Extended_Pictographic}/u;
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** Word-level edit distance over the longer caption's length: 0 the same words, 1 nothing in common. */
export function editRatio(a: string, b: string): number {
  const x = words(a).slice(0, 300);
  const y = words(b).slice(0, 300);
  if (!x.length && !y.length) return 0;
  if (!x.length || !y.length) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.round((prev[y.length] / Math.max(x.length, y.length)) * 100) / 100;
}

/** What a launch says: kept as is, edited, or replaced (most of the words gone: the creator wrote their own). */
export function launchKind(ai: string, final: string): "published" | "edited" | "replaced" {
  const r = editRatio(bodyOf(ai), bodyOf(final));
  return r === 0 ? "published" : r < 0.7 ? "edited" : "replaced";
}

export interface EditTraits {
  shorter: boolean;
  longer: boolean;
  droppedEmoji: boolean;
  droppedQuestion: boolean;
  droppedTags: boolean;
  lowercased: boolean;
  /** Two- and three-word phrases taken out (and not put back anywhere in the final caption). */
  removed: string[];
}

const STOPISH = new Set(["the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "is", "it", "this", "that", "you", "your", "my", "i", "we", "with", "at", "be", "so"]);

function phrases(s: string): Set<string> {
  const w = words(s);
  const out = new Set<string>();
  for (const n of [2, 3])
    for (let i = 0; i + n <= w.length; i++) {
      const g = w.slice(i, i + n);
      if (g.every((t) => STOPISH.has(t))) continue;
      if (!contentWords(g.join(" ")).length && n === 2) continue;
      out.add(g.join(" "));
    }
  return out;
}

/** What the creator changed in Outlly's caption. */
export function editTraits(ai: string, final: string): EditTraits {
  const a = bodyOf(ai);
  const f = bodyOf(final);
  const keep = phrases(f);
  const fw = new Set(words(f));
  const removed = [...phrases(a)].filter((p) => !keep.has(p) && p.split(" ").some((t) => !fw.has(t)));
  return {
    shorter: f.length <= a.length * 0.75,
    longer: f.length >= a.length * 1.3,
    droppedEmoji: EMOJI.test(a) && !EMOJI.test(f),
    droppedQuestion: /\?\s*\p{Extended_Pictographic}*\s*$/u.test(a) && !f.includes("?"),
    droppedTags: /(^|\s)#[\p{L}\p{N}_]+/u.test(ai) && !/(^|\s)#[\p{L}\p{N}_]+/u.test(final),
    lowercased: /\p{Lu}/u.test(a) && /\p{Ll}/u.test(f) && !/\p{Lu}/u.test(f),
    removed,
  };
}

/** `a` ends with every word of `b` but its last ("save this for" and "this for later"). */
function joins(a: string, b: string) {
  const x = a.split(" ");
  const y = b.split(" ");
  return y.length >= 2 && x.length >= y.length - 1 && x.slice(x.length - (y.length - 1)).join(" ") === y.slice(0, -1).join(" ");
}

const weightAt = (at: CaptionSignalIn["at"], now: number) => {
  const t = at instanceof Date ? at.getTime() : typeof at === "number" ? at : Date.parse(at);
  const days = Math.max(0, (now - (Number.isFinite(t) ? t : now)) / 86_400_000);
  return Math.pow(0.5, days / HALF_LIFE_DAYS);
};

const REASON_RULE: Record<string, string> = {
  generic: "They often turn captions down as too generic: always build the first line on something only this video has.",
  wrong: "They often say the caption missed the point: work out what a viewer leaves with before writing.",
  long: "They often find captions too long: keep it short.",
  salesy: "They often find captions too salesy: no hype, no selling, talk like a person.",
  tone: "They often say it does not sound like them: stay close to their own captions.",
};

/** The rules the creator's recent signals add up to (newest first or not, it does not matter). */
export function learn(signals: readonly CaptionSignalIn[], now: number = Date.now()): Learned {
  const recent = [...signals].sort((a, b) => weightAt(b.at, now) - weightAt(a.at, now)).slice(0, LEARN_WINDOW);
  const edits = recent.filter((s) => (s.kind === "edited" || s.kind === "published") && s.aiText && s.finalText);
  const tally = { shorter: 0, longer: 0, droppedEmoji: 0, droppedQuestion: 0, droppedTags: 0, lowercased: 0 };
  let base = 0;
  let emojiBase = 0;
  let questionBase = 0;
  let tagBase = 0;
  let capsBase = 0;
  const removed = new Map<string, { w: number; n: number }>();
  for (const s of edits) {
    const w = weightAt(s.at, now);
    const t = editTraits(s.aiText!, s.finalText!);
    base += w;
    if (EMOJI.test(s.aiText!)) emojiBase += w;
    if (/\?\s*\p{Extended_Pictographic}*\s*$/u.test(bodyOf(s.aiText!))) questionBase += w;
    if (/(^|\s)#[\p{L}\p{N}_]+/u.test(s.aiText!)) tagBase += w;
    if (/\p{Lu}/u.test(s.aiText!)) capsBase += w;
    for (const k of Object.keys(tally) as (keyof typeof tally)[]) if (t[k]) tally[k] += w;
    for (const p of t.removed) {
      const r = removed.get(p) ?? { w: 0, n: 0 };
      removed.set(p, { w: r.w + w, n: r.n + 1 });
    }
  }
  const habit = (hit: number, of: number) => hit >= MIN_WEIGHT && hit > of / 2;
  const rules: string[] = [];
  if (habit(tally.shorter, base)) rules.push("They cut Outlly's captions shorter: write about two thirds of what you would.");
  else if (habit(tally.longer, base)) rules.push("They add to Outlly's captions: write a little more, with one more real detail.");
  if (habit(tally.droppedEmoji, emojiBase)) rules.push("They take the emoji out: use none.");
  if (habit(tally.droppedQuestion, questionBase)) rules.push("They delete the closing question: end on a statement.");
  if (habit(tally.droppedTags, tagBase)) rules.push("They remove hashtags: keep them out of the caption.");
  if (habit(tally.lowercased, capsBase)) rules.push("They rewrite in lowercase: no capitals.");
  // R1545: why they turned captions down.
  const reasons = new Map<string, number>();
  for (const s of recent) if (s.kind === "regenerated" && s.reason && REASON_RULE[s.reason]) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + weightAt(s.at, now));
  for (const [r, w] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) if (w >= 1.5) rules.push(REASON_RULE[r]);
  // A phrase taken out of two captions, longest first, never a piece of one already kept; overlapping pieces of one
  // longer phrase ("save this for" + "this for later") join back into it.
  const avoid: string[] = [];
  for (const [p] of [...removed.entries()].filter(([, r]) => r.n >= 2 && r.w >= 1.2).sort((a, b) => b[0].split(" ").length - a[0].split(" ").length || b[1].w - a[1].w)) {
    if (avoid.some((x) => x.includes(p) || p.includes(x))) continue;
    const at = avoid.findIndex((x) => joins(x, p) || joins(p, x));
    if (at >= 0) {
      const x = avoid[at];
      const xs = x.split(" ");
      const ps = p.split(" ");
      avoid[at] = joins(x, p) ? `${x} ${ps[ps.length - 1]}` : `${ps.slice(0, ps.length - (xs.length - 1)).join(" ")} ${x}`;
    }
    else avoid.push(p);
    if (avoid.length >= 12) break;
  }
  const from = edits.length + [...recent].filter((s) => s.kind === "regenerated" || s.kind === "replaced").length;
  return { rules: rules.slice(0, 6), avoid, from };
}

export function parseLearned(raw: string | null | undefined): Learned {
  if (!raw) return { ...LEARNED_EMPTY, rules: [], avoid: [] };
  try {
    const o = JSON.parse(raw) as Partial<Learned>;
    const list = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && !!s.trim()).map((s) => s.slice(0, 200)).slice(0, max) : []);
    return { rules: list(o.rules, 8), avoid: list(o.avoid, 20), from: typeof o.from === "number" && o.from >= 0 ? Math.floor(o.from) : 0 };
  } catch {
    return { ...LEARNED_EMPTY, rules: [], avoid: [] };
  }
}
