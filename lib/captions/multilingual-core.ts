/**
 * R1600: the shared multilingual caption service, pure half (client-safe, no fetch, no DB). Every surface that writes
 * a caption (Create now; Batch, Clipper, Editor, scheduled posts, the planner and the Agent in R1602) decides the
 * spoken language, which caption versions to write, their hashtags and the combined text with these functions.
 * The server half (model call, probe, caches, prefs) is lib/captions/multilingual.ts.
 */
import { PLATFORM_META, platformCut, platformLength, PLATFORMS, type Platform } from "../domain";
import { DEFAULT_RULES, type EngineRules } from "../ai/caption-engine";
import { languageName, LANG_RE, normalizeLang } from "./languages";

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

const base = (code: string | null | undefined) => normalizeLang(code ?? "").split("-")[0] ?? "";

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
  if (LATIN_LANGS.has(b)) return "Latin";
  if (DEVANAGARI.has(b)) return "Devanagari";
  if (ARABIC.has(b)) return "Arabic";
  if (BENGALI.has(b)) return "Bengali";
  if (CYRILLIC.has(b)) return "Cyrillic";
  for (const [s, l] of Object.entries(SCRIPT_LANG)) if (l === b) return s as Script;
  return null;
}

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
    language = engine;
    script = "latin";
    confidence = 0.4 + 0.3 * engineShare;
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
  const status: DetectStatus = words < SURE_WORDS || confidence < CONFIDENT ? "uncertain" : "ok";
  return { language, confidence: round2(confidence), status, mixed: [...mixed], script, words, origin };
}

/** The creator picked the language themselves: that is certain. */
export const creatorDetection = (code: string, was?: Detection | null): Detection => ({
  language: base(code) || code,
  confidence: 1,
  status: "ok",
  mixed: was?.language === base(code) ? was.mixed : [],
  script: was?.language === base(code) ? was.script : "native",
  words: was?.words ?? 0,
  origin: "creator",
});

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
  if (d.script === "latin") return `${name} (in English letters)`;
  return d.mixed.length ? `${name} with ${d.mixed.map(languageName).join(", ")}` : name;
}

/* ---------------- the caption plan ---------------- */

export const PLAN_MODES = ["original", "english", "bilingual", "custom"] as const;
export type PlanMode = (typeof PLAN_MODES)[number];
export interface CaptionPlan {
  mode: PlanMode;
  /** custom only: the language written beside the video's own. */
  custom?: string;
}
/** Never chosen: bilingual, which is English only for an English (or wordless) video. */
export const DEFAULT_PLAN: CaptionPlan = { mode: "bilingual" };
export const PLAN_LABEL: Record<PlanMode, string> = { original: "Original", english: "English", bilingual: "Bilingual", custom: "Custom" };
export const isPlanMode = (v: unknown): v is PlanMode => typeof v === "string" && (PLAN_MODES as readonly string[]).includes(v);

/** The language the main caption is in: the creator's pick, else a confident detection, else English. */
export function mainLanguage(d: Detection | null | undefined, pick?: string | null): string {
  if (pick && base(pick)) return base(pick);
  if (d && d.language && d.status !== "no_speech") return base(d.language) || "en";
  return "en";
}

/** The caption versions to write, main language first, no repeats. */
export function planVersions(plan: CaptionPlan | null | undefined, main: string): string[] {
  const p = plan && isPlanMode(plan.mode) ? plan : DEFAULT_PLAN;
  const o = base(main) || "en";
  const out =
    p.mode === "original" ? [o]
    : p.mode === "english" ? [o, "en"]
    : p.mode === "custom" ? [o, base(p.custom) || "en"]
    : [o, "en"];
  return [...new Set(out)];
}

/** Whether the creator must pick before anything is written in a language: unsure, or no speech, and no pick yet. */
export const needsPick = (d: Detection | null | undefined, pick?: string | null) => !pick && (!d || d.status !== "ok");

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
  const want = script === "latin" ? "Latin" : nativeScript(lang);
  if (!want) return null;
  const have = shares[want] ?? 0;
  if (want === "Latin") {
    const other = Object.entries(shares).filter(([s]) => s !== "Latin").reduce((a, [, v]) => a + (v ?? 0), 0);
    return have >= 0.85 && other <= 0.05 ? null : `${lang} caption not in ${script === "latin" ? "English letters" : "English"}`;
  }
  return have >= 0.45 ? null : `${lang} caption not in ${want} script`;
}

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
export function defaultChoice(p: Platform, plan: CaptionPlan | null | undefined, versions: readonly Version[]): PublishChoice {
  const mode = plan?.mode ?? DEFAULT_PLAN.mode;
  if (versions.filter((v) => v.text.trim()).length < 2) return mode === "english" ? "english" : "original";
  if (mode === "english") return "english";
  if (mode === "original") return "original";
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
export function sourceFor(p: Platform, choice: PublishChoice | undefined, versions: readonly Version[], main: { text: string; lang: string }): Source {
  const c = choice ?? "original";
  const all = versions.map((v) => (v.lang === main.lang ? { ...v, text: main.text } : v)).filter((v) => v.text.trim());
  if (c === "combined" && all.length > 1) return { text: main.text, combined: combine(all, p), lang: main.lang };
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
  return {
    det: parseDetection(x.det),
    pick: LANG_RE.test(pick) ? pick : "",
    mode: isPlanMode(x.mode) ? x.mode : "",
    custom: LANG_RE.test(custom) ? custom : "",
    versions,
    publish,
    combined: str(x.combined, VERSION_MAX * 2 + 1200),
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
