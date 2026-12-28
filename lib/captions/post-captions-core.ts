import type { Platform } from "../domain";
import { captionRoom, cleanTags, combinedText, defaultChoice, fitTags, sentenceFit, sourceFor, type CaptionPlan, type MultiMeta, type PublishChoice, type Version } from "./multilingual-core";

/**
 * R1602: the pure half of lib/captions/post-captions.ts, the one place every surface (Batch, Clipper, Editor,
 * scheduled posts, the planner, the Agent) turns a post's caption versions into each destination's words.
 */

const base = (c: string | null | undefined) => (c ?? "").trim().toLowerCase().split("-")[0] ?? "";

export interface PlaceCopy {
  platform: Platform;
  choice: PublishChoice;
  caption: string;
  hashtags: string;
  /** The versions in `caption` ("te", "en"). */
  langs: string[];
  /** Why the place fell back to one version, when it did. */
  why?: string;
}

/** One destination's words from the versions: its saved choice, else the default for the plan. Main version first in `versions`. */
export function copyFor(p: Platform, versions: readonly Version[], plan: CaptionPlan | null | undefined, saved?: PublishChoice): PlaceCopy | null {
  const vs = versions.filter((v) => v.text.trim());
  const main = vs[0];
  if (!main) return null;
  const choice = saved ?? defaultChoice(p, plan, vs);
  const src = sourceFor(p, choice, vs, { text: main.text, lang: base(main.lang) });
  if (src.combined) {
    const c = src.combined;
    // X keeps its tags inside the words (no hashtag field).
    return { platform: p, choice, caption: p === "x" ? combinedText(c) : c.text, hashtags: p === "x" ? "" : c.tags, langs: c.langs, ...(c.why ? { why: c.why } : {}) };
  }
  const v = vs.find((x) => base(x.lang) === src.lang) ?? main;
  const text = sentenceFit(p, v.text, captionRoom(p));
  return { platform: p, choice, caption: text, hashtags: p === "x" ? "" : fitTags(p, cleanTags(v.tags ?? "")).join(" "), langs: [base(v.lang)] };
}

/** Every place's words, and the choice each one used (saved in storyMeta "ml" so the next edit starts from it). */
export function copiesFor(platforms: readonly Platform[], versions: readonly Version[], plan: CaptionPlan | null | undefined, publish: MultiMeta["publish"] = {}): PlaceCopy[] {
  return platforms.map((p) => copyFor(p, versions, plan, publish[p])).filter((c): c is PlaceCopy => !!c);
}

/**
 * The versions a MultiMeta holds, in the order asked (main first); a language with no text is left out. Null when one
 * of the asked languages is missing, so the caller knows it must write.
 */
export function storedVersions(ml: MultiMeta | null | undefined, languages: readonly string[]): Version[] | null {
  if (!ml) return null;
  const out: Version[] = [];
  for (const l of languages) {
    const v = ml.versions[base(l)];
    if (!v?.text.trim()) return null;
    out.push({ lang: base(l), text: v.text, tags: v.tags });
  }
  return out.length ? out : null;
}

/**
 * Whether a destination's words are the creator's own: real words (not empty, a file name or a stub) that they typed
 * by hand, or that a post with no Outlly caption state holds (an older draft, the API, Android), or that a post in
 * "Write my own" mode holds. Those are kept unless the creator asked to replace them.
 */
export function creatorWords(o: { realWords: boolean; editedHere: boolean; hasMeta: boolean; ownMode: boolean }): boolean {
  return o.realWords && (o.editedHere || !o.hasMeta || o.ownMode);
}

const LANG_WORD: Record<string, string> = { telugu: "te", telgu: "te", hindi: "hi", tamil: "ta", english: "en", kannada: "kn", malayalam: "ml", marathi: "mr", bengali: "bn", gujarati: "gu", punjabi: "pa", urdu: "ur", spanish: "es", french: "fr", arabic: "ar" };
export const LANG_WORDS = Object.keys(LANG_WORD).join("|");
const PAIR = new RegExp(`\\b(${LANG_WORDS})\\s*(?:,|\\+|&|and|/)\\s*(${LANG_WORDS})(?:\\s*(?:,|\\+|&|and|/)\\s*(${LANG_WORDS}))?\\b`);
const MIXED = /\b(?:mix(?:ed)?|tenglish|hinglish|tanglish|in one|single|same line)\b/;

/**
 * "Telugu and English captions" = two versions, each in its own language (R1600's bilingual caption). Wording that asks
 * for ONE caption mixing both ("Telugu mixed with English", "Tenglish") is not this: it stays R1598's mixed language.
 * "bilingual captions" alone is the video's own language plus English ("video" stands for the detected one).
 */
export function languagesIn(text: string): string[] | null {
  const s = text.toLowerCase().replace(/#[\p{L}\p{N}_]+/gu, " ").replace(/\s+/g, " ");
  if (MIXED.test(s)) return null;
  const m = PAIR.exec(s);
  if (m) {
    const out = [...new Set([m[1], m[2], m[3]].filter((x): x is string => !!x).map((w) => LANG_WORD[w]!))];
    return out.length > 1 ? out : null;
  }
  if (/\bbilingual\b|\bboth languages\b|\btwo languages\b/.test(s)) return ["video", "en"];
  return null;
}
