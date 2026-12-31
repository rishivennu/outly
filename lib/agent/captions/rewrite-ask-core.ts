/**
 * R1628: "change all scheduled captions to Tenglish", read from the chat. Pure. A creator types fast ("schdeule",
 * "int o", "tenglsih"), so words are matched with a small tolerance, and only where the sentence puts a language.
 * wants() and fits() are the last check on every reading, the rules' and the model's: what the message asks for in
 * plain words decides which kinds of work it can become, so a caption change can never end as a list or a move.
 */
import { languageName, VERSION_LANGUAGES } from "../../captions/languages";
import { editDistance } from "../accounts/resolver-core";
import { permOf } from "../operations-core";
import type { Action } from "../intent-core";

/* ---------- typed fast ---------- */

const JOINED: [RegExp, string][] = [
  [/\b(?:int\s+o|in\s+to|inot|itno)\b(?=\s+[a-z])/gi, "into"],
  [/\b(?:capt?ions?|captins?|captoins?|catpions?|captiosn|cpations?)\b/gi, "captions"],
  [/\b(?:schd?eule|shcedule|schdule|scheudle|sched?ual|schedle)\b/gi, "schedule"],
  [/\b(?:schd?uled|shceduled|scheudled|schedueld|schedulded|schdeuled|sheduled|scedule?d)\b/gi, "scheduled"],
];
/** The few misspellings a sentence about captions hangs on. Quoted text is never passed in here. */
export const fixAskWords = (s: string): string => JOINED.reduce((t, [re, w]) => t.replace(re, (m) => (m.toLowerCase() === "caption" ? m : w)), s);

/* ---------- the language ---------- */

const NAMES: Record<string, string> = Object.fromEntries([
  ...VERSION_LANGUAGES.map((l) => [l.name.toLowerCase(), l.code] as const),
  ["telgu", "te"],
  ["telegu", "te"],
  ["hinglish", "hi-Latn"],
  ["tanglish", "ta-Latn"],
]);
const EASY = Object.keys(NAMES).filter((n) => n.length >= 6);
/** Words one or two letters from a language that mean something else. */
const NOT_A_LANGUAGE = new Set(["finish", "publish", "polish", "english's", "germany", "arabia", "russia", "japan", "tangling", "nepal", "hinting", "captions"]);

/** "tenglsih" -> "te-Latn". Null when the word is not a language, or could be two of them. */
export function languageOfWord(word: string): string | null {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (Object.hasOwn(NAMES, w)) return NAMES[w]!;
  if (w.length < 5 || NOT_A_LANGUAGE.has(w)) return null;
  const limit = w.length >= 7 ? 2 : 1;
  const near = EASY.map((n) => ({ n, d: editDistance(w, n) })).filter((x) => x.d <= limit && x.n[0] === w[0]).sort((a, b) => a.d - b.d);
  if (!near.length || (near[1] && near[1].d === near[0]!.d && NAMES[near[1].n] !== NAMES[near[0]!.n])) return null;
  return NAMES[near[0]!.n]!;
}

const LETTERS = /\b(?:telugu|telgu|telegu)\s+(?:in|with|using)\s+(?:english|roman|latin)(?:\s+(?:letters|script|alphabet))?\b|\broman(?:ised|ized)?\s+(?:telugu|telgu)\b/;
const LEAD = new Set(["to", "into", "in", "as"]);
const FOLLOW = /^(?:captions?|descriptions?|version|language|please|only|now|using|with|for|on|and|instead)$/;

/**
 * The language a message wants its captions in, as a caption-version key ("te-Latn"), or null. A language counts only
 * where a sentence puts one: after "to/into/in/as", before "captions", or as the whole answer. "Telugu posts" is not it.
 */
export function targetLanguageIn(text: string): string | null {
  const s = fixAskWords(text.toLowerCase().replace(/#[\p{L}\p{N}_]+/gu, " ").replace(/"[^"]*"|“[^”]*”/g, " ")).replace(/\s+/g, " ").trim();
  if (LETTERS.test(s)) return "te-Latn";
  const words = s.replace(/[^\p{L}\p{N}\s'-]+/gu, " ").split(/\s+/).filter(Boolean);
  let found: string | null = null;
  for (const [i, w] of words.entries()) {
    const code = languageOfWord(w);
    if (!code) continue;
    const before = words[i - 1] ?? "";
    const after = words[i + 1] ?? "";
    const placed = (LEAD.has(before) && !(before === "in" && /^(?:posts?|reels?|videos?|shorts?|accounts?|channel|page)$/.test(after))) || /^(?:captions?|descriptions?|version)$/.test(after) || (words.length <= 3 && (!before || FOLLOW.test(before) || before === "it" || before === "them") && (!after || FOLLOW.test(after)));
    // "from English to Telugu": the last one placed is where it goes.
    if (placed) found = code;
  }
  return found;
}

/* ---------- the ask ---------- */

const REDO = "re-?writ(?:e|ing)|rewite|rewirte|rewrtie|re-?do|re-?word|re-?phrase|regenerate|fix|improve|polish";
const CHANGE = `change|chnage|cahnge|chagne|convert|translate|transliterate|switch|turn|make|edit|update|transform|put|set|${REDO}`;
const CHANGE_RE = new RegExp(`\\b(?:${CHANGE})\\b`);
const CAPTIONS = /\b(?:captions?|descriptions?)\b/;
const WANT = /\b(?:want|need|should be|must be|have to be|prefer|like)\b/;
const STYLE = /\b(?:((?:much |a bit |a little |more |less )?(?:funnier|funny|shorter|longer|simpler|punchier|catchier|cleaner|warmer|bolder|softer|friendlier|clearer|casual|formal|professional|emotional|playful|serious|engaging|natural|dramatic|sarcastic|conversational|poetic|exciting|concise))(?: (?:tone|style|voice))?)\b/;
const KEEP_TAGS = /\b(?:keep|leave|without|not|don'?t|except|no)\b[^.,;]{0,24}\bhash ?tags?\b|\bhash ?tags?\b[^.,;]{0,20}\b(?:as (?:they|it) (?:are|is)|unchanged|same|alone)\b/;
export const ENGINE = /\b(?:using|use|with|via|through|by|run)?\s*(?:the |our |your |outlly'?s? )?caption(?:s|ing)?[- ](?:engine|writer|generator|tool|ai)\b/;

export type RewriteAsk = { into: string | null; style: string | null; withTags: boolean };

/** What the message asks of the captions that exist, or null when it asks for something else. */
export function rewriteAsk(text: string): RewriteAsk | null {
  if (/"[^"]+"|“[^”]+”/.test(text)) return null;
  const raw = fixAskWords(text.toLowerCase()).replace(/\s+/g, " ").trim();
  if (/^(?:how|why|what|when|where|who|which|did|does|is|are|was|were|show|list|find|get me|see)\b/.test(raw)) return null;
  const s = raw.replace(ENGINE, " ").replace(/\s+/g, " ");
  const into = targetLanguageIn(s);
  // The style is what the captions should become, never a word about the posts themselves ("my funny reels").
  const styled = into ? null : STYLE.exec(s);
  const style = styled && new RegExp(`\\bcaptions?\\b.*${styled[1]}|\\b(?:${CHANGE})\\b (?:them|it|those|these|all)\\b.*${styled[1]}`).test(s) ? styled[1]!.trim() : null;
  if (!into && !style) return null;
  const about = CAPTIONS.test(s) || (/\b(?:translate|transliterate|re-?write|rewite|rewirte|re-?word|re-?phrase)\b/.test(s) && /\b(?:them|it|those|these|all|everything|posts?)\b/.test(s));
  if (!about || !(CHANGE_RE.test(s) || (into && WANT.test(s)))) return null;
  // "The posts with part 1, part 2, rewrite them in Telugu": captions that say nothing are written from the video, not reworded.
  if (!CAPTIONS.test(s) && /\bpart ?\d/.test(s)) return null;
  // Words to add, take out or swap are their own edits.
  if (/\b(?:add|append|prepend|insert|remove|delete|replace|swap|strip)\b/.test(s) || /\btitles?\b/.test(s)) return null;
  // "Write captions in Telugu for posts that have none" fills empty ones.
  if (/\b(?:missing|no|without|empty|blank) (?:a |an |any )?captions?\b/.test(s)) return null;
  const tags = /\bhash ?tags?\b/.test(s);
  return { into, style, withTags: tags && !KEEP_TAGS.test(s) };
}

/** "use the caption engine", with nothing else said: go on with the captions being talked about. */
export function engineAsk(text: string): boolean {
  const s = fixAskWords(text.toLowerCase()).replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim();
  if (!ENGINE.test(s)) return false;
  const left = s.replace(ENGINE, " ").replace(/\b(?:please|just|now|ok|okay|yes|then|and|so|instead|for|this|that|it|them|to|do|the|can|you|try)\b/g, " ").replace(/[,\s]+/g, "");
  return !left;
}

/* ---------- short follow-ups ---------- */

const bareOf = (t: string) => t.toLowerCase().replace(/[.!?,]+$/g, "").replace(/\s+/g, " ").trim().replace(/^(?:(?:ok|okay|please|pls|now|yes|and|so|then|just),? )+/, "").replace(/ (?:please|now|again)$/, "");

/** "check", "check it", "check again", "is it done?": look at how the last request stands, never a new search. */
export const asksRecheck = (t: string): boolean => /^(?:(?:re-?check|check|verify)(?: (?:it|that|this|them|the (?:posts?|captions?|result|changes?|status|access)))?|(?:is|are) (?:it|they|that|those) (?:done|ready|updated|changed|working)(?: yet)?|did (?:it|that) work|find (?:the |my |those |these )?posts?)$/.test(bareOf(t));
/** "grant access", "allow it", "give permission": a yes to the access that was asked for. */
export const asksGrant = (t: string): boolean => /^(?:(?:i )?(?:grant|allow|give|approve|enable)(?: (?:it|them|you|the agent|pip))?(?: (?:the |an? )?(?:access|permissions?))?(?: (?:to (?:it|them|that account|the accounts?|this account)))?|(?:access|permission) granted)$/.test(bareOf(t)) && !/^approve$/.test(bareOf(t));
/** "do all of them", "all of them", "apply to all". */
export const asksAllOfThem = (t: string): boolean => /^(?:(?:do|change|update|fix|rewrite|edit|apply|run|use)(?: it| this| that)? )?(?:(?:to |on |for )?(?:all|every one|everyone|each) (?:of )?(?:them|those|these|the posts|posts)|them all|all)$/.test(bareOf(t));

/* ---------- the last check ---------- */

export type Wants = { change: boolean; caption: boolean; tags: boolean; move: boolean; language: boolean; retry: boolean; reading: boolean };

export function wants(text: string): Wants {
  // Words in quotes are words to write, not what to do.
  const s = fixAskWords(text.toLowerCase().replace(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'[^']{2,}'(?![\p{L}\p{N}])/gu, " "));
  const reading = /^\s*(?:please\s+)?(?:show|list|find|which|what|how|why|when|where|who|do i|did|does|is|are|view|see|give me|get|search|display|check (?:if|whether))\b/.test(s);
  return {
    reading,
    change: new RegExp(`\\b(?:${CHANGE}|add|append|prepend|remove|delete|replace|swap|strip|write|generate|create)\\b`).test(s),
    caption: /\b(?:captions?|descriptions?|cta|call to action)\b/.test(s),
    tags: /\bhash ?tags?\b|#[\p{L}\p{N}_]/u.test(s),
    move: /\b(?:move|moves|moving|reschedul\w*|re-schedul\w*|shift|push|postpone|delay|bring forward|unschedul\w*|un-schedul\w*|spread|distribut\w*|redistribut\w*|stagger|conflicts?|per day|a day|per week|(?:posting|publish(?:ing)?|post|schedule[d]?) times?|dates?|calendar|to drafts?|cancel|pause)\b/.test(s),
    language: !!targetLanguageIn(text),
    retry: /\b(?:retry|re-?try|re-?run|resend|re-?send|re-?publish|try|again|failed)\b/.test(s),
  };
}

/** Can this message be asking for this action at all? Contradictions only: what is merely unclear is left to the preview. */
export function fits(action: Action, w: Wants): boolean {
  const words = w.caption || w.language;
  switch (permOf(action)) {
    case "schedule":
      return !words || w.move;
    case "publish":
      return w.retry || !words;
    case "edit_captions":
      if (action === "repurpose_best") return true;
      if (action === "rewrite_captions" || action === "generate_captions") return !w.move || words;
      return !w.move || words || w.tags;
    default:
      return w.reading || !w.change || !(words || w.tags);
  }
}

/** "Rewrite scheduled captions in Tenglish": what is being asked for, in the words the cards use. */
export function rewriteLabel(e: { into?: string | null; style?: string | null; withTags?: boolean; statuses?: readonly string[] | null }): string {
  const st = e.statuses?.length === 1 ? (e.statuses[0] === "draft" ? "draft " : `${e.statuses[0]} `) : e.statuses?.length ? "" : "scheduled ";
  return `Rewrite ${st}captions${e.withTags ? " and hashtags" : ""}${e.into ? ` in ${languageName(e.into)}` : ""}${e.style ? `, ${e.style}` : ""}`;
}
