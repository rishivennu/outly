/** Spoken languages the caption editor offers. Gemini handles many more; these are the ones creators pick most. */
export type CaptionLanguage = { code: string; name: string };

export const CAPTION_LANGUAGES: CaptionLanguage[] = [
  { code: "en", name: "English" },
  { code: "te", name: "Telugu" },
  { code: "ta", name: "Tamil" },
  { code: "hi", name: "Hindi" },
  { code: "kn", name: "Kannada" },
  { code: "ml", name: "Malayalam" },
  { code: "bn", name: "Bengali" },
  { code: "mr", name: "Marathi" },
  { code: "gu", name: "Gujarati" },
  { code: "pa", name: "Punjabi" },
  { code: "ur", name: "Urdu" },
  { code: "or", name: "Odia" },
  { code: "as", name: "Assamese" },
  { code: "ne", name: "Nepali" },
  { code: "si", name: "Sinhala" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "pt", name: "Portuguese" },
  { code: "it", name: "Italian" },
  { code: "ar", name: "Arabic" },
  { code: "id", name: "Indonesian" },
  { code: "ru", name: "Russian" },
  { code: "tr", name: "Turkish" },
  { code: "ja", name: "Japanese" },
  { code: "ko", name: "Korean" },
  { code: "zh", name: "Chinese" },
];

/** "auto", or a BCP-47 tag such as "te" or "pt-BR". Anything else is refused before it reaches a prompt. */
export const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

/** A model's language answer ("Telugu", "te-IN", " TE ") -> a short tag, or "" when it is not one. */
export function normalizeLang(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "";
  const byName = CAPTION_LANGUAGES.find((l) => l.name.toLowerCase() === s.toLowerCase());
  if (byName) return byName.code;
  if (/^tenglish$/i.test(s)) return "te-Latn";
  const [base, region] = s.replace("_", "-").split("-");
  // A 4-letter subtag is a script ("te-Latn", Tenglish), written title case; a region is upper case ("pt-BR").
  const sub = region ? (region.length === 4 ? region[0].toUpperCase() + region.slice(1).toLowerCase() : region.toUpperCase()) : "";
  const tag = sub ? `${base.toLowerCase()}-${sub}` : base.toLowerCase();
  return LANG_RE.test(tag) ? tag : "";
}

/**
 * R1607: Telugu written in English letters, the way Telugu creators type on Instagram and YouTube. A caption version in
 * its own right ("te" and "te-Latn" can sit side by side); older clients send "te" with script "latin" for the same.
 */
export const TENGLISH = "te-Latn";

/** Languages normally written in other scripts: "<code>-Latn" is that language typed in English letters. */
const NON_LATIN = new Set(["te", "hi", "ta", "kn", "ml", "bn", "mr", "gu", "pa", "ur", "or", "as", "ne", "si", "ar", "ru", "ja", "ko", "zh", "th", "fa", "sa", "kok", "mai", "bho"]);
const LATIN_NAMES: Record<string, string> = { te: "Tenglish", hi: "Hinglish", ta: "Tanglish" };

/**
 * R1607: a caption version's key. The base language, with "-Latn" kept when a language written in another script is
 * typed in English letters (Tenglish = "te-Latn"); regions are dropped ("pt-BR" -> "pt"). "" when it is not a language.
 */
export function langKey(code: unknown): string {
  const s = String(code ?? "").trim();
  if (/^tenglish$/i.test(s)) return TENGLISH;
  const n = normalizeLang(s);
  const [b, sub] = n.split("-");
  if (!b) return "";
  return sub === "Latn" && NON_LATIN.has(b) ? `${b}-Latn` : b;
}

/** True for a key typed in English letters ("te-Latn"). */
export const isLatinKey = (code: string) => /-Latn$/i.test(code);

/** The caption-version pickers: the spoken languages, with Tenglish right after Telugu. Subtitles keep CAPTION_LANGUAGES. */
export const VERSION_LANGUAGES: CaptionLanguage[] = CAPTION_LANGUAGES.flatMap((l) => (l.code === "te" ? [l, { code: TENGLISH, name: "Tenglish" }] : [l]));

/** R1177: Whisper names the language in lower-case English ("english", "hindi"); these are the ones it knows
 * beyond CAPTION_LANGUAGES. Names only, so a code passes through normalizeLang unchanged. */
const MORE_NAMES: Record<string, string> = {
  dutch: "nl", polish: "pl", ukrainian: "uk", vietnamese: "vi", thai: "th", malay: "ms", tagalog: "tl", filipino: "tl",
  swahili: "sw", persian: "fa", hebrew: "he", greek: "el", czech: "cs", romanian: "ro", hungarian: "hu", swedish: "sv",
  danish: "da", norwegian: "no", finnish: "fi", catalan: "ca", sindhi: "sd", sanskrit: "sa", burmese: "my", khmer: "km",
  lao: "lo", sinhalese: "si", mandarin: "zh", cantonese: "yue", castilian: "es", panjabi: "pa", bangla: "bn",
};

/** "Hindi" / "hindi" -> "hi"; a code is returned as it came; anything unknown -> "". */
export function langCodeFromName(name: unknown): string {
  const s = String(name ?? "").trim().toLowerCase();
  if (!s) return "";
  return CAPTION_LANGUAGES.find((l) => l.name.toLowerCase() === s)?.code ?? MORE_NAMES[s] ?? (LANG_RE.test(s) ? s : "");
}

/** "te" -> "Telugu"; an unknown tag is shown as it is. */
export function languageName(code: string): string {
  if (!code) return "";
  const [b, sub] = code.split("-");
  const base = b.toLowerCase();
  const name = CAPTION_LANGUAGES.find((l) => l.code === base)?.name;
  if (name && sub && sub.toLowerCase() === "latn" && NON_LATIN.has(base)) return LATIN_NAMES[base] ?? `${name} in English letters`;
  return name ?? code;
}

export const isEnglish = (code: string) => code.split("-")[0].toLowerCase() === "en";
