/**
 * R1600: the shared multilingual caption service, pure half (client-safe, no fetch, no DB). Every surface that writes
 * a caption (Create now; Batch, Clipper, Editor, scheduled posts, the planner and the Agent in R1602) decides the
 * spoken language, which caption versions to write, their hashtags and the combined text with these functions.
 * The server half (model call, probe, caches, prefs) is lib/captions/multilingual.ts.
 */
import { PLATFORM_META, platformCut, platformLength, PLATFORMS, type Platform } from "../domain";
import { DEFAULT_RULES, type EngineRules } from "../ai/caption-engine";
import { isLatinKey, langKey, languageName, LANG_RE, TENGLISH } from "./languages";

/* ---------------- scripts ---------------- */

export type Script =
  | "Latin" | "Devanagari" | "Bengali" | "Gurmukhi" | "Gujarati" | "Oriya" | "Tamil" | "Telugu" | "Kannada" | "Malayalam"
  | "Sinhala" | "Thai" | "Arabic" | "Cyrillic" | "Hangul" | "Kana" | "Han";

const SCRIPT_RE: [Script, RegExp][] = [
  ["Latin", /\p{Script=Latin}/u],
  ["Devanagari", /\p{Script=Devanagari}/u],
  ["Bengali", /\p{Script=Bengali}/u],
  ["Gurmukhi", /\p{Script=Gurmukhi}/u],
  ["Gujarati", /\p{Script=Gujarati}/u],
  ["Oriya", /\p{Script=Oriya}/u],
  ["Tamil", /\p{Script=Tamil}/u],
  ["Telugu", /\p{Script=Telugu}/u],
  ["Kannada", /\p{Script=Kannada}/u],
  ["Malayalam", /\p{Script=Malayalam}/u],
  ["Sinhala", /\p{Script=Sinhala}/u],
  ["Thai", /\p{Script=Thai}/u],
  ["Arabic", /\p{Script=Arabic}/u],
  ["Cyrillic", /\p{Script=Cyrillic}/u],
  ["Hangul", /\p{Script=Hangul}/u],
  ["Kana", /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["Han", /\p{Script=Han}/u],
];

/** The script one character is written in, or null for digits, punctuation, emoji and marks. */
export function scriptOfChar(ch: string): Script | null {
  if (!/[\p{L}\p{M}]/u.test(ch)) return null;
  for (const [s, re] of SCRIPT_RE) if (re.test(ch)) return s;
  return null;
}

/** The script most of a word's letters are in (a word mixing scripts goes by the larger share). */
export function scriptOfWord(word: string): Script | null {
  const n = new Map<Script, number>();
  for (const ch of word) {
    const s = scriptOfChar(ch);
    if (s) n.set(s, (n.get(s) ?? 0) + 1);
  }
  let best: Script | null = null;
  let most = 0;
  for (const [s, c] of n) if (c > most) (best = s), (most = c);
  return best;
}

/** Share of letters in each script (0 to 1), counted over letters, not words. */
export function letterShares(text: string): Partial<Record<Script, number>> {
  const n = new Map<Script, number>();
  let total = 0;
  for (const ch of text.replace(/(^|\s)#[\p{L}\p{N}\p{M}_]+/gu, " ")) {
    const s = scriptOfChar(ch);
    if (!s) continue;
    n.set(s, (n.get(s) ?? 0) + 1);
    total++;
  }
  const out: Partial<Record<Script, number>> = {};
  for (const [s, c] of n) out[s] = c / total;
  return out;
}

const SCRIPT_LANG: Partial<Record<Script, string>> = {
  Telugu: "te", Tamil: "ta", Malayalam: "ml", Kannada: "kn", Bengali: "bn", Gujarati: "gu", Gurmukhi: "pa", Oriya: "or",
  Sinhala: "si", Thai: "th", Hangul: "ko", Kana: "ja", Han: "zh",
};
/** Languages written in Devanagari: the script alone can't tell them apart, so the engine's tag decides. */
const DEVANAGARI = new Set(["hi", "mr", "ne", "sa", "kok", "mai", "bho", "doi"]);
const ARABIC = new Set(["ur", "ar", "fa", "ps", "sd", "ks"]);
const BENGALI = new Set(["bn", "as"]);
const CYRILLIC = new Set(["ru", "uk", "bg", "sr", "kk", "be", "mk", "ky", "mn"]);
/** Languages normally written in Latin letters. A Latin transcript tagged with anything else is romanised speech. */
export const LATIN_LANGS = new Set(["en", "es", "fr", "de", "pt", "it", "id", "ms", "nl", "pl", "tr", "vi", "tl", "sw", "ro", "cs", "sv", "da", "no", "nb", "fi", "hu", "ca", "hr", "sk", "sl", "lt", "lv", "et", "af", "eu", "gl", "is", "ga", "cy", "sq", "az", "uz", "so", "ha", "yo", "ig", "zu", "xh", "mt", "jw", "su"]);

/** R1607: a version's key, "te" or "te-Latn" (Tenglish); regions dropped. */
const base = (code: string | null | undefined) => langKey(code ?? "");
/** The language alone, without "-Latn". */
const bare = (code: string | null | undefined) => base(code).split("-")[0] ?? "";

function langForScript(s: Script, engine: string): string {
  if (s === "Devanagari") return DEVANAGARI.has(engine) ? engine : "hi";
  if (s === "Arabic") return ARABIC.has(engine) ? engine : engine === "hi" ? "hi" : "ar";
  if (s === "Bengali") return BENGALI.has(engine) ? engine : "bn";
  if (s === "Cyrillic") return CYRILLIC.has(engine) ? engine : "ru";
  if (s === "Latin") return LATIN_LANGS.has(engine) ? engine : "en";
  return SCRIPT_LANG[s] ?? (engine || "en");
}

/** The script a caption in this language is written in natively. Unknown: null (no script check). */
export function nativeScript(lang: string): Script | null {
  const b = base(lang);
  if (!b) return null;
  if (isLatinKey(b)) return "Latin";
  if (LATIN_LANGS.has(b)) return "Latin";
  if (DEVANAGARI.has(b)) return "Devanagari";
  if (ARABIC.has(b)) return "Arabic";
  if (BENGALI.has(b)) return "Bengali";
  if (CYRILLIC.has(b)) return "Cyrillic";
  for (const [s, l] of Object.entries(SCRIPT_LANG)) if (l === b) return s as Script;
  return null;
}

/* ---------------- Tenglish: Telugu typed in English letters ---------------- */

/**
 * R1607: everyday Telugu words as Telugu creators type them in English letters. None of them is an English word, so a
 * caption or transcript with enough of them is Tenglish, not English. Two-letter words are left out (too easy to hit), apart from "ee" (this).
 */
const TENGLISH_WORDS = new Set(
  (
    "ee chusthe chusi chusindi chudandi choodandi chudu chusara chustha chusthunnaru meeru meeku memu manam mana manaki maaku nenu naaku naku " +
    "nuvvu neeku vaadu vaallu vallu aame idhi idi adhi adi ivi avi enti emiti enduku endhuku ela elaa ekkada eppudu ippudu appudu ledu ledhu " +
    "undi undhi unnaru unnadi unnadhi untundi untadi kaadu kadu kaani kani kuda kooda chala chaala baga bagundi bagunnara bagundhi avtharu " +
    "avutharu avuthundi avthundi ayindi aindi ayyindi chesanu chesam chesindi chesaru cheyandi cheyyandi cheyali chestha chesthe chesthunna " +
    "cheskondi chesukondi vachindi vacharu vasthe vasthundi vasthunna velli vellandi randi cheppandi cheppu cheppanu telusa telidu telusu " +
    "anni antha inka inkaa kosam ante akka amma nanna babu bava mawa entha intha okka oka rendu pani roju asalu nijanga nijam " +
    "kottha kotha padandi thinandi tinte thappakunda tappakunda  vinandi vintunnara matladu matladandi ivvandi ivvu " +
    "chinna pedda manchi chetha cheyadam ayipoyindi poyindi raledu ochindi osthundi andaru andariki meeku evaru evariki " +
    "intlo intlone chesukunte chesukundam anukunnaru anukunnam anukunna velu rupayalu kharchu dabbulu andaram vellali migulutayi"
  ).split(/\s+/),
);

/** How many words of the text are Tenglish words, and out of how many Latin words. */
export function tenglishHits(text: string): { hits: number; words: number } {
  let hits = 0;
  let words = 0;
  for (const raw of (text ?? "").toLowerCase().replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ").split(/[^a-z]+/)) {
    if (!raw) continue;
    words++;
    if ((raw.length > 2 || raw === "ee") && TENGLISH_WORDS.has(raw)) hits++;
  }
  return { hits, words };
}

/** Enough Telugu words in English letters to call it Tenglish: two or more, and at least a fifth of the words. */
export function looksTenglish(text: string): boolean {
  const { hits, words } = tenglishHits(text);
  return hits >= 2 && hits / Math.max(1, words) >= 0.2;
}

/** R1622: more everyday words, for judging a caption asked for in Tenglish. Kept apart: detection still needs the surer list above. */
const TENGLISH_MORE = new Set(
  (
    "raatri ratri rathri raathri udayam udayame udayaniki udayanne madhyanam madhyaanam sayantram sayanthram ninna repu modati mundu taruvata " +
    "tarvata tharuvatha tharvatha malli malle nalugu naalugu naluguru naluguram iddaru iddaram mugguru muggurum vanta vantalu annam illu inti intiki lopaliki lopala bayata bayataki " +
    "thalam talam thalupu talupu jeevitham jivitham jeevitam jivitam chesi chesadu vachi vachadu vachesadu vachindhi annadu antaru anukoni " +
    "tinnam thinnam tinnaru roju rojulu ila ala ilane alane dabbu paisalu kotti konnadu konnaru konnam thakkuva takkuva ekkuva matram mathram aithe ayithe " +
    "ganta gantalu nimishalu nimishallo kaadhu ledha leda enduko edo yedo antha antey ante okkati okate evaro evadu evvaru"
  ).split(/\s+/),
);
/** Endings Telugu puts on a word (vachadu, gantalaki, chesthunnaru) that English words of five letters or more don't have. */
const TELUGU_ENDING = /(aru|indi|indhi|undi|undhi|adu|adhu|anu|amu|andi|inchi|anga|laki|laku|allo|alu|ulu|niki|liki|diki|tiki|ledu|unna|unte|esi|adam|ayi|ayya|kunna|kunte|sthe|sthu|tundi|daniki)$/;
const NOT_TELUGU = new Set("hindi madam adam gamma manga hallo honolulu candi brandi subaru tikitaka".split(" "));
/** The little words after a noun ("room lo", "morning ki", "key tho"): they back other Telugu words up, never decide alone. */
const POSTPOSITIONS = new Set("lo ki ku tho ga ra ani ee oka".split(" "));

/**
 * R1622: a caption asked for in Tenglish that is really English ("the parcel came home late"). Real Tenglish
 * was turned down here ("udayam bus lo intiki vachesadu") because the short word list knew one word of it, so
 * endings and postpositions count too.
 */
export function readsAsEnglish(text: string): boolean {
  const { words, sure, small } = teluguCount(text);
  if (!words) return true;
  return !(sure >= 1 && sure + small >= 2 && (sure + small) / words >= (looksEnglish(text) ? 0.25 : 0.12));
}

/** R1622: an "English" version that is really Tenglish: several Telugu words and hardly any English sentence words. */
export const tenglishForEnglish = (text: string) => !looksEnglish(text) && teluguCount(text).sure >= 3 && !readsAsEnglish(text);

function teluguCount(text: string): { words: number; sure: number; small: number } {
  const words = (text ?? "").toLowerCase().replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ").split(/[^a-z]+/).filter((w) => w.length > 1);
  const sure = words.filter((w) => TENGLISH_WORDS.has(w) || TENGLISH_MORE.has(w) || (w.length >= 5 && !NOT_TELUGU.has(w) && TELUGU_ENDING.test(w))).length;
  const small = words.filter((w) => POSTPOSITIONS.has(w)).length;
  return { words: words.length, sure, small };
}

const ENGLISH_WORDS = new Set("the a an and or but of to in on at for with by from is are was were be been will would can could should this that these those it its we you they he she i my our your their his her what when where why how who all not no so if then than there here have has had do does did make made take get go come about just".split(" "));

/** R1607: Latin text that reads as plain English (a translation when the engine named Tamil or Telugu). */
export function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().split(/[^a-z']+/).filter(Boolean);
  if (words.length < 4) return false;
  const hits = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  return hits / words.length >= 0.25;
}

/** Whisper's avg_logprob under this: the language it named is a guess. Measured on a 30 s Telugu reel: large-v3
 * named it Telugu at -0.11, turbo said "Tamil" at -0.78 and wrote an English translation. */
export const LOW_LOGPROB = -0.5;
/** A guess never counts as sure. */
const GUESS_MAX = 0.5;

/* ---------------- detection ---------------- */

export type DetectStatus = "ok" | "uncertain" | "no_speech";
export type DetectOrigin = "probe" | "cues" | "clip" | "analysis" | "text" | "creator";
export interface Detection {
  /** Dominant spoken language ("te"), "" when nothing was heard. */
  language: string;
  confidence: number;
  status: DetectStatus;
  /** Other languages heard in it (Telugu with English words: ["en"]). */
  mixed: string[];
  /** "latin" when a non-Latin language was spoken but written in Latin letters (Hinglish). */
  script: "native" | "latin";
  words: number;
  origin: DetectOrigin;
}
export interface DetectSource {
  text: string;
  /** What the transcription engine said this part was in. */
  language?: string | null;
  origin?: DetectOrigin;
  /** Whisper's avg_logprob for that language, when it gave one. */
  logprob?: number;
}

/** Fewer words than this is not speech to judge a language by. */
export const MIN_SPEECH_WORDS = 2;
/** Fewer than this, or under CONFIDENT, the creator is asked. */
export const SURE_WORDS = 4;
export const CONFIDENT = 0.6;

const round2 = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;

/**
 * The video's dominant spoken language from what was heard: the engine's tags (weighted by how many words each part
 * had) and the script of every word. Low confidence or no speech is said as such, never guessed silently.
 */
export function detectLanguage(sources: readonly DetectSource[]): Detection {
  const origin = sources.find((s) => s.origin)?.origin ?? "text";
  const perScript = new Map<Script, number>();
  const votes = new Map<string, number>();
  let words = 0;
  for (const s of sources) {
    let n = 0;
    for (const w of (s.text ?? "").split(/\s+/)) {
      const sc = scriptOfWord(w.replace(/^#/, ""));
      if (!sc) continue;
      perScript.set(sc, (perScript.get(sc) ?? 0) + 1);
      n++;
    }
    words += n;
    const tag = base(s.language);
    if (tag && n) votes.set(tag, (votes.get(tag) ?? 0) + n);
  }
  const nothing: Detection = { language: "", confidence: 0, status: "no_speech", mixed: [], script: "native", words, origin };
  if (words < MIN_SPEECH_WORDS) return nothing;
  let engine = "";
  let engineVotes = 0;
  let allVotes = 0;
  for (const [t, v] of votes) {
    allVotes += v;
    if (v > engineVotes) (engine = t), (engineVotes = v);
  }
  const engineShare = allVotes ? engineVotes / allVotes : 0;
  const share = (s: Script) => (perScript.get(s) ?? 0) / words;
  let native: Script | null = null;
  for (const [s] of perScript) if (s !== "Latin" && (!native || share(s) > share(native))) native = s;
  const latin = share("Latin");

  let language: string;
  let script: Detection["script"] = "native";
  let confidence: number;
  if (native && share(native) >= 0.25) {
    language = langForScript(native, engine);
    confidence = 0.5 + share(native) / 2;
    if (engine && engine === language) confidence += 0.15 * engineShare;
    else if (engine && engine !== "en") confidence *= 0.75;
    else if (engine === "en") confidence *= 0.9;
  } else if (engine && !LATIN_LANGS.has(engine) && nativeScript(engine)) {
    // Romanised speech: Hindi or Telugu written in English letters. Only the engine knows, so it is less sure.
    const all = sources.map((s) => s.text).join(" ");
    language = engine;
    script = "latin";
    confidence = 0.4 + 0.3 * engineShare;
    // R1607: Telugu words in the text itself back the engine up.
    if (engine === "te" && looksTenglish(all)) confidence = Math.max(confidence, 0.8);
    // R1607: a Tamil or Telugu label on plain English is a translation, not romanised speech: the creator picks.
    else if (looksEnglish(all)) confidence = Math.min(confidence, 0.4);
  } else if (looksTenglish(sources.map((s) => s.text).join(" "))) {
    // R1607: typed Tenglish ("Ee video chusthe meeru shock avtharu") has no tag to go by: its Telugu words decide.
    const t = tenglishHits(sources.map((s) => s.text).join(" "));
    language = "te";
    script = "latin";
    confidence = Math.min(0.95, 0.45 + (t.hits / Math.max(1, t.words)) * 1.2) * (engine && engine !== "te" && engine !== "en" ? 0.8 : 1);
  } else {
    language = engine && LATIN_LANGS.has(engine) ? engine : "en";
    confidence = latin * (engine ? (engine === language ? 0.8 + 0.2 * engineShare : 0.6) : 0.75);
  }
  const lang = nativeScript(language);
  const mixed = new Set<string>();
  for (const [s] of perScript) {
    if (share(s) < 0.1 || s === lang) continue;
    const l = s === "Latin" ? (script === "latin" ? "" : "en") : langForScript(s, engine);
    if (l && l !== language) mixed.add(l);
  }
  // R1607: Whisper unsure of its own language (turbo on Telugu: "Tamil" at -0.78) is never a confident answer.
  const lps = sources.map((s) => s.logprob).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (lps.length && Math.min(...lps) < LOW_LOGPROB) confidence = Math.min(confidence, GUESS_MAX);
  const status: DetectStatus = words < SURE_WORDS || confidence < CONFIDENT ? "uncertain" : "ok";
  return { language, confidence: round2(confidence), status, mixed: [...mixed], script, words, origin };
}

/** The creator picked the language themselves: that is certain. */
export const creatorDetection = (code: string, was?: Detection | null): Detection => {
  // R1607: "te-Latn" (Tenglish) is Telugu in English letters; "te" picked over a Tenglish guess is Telugu script.
  const k = base(code);
  const lang = bare(code);
  const same = was?.language === lang;
  return {
    language: lang || code,
    confidence: 1,
    status: "ok",
    mixed: same ? was!.mixed : [],
    script: isLatinKey(k) ? "latin" : lang === "te" ? "native" : same ? was!.script : "native",
    words: was?.words ?? 0,
    origin: "creator",
  };
};

/** A saved detection back (Media.analysis, storyMeta), or null when unreadable. */
export function parseDetection(raw: unknown): Detection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const x = raw as Record<string, unknown>;
  const language = typeof x.language === "string" && (x.language === "" || LANG_RE.test(x.language)) ? x.language : null;
  if (language === null) return null;
  const status = x.status === "ok" || x.status === "uncertain" || x.status === "no_speech" ? x.status : "uncertain";
  const origin = ["probe", "cues", "clip", "analysis", "text", "creator"].includes(String(x.origin)) ? (x.origin as DetectOrigin) : "text";
  return {
    language,
    confidence: typeof x.confidence === "number" && Number.isFinite(x.confidence) ? round2(x.confidence) : 0,
    status,
    mixed: Array.isArray(x.mixed) ? x.mixed.filter((m): m is string => typeof m === "string" && LANG_RE.test(m)).slice(0, 4) : [],
    script: x.script === "latin" ? "latin" : "native",
    words: typeof x.words === "number" && x.words >= 0 ? Math.floor(x.words) : 0,
    origin,
  };
}

/** "Telugu with English", "Hindi (in English letters)". */
export function detectionLabel(d: Detection | null | undefined): string {
  if (!d || !d.language) return "";
  const name = languageName(d.language);
  if (d.script === "latin") return bare(d.language) === "te" ? languageName(TENGLISH) : `${name} (in English letters)`;
  return d.mixed.length ? `${name} with ${d.mixed.map(languageName).join(", ")}` : name;
}

/* ---------------- the caption plan ---------------- */

/** R1628: "only" = ONE language, whatever the video speaks ("Tenglish only"); `custom` holds it. */
export const PLAN_MODES = ["original", "english", "bilingual", "custom", "only"] as const;
export type PlanMode = (typeof PLAN_MODES)[number];
export interface CaptionPlan {
  mode: PlanMode;
  /** custom: the language written beside the video's own. only: the one language written. */
  custom?: string;
}
/** Never chosen: bilingual, which is English only for an English (or wordless) video. */
export const DEFAULT_PLAN: CaptionPlan = { mode: "bilingual" };
export const PLAN_LABEL: Record<PlanMode, string> = { original: "Original", english: "English", bilingual: "Bilingual", custom: "Custom", only: "One language" };
/** R1628: the plans that name a language of their own. */
export const planNeedsLanguage = (m: unknown): boolean => m === "custom" || m === "only";
/** A saved or sent plan with its language in place (never "only" of nothing). */
export const planWith = (mode: PlanMode, custom?: string | null): CaptionPlan => (planNeedsLanguage(mode) ? { mode, custom: langKey(custom ?? "") || "en" } : { mode });
export const isPlanMode = (v: unknown): v is PlanMode => typeof v === "string" && (PLAN_MODES as readonly string[]).includes(v);

/** The language the main caption is in: the creator's pick, else a confident detection, else English. */
export function mainLanguage(d: Detection | null | undefined, pick?: string | null): string {
  if (pick && base(pick)) return base(pick);
  // R1607: speech in English letters (Tenglish) is its own version, "te-Latn".
  if (d && d.language && d.status !== "no_speech") return (d.script === "latin" && bare(d.language) !== "en" ? langKey(`${bare(d.language)}-Latn`) : base(d.language)) || "en";
  return "en";
}

/** R1607: what the watch is told: the words the probe heard, and the creator's pick or a sure (heard) detection. */
export function speechOf(ml: { pick?: string; det?: Detection | null } | null | undefined, probed: Detection | null, heard: string): { heard: string; language: string } {
  const det = ml?.det ?? probed;
  const sure = !!det && det.status === "ok" && det.origin !== "text";
  return { heard: heard.replace(/\s+/g, " ").trim(), language: ml?.pick ? mainLanguage(det, ml.pick) : sure ? mainLanguage(det) : "" };
}

/**
 * R1607: the main caption is not in the main language (the watch wrote English for a Telugu reel). Then that
 * language's version is written for real instead of the English being labelled as it. English is never flagged here.
 */
export function mainMismatch(lang: string, text: string): boolean {
  return base(lang) !== "en" && wrongLanguage(lang, text);
}

/** R1628: the text is not in that language, English asked for included. Too short to tell = not wrong. */
export function wrongLanguage(lang: string, text: string): boolean {
  const k = base(lang);
  if (!k || !text.trim()) return false;
  const bad = versionProblem(k, text, isLatinKey(k) ? "latin" : "native");
  return !!bad && !/only \d+ chars|^no /.test(bad);
}

/**
 * R1607b: words "heard" in English letters for a language written in its own script are a translation (Whisper
 * translating), not what was said, so they are dropped (""). Romanised keys ("te-Latn") and English-letter
 * languages keep theirs.
 */
export function heardFor(lang: string | null | undefined, heard: string | null | undefined): string {
  const t = (heard ?? "").trim();
  const k = base(lang);
  if (!t || !k || isLatinKey(k) || LATIN_LANGS.has(k) || !nativeScript(k)) return t;
  return (letterShares(t).Latin ?? 0) >= 0.85 ? "" : t;
}

/** The caption versions to write, main language first, no repeats. */
export function planVersions(plan: CaptionPlan | null | undefined, main: string): string[] {
  const p = plan && isPlanMode(plan.mode) ? plan : DEFAULT_PLAN;
  const o = base(main) || "en";
  const out =
    p.mode === "original" ? [o]
    : p.mode === "english" ? [o, "en"]
    : p.mode === "custom" ? [o, base(p.custom) || "en"]
    : p.mode === "only" ? [base(p.custom) || o]
    : [o, "en"];
  return [...new Set(out)];
}

/** Whether the creator must pick before anything is written in a language: unsure, or no speech, and no pick yet. */
export const needsPick = (d: Detection | null | undefined, pick?: string | null) => !pick && (!d || d.status !== "ok");

/** R1628: with one language asked for, what the video speaks no longer has to be known. */
export const planNeedsPick = (plan: CaptionPlan | null | undefined, d: Detection | null | undefined, pick?: string | null) => plan?.mode !== "only" && needsPick(d, pick);
/** R1628: the language the main caption is written in under this plan. */
export const planMain = (plan: CaptionPlan | null | undefined, d: Detection | null | undefined, pick?: string | null): string => (plan?.mode === "only" && base(plan.custom)) || mainLanguage(d, pick);

/* ---------------- verdicts ---------------- */

export const VERSION_MIN = 20;

/**
 * Why a version can't be used, or null. A version in the wrong script or language is turned down (Telugu needs
 * Telugu letters, English words mixed in are fine; English needs English letters and no Indic ones).
 */
export function versionProblem(lang: string, text: string, script: "native" | "latin" = "native"): string | null {
  const t = (text ?? "").trim();
  if (!t) return `no ${lang} caption`;
  if ([...t].length < VERSION_MIN) return `${lang} caption only ${[...t].length} chars`;
  const shares = letterShares(t);
  const latinKey = isLatinKey(base(lang));
  const want = script === "latin" || latinKey ? "Latin" : nativeScript(lang);
  if (!want) return null;
  const have = shares[want] ?? 0;
  if (want === "Latin") {
    const other = Object.entries(shares).filter(([s]) => s !== "Latin").reduce((a, [, v]) => a + (v ?? 0), 0);
    if (!(have >= 0.85 && other <= 0.05)) return `${lang} caption not in ${script === "latin" || latinKey ? "English letters" : "English"}`;
    // R1607: Tenglish is plain English letters (no diacritics), and really Telugu, not an English caption.
    if (bare(lang) === "te" && (script === "latin" || latinKey)) {
      if (/[\u00c0-\u024f\u1e00-\u1eff]/u.test(t.normalize("NFC"))) return `${lang} caption has accented letters`;
      if (readsAsEnglish(t)) return `${lang} caption reads as English, not Telugu`;
    }
    if (base(lang) === "en" && tenglishForEnglish(t)) return "en caption is Tenglish, not English";
    return null;
  }
  if (have < 0.45) return `${lang} caption not in ${want} script`;
  // R1622: a model slipped another script's letters into the middle of a word (Malayalam ones in a Telugu word).
  if (t.split(/\s+/).some((w) => mixedIndic(w))) return `${lang} caption has a word in two scripts`;
  return null;
}

const INDIC = new Set<Script>(["Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala"]);
/** A language normally written in one of the Indian scripts. */
export const isIndic = (lang: string) => INDIC.has(nativeScript(bare(lang)) as Script);
/** One word written in letters of two Indian scripts: never how anyone types. */
function mixedIndic(word: string): boolean {
  const seen = new Set<Script>();
  for (const ch of word) {
    const s = scriptOfChar(ch);
    if (s && INDIC.has(s)) seen.add(s);
  }
  // Another script straight after the letters of a word (a Telugu name ending in "unus") is a slip too; "bus" with a
  // Telugu ending is not, so only that order counts.
  return seen.size > 1 || (seen.size === 1 && /[\u0900-\u0dff][A-Za-z]{2,}/.test(word));
}

/** R1622: Telugu words left in English letters inside a Telugu-script caption. English words mixed in are fine. */
export function strayTenglish(lang: string, text: string): boolean {
  if (base(lang) !== "te") return false;
  // Names and places share the endings (Tamilnadu, Balayya), so only a verb's own start counts; a listed word with a
  // capital letter is likely a name.
  const words = (text ?? "").replace(/(^|\s)[#@][\p{L}\p{N}\p{M}_]+/gu, " ").split(/[^A-Za-z]+/);
  return words.some((w) => w.length > 3 && (TENGLISH_WORDS.has(w) || TENGLISH_MORE.has(w) || (w.length >= 7 && TELUGU_VERB.test(w) && TELUGU_ENDING.test(w.toLowerCase()))));
}
const TELUGU_VERB = /^(ches|chus|cheppa|vach|velli|vella|tinn|poyi|poya|petti|petta|konn|unna|unda|raas|anuk)/i;

/* ---------------- hashtags ---------------- */

/** Generic reach bait that says nothing about the video, on top of the playbook's banned tags. */
export const GENERIC_TAGS = [
  "viral", "viralvideo", "viralreels", "viralpost", "trending", "trendingreels", "trendingnow", "trend", "fyp", "fy", "foryou",
  "foryoupage", "explore", "explorepage", "reels", "reel", "reelsinstagram", "instareels", "reelitfeelit", "reelkarofeelkaro",
  "instagood", "instadaily", "instagram", "tiktok", "youtube", "like4like", "likeforlike", "follow4follow", "followforfollow",
  "followme", "follow", "likes", "reelsdaily", "newpost", "video", "videos", "viralshorts", "trendingshorts",
];

const INDIC_BLOCKS: [number, number][] = [[0x0900, 0x0d7f]];
const INDIC_CONS: Record<number, string> = {
  0x02: "n", 0x15: "k", 0x16: "k", 0x17: "g", 0x18: "g", 0x19: "n", 0x1a: "c", 0x1b: "c", 0x1c: "j", 0x1d: "j", 0x1e: "n",
  0x1f: "t", 0x20: "t", 0x21: "d", 0x22: "d", 0x23: "n", 0x24: "t", 0x25: "t", 0x26: "d", 0x27: "d", 0x28: "n", 0x29: "n",
  0x2a: "p", 0x2b: "p", 0x2c: "b", 0x2d: "b", 0x2e: "n", 0x30: "r", 0x31: "r", 0x32: "l", 0x33: "l", 0x34: "l",
  0x35: "v", 0x36: "s", 0x37: "s", 0x38: "s",
};

/**
 * A rough consonant outline of a tag, the same for "#telugu" and "#తెలుగు" or "#hyderabad" and "#హైదరాబాద్": vowels,
 * h and y dropped, aspirates folded, m and n one class. Only used to match a romanised tag with its native twin.
 */
export function skeleton(tag: string): string {
  const t = tag.replace(/^#/, "");
  let out = "";
  if (/\p{Script=Latin}/u.test(t)) {
    const s = t
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z]/g, "")
      .replace(/(ch|sh|th|dh|kh|gh|ph|bh|jh)/g, (m) => m[0]!)
      .replace(/f/g, "p")
      .replace(/w/g, "v")
      .replace(/z/g, "j")
      .replace(/q/g, "k")
      .replace(/m/g, "n")
      .replace(/[aeiouhy]/g, "");
    out = s;
  } else {
    for (const ch of t) {
      const cp = ch.codePointAt(0)!;
      const blk = INDIC_BLOCKS.some(([a, b]) => cp >= a && cp <= b);
      if (!blk) continue;
      const c = INDIC_CONS[cp & 0x7f];
      if (c) out += c;
    }
  }
  return out.replace(/(.)\1+/g, "$1");
}

/** One key per tag: case, width and (in Latin letters) accents don't make a new tag. */
export function tagKey(tag: string): string {
  const t = tag.replace(/^#+/, "").normalize("NFKC").toLowerCase().replace(/_/g, "");
  return /^[\p{Script=Latin}\p{N}]+$/u.test(t) ? t.normalize("NFKD").replace(/\p{M}/gu, "") : t;
}

const TAG_RE = /^#[\p{L}\p{N}\p{M}_]+$/u;

/** "#a #b, c" or a list -> clean "#tags" (any script), without banned, generic bait or repeats. */
export function cleanTags(input: string | readonly string[], rules: Pick<EngineRules, "bannedTags"> = DEFAULT_RULES): string[] {
  const raw = (typeof input === "string" ? input.split(/[\s,]+/) : input.flatMap((s) => s.split(/[\s,]+/)))
    .map((t) => t.trim().replace(/^#*/, "#").replace(/[^\p{L}\p{N}\p{M}_#]/gu, ""))
    .filter((t) => TAG_RE.test(t) && t.length > 2);
  const banned = new Set([...rules.bannedTags, ...GENERIC_TAGS].map(tagKey));
  const keys = new Set<string>();
  const bones: { s: string; latin: boolean }[] = [];
  const out: string[] = [];
  for (const t of raw) {
    const k = tagKey(t);
    if (banned.has(k) || keys.has(k)) continue;
    const latin = /\p{Script=Latin}/u.test(t);
    const s = skeleton(t);
    if (s.length >= 3 && bones.some((b) => b.latin !== latin && b.s === s)) continue;
    keys.add(k);
    bones.push({ s, latin });
    out.push(t);
  }
  return out;
}

/** Every version's tags in one set, original language first, then interleaved so both audiences keep their best. */
export function mergeTags(lists: readonly (string | readonly string[])[], rules: Pick<EngineRules, "bannedTags"> = DEFAULT_RULES): string[] {
  const cleaned = lists.map((l) => cleanTags(l, rules));
  const woven: string[] = [];
  for (let i = 0; cleaned.some((l) => i < l.length); i++) for (const l of cleaned) if (i < l.length) woven.push(l[i]!);
  return cleanTags(woven, rules);
}

/** Hard platform caps on hashtags, beside the playbook's own range (which is always lower). */
const HARD_TAGS: Partial<Record<Platform, number>> = { youtube: 15, threads: 1, instagram: 30, x: 0 };

/** Tags kept for a place: the playbook's range, the platform's own cap. YouTube keeps #Shorts last when it had it. */
export function fitTags(p: Platform, tags: readonly string[], rules: EngineRules = DEFAULT_RULES): string[] {
  const max = Math.min(rules.platforms[p].tags[1], HARD_TAGS[p] ?? Infinity);
  if (max <= 0) return [];
  if (p !== "youtube") return tags.slice(0, max);
  const shorts = tags.find((t) => t.toLowerCase() === "#shorts");
  const rest = tags.filter((t) => t.toLowerCase() !== "#shorts").slice(0, max - (shorts ? 1 : 0));
  return shorts && rest.length ? [...rest, shorts] : rest;
}

/* ---------------- combine ---------------- */

export interface Version {
  lang: string;
  text: string;
  /** "#a #b" */
  tags?: string;
}

/** The longest caption under a video, counted the way the platform counts. Telegram allows 1024 under a file. */
export const captionRoom = (p: Platform) => (p === "telegram" ? 1024 : PLATFORM_META[p].captionLimit);

const composed = (p: Platform, body: string, tags: string) => (p === "x" || !tags ? body : `${body}\n\n${tags}`);

/** Cut at the last sentence end that fits, else on a word, never mid-word. */
export function sentenceFit(p: Platform, text: string, room: number): string {
  const t = text.trim();
  if (platformLength(p, t) <= room) return t;
  const cut = platformCut(p, t, room);
  const end = Math.max(...[".", "!", "?", "।", "\n"].map((c) => cut.lastIndexOf(c)));
  if (end > room * 0.4) return cut.slice(0, end + 1).trim();
  const sp = cut.lastIndexOf(" ");
  return (sp > room * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,;:.-]+$/, "").trim();
}

export interface Combined {
  ok: boolean;
  /** The caption body: original block, a blank line, English block (or the one version it fell back to). */
  text: string;
  /** The merged tags kept for this place. */
  tags: string;
  /** The versions in `text`. */
  langs: string[];
  /** Why it fell back to one version, in plain words. */
  why?: string;
  /** R1607: true when this is the AI-written mixed caption, not the versions one after the other. */
  merged?: boolean;
}

/** R1607: the AI's one mixed caption for these versions (both languages in one natural caption), kept on the post. */
export interface Merged {
  text: string;
  /** "#a #b", once each. */
  tags: string;
  /** mergeKey of the versions it was written from: another key = the versions changed since, so it is stale. */
  key: string;
}
export const MERGED_MAX = 4000;

/** FNV-1a of the versions (language and words, in order), base 36: the same versions, the same key. */
export function mergeKey(versions: readonly Pick<Version, "lang" | "text">[]): string {
  // R1607: a "Hashtags: ..." line is not part of the words, so the Story box and a split story give the same key.
  const words = (t: string) => t.split("\n").filter((l) => !TAGS_LINE.test(l)).join("\n").trim();
  const s = versions.filter((v) => words(v.text)).map((v) => `${base(v.lang)}:${words(v.text)}`).join("\n");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** The merged caption when it was written from exactly these versions, else null. */
export const freshMerged = (m: Merged | null | undefined, versions: readonly Pick<Version, "lang" | "text">[]): Merged | null =>
  m && m.text.trim() && m.key === mergeKey(versions) ? m : null;

/** The merged caption fitted to a place (tags first to go), or null when even its words don't fit. */
export function mergedFor(p: Platform, m: Merged, langs: string[], rules: EngineRules = DEFAULT_RULES): Combined | null {
  const room = captionRoom(p);
  const text = m.text.trim();
  if (!text || platformLength(p, text) > room) return null;
  let tags = fitTags(p, cleanTags(m.tags, rules), rules);
  while (tags.length && platformLength(p, composed(p, text, tags.join(" "))) > room) tags = tags.slice(0, -1);
  return { ok: true, text, tags: tags.join(" "), langs, merged: true };
}

/** Why a "Both" place shows the versions one after the other instead of the mixed caption. */
export function stackedWhy(m: Merged | null | undefined, versions: readonly Pick<Version, "lang" | "text">[], p: Platform): string | undefined {
  if (!m?.text.trim()) return undefined;
  if (!freshMerged(m, versions)) return "The versions changed since they were combined, so both are shown one after the other.";
  return `The mixed caption doesn't fit ${PLATFORM_META[p].name}, so both versions are shown one after the other.`;
}

/**
 * Both versions in one caption, fitted to the platform: tags are dropped first; when the two blocks still can't
 * fit (X), it falls back to one whole version rather than cutting a sentence in half, and says so.
 */
export function combine(versions: readonly Version[], p: Platform, rules: EngineRules = DEFAULT_RULES): Combined {
  const vs = versions.filter((v) => v.text.trim());
  const room = captionRoom(p);
  let tags = fitTags(p, mergeTags(vs.map((v) => v.tags ?? ""), rules), rules);
  const body = vs.map((v) => v.text.trim()).join("\n\n");
  const langs = vs.map((v) => v.lang);
  if (!vs.length) return { ok: false, text: "", tags: "", langs: [], why: "There is no caption to combine yet." };
  for (;;) {
    if (platformLength(p, composed(p, body, tags.join(" "))) <= room) return { ok: true, text: body, tags: tags.join(" "), langs };
    if (!tags.length) break;
    tags = tags.slice(0, -1);
  }
  const one = vs.find((v) => platformLength(p, v.text.trim()) <= room) ?? vs[0]!;
  const t = fitTags(p, cleanTags(one.tags ?? "", rules), rules);
  let keep = t;
  while (keep.length && platformLength(p, composed(p, one.text.trim(), keep.join(" "))) > room) keep = keep.slice(0, -1);
  return {
    ok: false,
    text: sentenceFit(p, one.text, room),
    tags: keep.join(" "),
    langs: [one.lang],
    why: `Both versions don't fit ${PLATFORM_META[p].name}'s ${room} characters, so it uses the ${languageName(one.lang)} one.`,
  };
}

/** The combined caption as the creator copies it: body, then the tags line. */
export const combinedText = (c: Pick<Combined, "text" | "tags">) => [c.text, c.tags].filter((s) => s.trim()).join("\n\n");

const TAGS_LINE = /^\s*hashtags?\s*[:\uff1a]\s*(.*)$/i;

/** A caption with its "Hashtags:" line (the watch writes one) split off: the words, and the tags it had. */
export function splitStory(text: string | null | undefined): { text: string; tags: string } {
  const lines = (text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const at = lines.findIndex((l) => TAGS_LINE.test(l));
  if (at < 0) return { text: lines.join("\n").trim(), tags: "" };
  const tags = cleanTags(TAGS_LINE.exec(lines[at]!)![1] ?? "").join(" ");
  return { text: [...lines.slice(0, at), ...lines.slice(at + 1)].join("\n").trim(), tags };
}

/* ---------------- never the filename ---------------- */

const MEDIA_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|3gp|wmv|flv|jpe?g|png|heic|heif|gif|webp|mp3|wav|m4a)$/i;
const CAMERA = /^(img|vid|dsc|dscn|mvi|pxl|gopr|gp|dji|mov|vid_|screen ?recording|screenshot|whatsapp (video|image)|snapchat|signal|rpreplay|trim)[\s_\-.]*[\d][\d\s_\-.()]*(\s?(final|edit|copy|v\d+))*$/i;
const norm = (s: string) => s.toLowerCase().replace(MEDIA_EXT, "").replace(/[_\-.\s]+/g, " ").trim();

/**
 * R1600: a caption that is really a file name ("IMG_2031", "reel final v2.mp4", the upload's own name). It is never
 * published: a failed caption stays empty with "Caption needed" instead.
 */
export function looksLikeFilename(text: string | null | undefined, filename?: string | null): boolean {
  const t = (text ?? "").trim();
  if (!t || t.includes("\n") || t.length > 120) return false;
  if (filename && norm(filename) && norm(t) === norm(filename)) return true;
  if (MEDIA_EXT.test(t) && !/\s{2}/.test(t)) return true;
  if (CAMERA.test(t)) return true;
  // my_reel_final, clip-03-edit: joined words with no space, digits or edit words in them.
  return !/\s/.test(t) && /[_]/.test(t) && /(\d|final|edit|copy|v\d)/i.test(t) && t.length <= 60;
}

/** The text, or "" when it is only a file name. */
export const captionOrEmpty = (text: string | null | undefined, filename?: string | null) => (looksLikeFilename(text, filename) ? "" : (text ?? ""));

/* ---------------- per destination ---------------- */

/** What a destination's copy is written from: the video's language, English, both combined, or another version. */
export type PublishChoice = "original" | "english" | "combined" | string;

export function isPublishChoice(v: unknown): v is PublishChoice {
  return v === "original" || v === "english" || v === "combined" || (typeof v === "string" && LANG_RE.test(v));
}

/** The default for a place: English only when asked, both where they fit, else the video's language. */
export function defaultChoice(p: Platform, plan: CaptionPlan | null | undefined, versions: readonly Version[], merged?: Merged | null): PublishChoice {
  const mode = plan?.mode ?? DEFAULT_PLAN.mode;
  if (versions.filter((v) => v.text.trim()).length < 2) return mode === "english" ? "english" : "original";
  if (mode === "english") return "english";
  if (mode === "original" || mode === "only") return "original";
  const m = freshMerged(merged, versions);
  if (m && mergedFor(p, m, [])) return "combined";
  return combine(versions, p).ok ? "combined" : "original";
}

/** The language a choice stands for ("original" is the main caption's language). */
export const choiceLang = (c: PublishChoice, main: string) => (c === "original" ? base(main) || "en" : c === "english" ? "en" : c === "combined" ? "" : base(c));

export interface Source {
  /** The words the place is written from. */
  text: string;
  /** Written in English whatever the source (adapt's CaptionLanguage), when set. */
  language?: "en";
  /** Both versions, ready for the place: no model needed. */
  combined?: Combined;
  /** The version used ("te", "en"). */
  lang: string;
}

/**
 * What one destination is written from. The main caption (the Story box) is the main language's version; a version
 * that is not written yet falls back to the main caption, so a place is never left without words.
 */
export function sourceFor(p: Platform, choice: PublishChoice | undefined, versions: readonly Version[], main: { text: string; lang: string }, merged?: Merged | null): Source {
  const c = choice ?? "original";
  // R1622: the Story box keeps its tags on a "Hashtags:" line; stacked into a combined caption that label was published
  // in the middle of the post. The words go in, its tags join the others at the end.
  const all = versions
    .map((v) => {
      const s = splitStory(v.lang === main.lang ? main.text : v.text);
      return { ...v, text: s.text, tags: [v.tags ?? "", s.tags].filter(Boolean).join(" ") };
    })
    .filter((v) => v.text.trim());
  if (c === "combined" && all.length > 1) {
    // R1607: the AI's mixed caption when it was written from these versions and fits; else the versions stacked, with why.
    const m = freshMerged(merged, all);
    const fit = m ? mergedFor(p, m, all.map((v) => v.lang)) : null;
    if (fit) return { text: main.text, combined: fit, lang: main.lang };
    const stack = combine(all, p);
    const why = stack.why ?? stackedWhy(merged, all, p);
    return { text: main.text, combined: why ? { ...stack, why } : stack, lang: main.lang };
  }
  const lang = choiceLang(c, main.lang);
  if (!lang || lang === main.lang) return { text: main.text, lang: main.lang };
  const v = all.find((x) => x.lang === lang);
  if (!v) return { text: main.text, lang: main.lang };
  return { text: v.text, lang, ...(lang === "en" ? { language: "en" as const } : {}) };
}

/* ---------------- what a draft keeps (Post.storyMeta "ml") ---------------- */

export interface VersionState {
  text: string;
  tags: string;
  /** The creator changed it: never replaced unless they ask. */
  edited: boolean;
}
export interface MultiMeta {
  det: Detection | null;
  /** The creator's own language pick (a correction), "" for none. */
  pick: string;
  /** "" = follow the saved default. */
  mode: PlanMode | "";
  custom: string;
  versions: Record<string, VersionState>;
  publish: Partial<Record<Platform, PublishChoice>>;
  /** The combined caption as the creator edited it, "" when untouched. */
  combined: string;
  /** R1607: the AI's one mixed caption from the versions (absent until written; stale when the versions changed). */
  merged?: Merged;
  /** R1607: a batch row's unused watch ticket, so a language picked later rides it. Never saved (parseMulti drops it). */
  ticket?: string;
}
export const VERSION_MAX = 4000;
export const emptyMulti = (): MultiMeta => ({ det: null, pick: "", mode: "", custom: "", versions: {}, publish: {}, combined: "" });

/** A saved "ml" back, or null when absent or unreadable (an older draft). Unknown keys are ignored. */
export function parseMulti(raw: unknown): MultiMeta | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const x = raw as Record<string, unknown>;
  const versions: Record<string, VersionState> = {};
  if (x.versions && typeof x.versions === "object" && !Array.isArray(x.versions)) {
    for (const [k, v] of Object.entries(x.versions as Record<string, unknown>).slice(0, 4)) {
      if (!LANG_RE.test(k) || !v || typeof v !== "object") continue;
      const o = v as Record<string, unknown>;
      versions[k] = { text: typeof o.text === "string" ? o.text.slice(0, VERSION_MAX) : "", tags: typeof o.tags === "string" ? o.tags.slice(0, 600) : "", edited: o.edited === true };
    }
  }
  const publish: Partial<Record<Platform, PublishChoice>> = {};
  if (x.publish && typeof x.publish === "object") {
    for (const p of PLATFORMS) {
      const v = (x.publish as Record<string, unknown>)[p];
      if (isPublishChoice(v)) publish[p] = v;
    }
  }
  const str = (v: unknown, max = 20) => (typeof v === "string" ? v.slice(0, max) : "");
  const pick = str(x.pick);
  const custom = str(x.custom);
  const det = parseDetection(x.det);
  // R1607: a romanised row saved before "-Latn" keys (R1602) kept its version under the bare code ("te"); it is now
  // read as "te-Latn", so the post keeps the words it holds instead of paying to write them again. Only words really in
  // English letters move: a plan that asks for Telugu itself keeps its Telugu-script version where it is.
  const latn = pick && LANG_RE.test(pick) ? "" : mainLanguage(det);
  if (isLatinKey(latn)) {
    const b = bare(latn);
    const asked = planNeedsLanguage(x.mode) && langKey(custom) === b;
    if (versions[b] && !versions[latn] && !asked && (letterShares(versions[b]!.text).Latin ?? 0) >= 0.85) {
      versions[latn] = versions[b]!;
      delete versions[b];
      for (const p of PLATFORMS) if (publish[p] === b) publish[p] = latn;
    }
  }
  const mg = x.merged && typeof x.merged === "object" && !Array.isArray(x.merged) ? (x.merged as Record<string, unknown>) : null;
  const merged: Merged | null = mg && typeof mg.text === "string" && mg.text.trim() && typeof mg.key === "string" && /^[0-9a-z]{1,8}$/.test(mg.key) ? { text: mg.text.slice(0, MERGED_MAX), tags: typeof mg.tags === "string" ? mg.tags.slice(0, 600) : "", key: mg.key } : null;
  return {
    det,
    pick: LANG_RE.test(pick) ? pick : "",
    mode: isPlanMode(x.mode) ? x.mode : "",
    custom: LANG_RE.test(custom) ? custom : "",
    versions,
    publish,
    combined: str(x.combined, VERSION_MAX * 2 + 1200),
    ...(merged ? { merged } : {}),
  };
}

/**
 * A version just written. It goes in when the slot is empty or still Outlly's; over the creator's edit it is only
 * offered (`offer`), unless they asked to replace it.
 */
export function takeVersion(m: MultiMeta, lang: string, text: string, tags: string, replace = false): { meta: MultiMeta; offer: boolean } {
  const was = m.versions[lang];
  if (was?.edited && was.text.trim() && !replace) return { meta: m, offer: true };
  return { meta: { ...m, versions: { ...m.versions, [lang]: { text: text.slice(0, VERSION_MAX), tags, edited: false } } }, offer: false };
}

/** The creator typed in a version's tab. */
export const editVersion = (m: MultiMeta, lang: string, text: string): MultiMeta => ({
  ...m,
  versions: { ...m.versions, [lang]: { text: text.slice(0, VERSION_MAX), tags: m.versions[lang]?.tags ?? "", edited: true } },
});
