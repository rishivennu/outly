import { CAPTION_LANGUAGES, isCaptionLanguage, type CaptionLanguage } from "../../ai/adapt-core";

/**
 * R1598: the language a creator wants captions in, read from the chat ("write captions in Telugu") and shown on the
 * preview card. Pure: shared by the rules, the card and the tests. The writer's own instruction is lib/ai/adapt-core.ts
 * languageLine; "video" adds none, so the default is the writer as it was.
 */
export { CAPTION_LANGUAGES, isCaptionLanguage, type CaptionLanguage };

export const LANGUAGE_LABEL: Record<CaptionLanguage, string> = { video: "Same as the video", en: "English", te: "Telugu", hi: "Hindi", ta: "Tamil", "te-en": "Telugu + English", "te-Latn": "Tenglish" };

const NAME = "(telugu|telgu|hindi|tamil|english)";
const CODE: Record<string, CaptionLanguage> = { telugu: "te", telgu: "te", hindi: "hi", tamil: "ta", english: "en" };
const MIXED = /\b(?:telu?gu ?(?:\+|and|&|with|-|\/)? ?english|english ?(?:\+|and|&|with|-|\/) ?telu?gu|telu?gu mix(?:ed)?|mix(?:ed)? (?:of )?telu?gu(?: and english)?)\b/;
/** R1607: Tenglish is Telugu typed in English letters, a language of its own (not Telugu script mixed with English). */
const TENGLISH = /\b(?:tenglish|telugu in english (?:letters|script)|roman(?:ised|ized)? telugu|telugu (?:in )?roman(?:ised|ized)?)\b/;
const SAME = /\b(?:same (?:language )?as (?:the |my |their )?(?:videos?|reels?|clips?)|(?:the )?video'?s (?:own )?language|language (?:of|in|spoken in) the videos?|original language)\b/;
const SINGLE = [
  new RegExp(`\\b(?:in|into|to) ${NAME}\\b`),
  new RegExp(`\\b${NAME} (?:captions?|language|lo|mein|me)\\b`),
  new RegExp(`\\btranslate\\b.*\\b${NAME}\\b`),
  new RegExp(`\\b(?:make|switch|change|turn) (?:them|it|those|these|(?:the )?captions?) ${NAME}\\b`),
  // A one-word answer: "Telugu", "Hindi please".
  new RegExp(`^${NAME}(?: please| only| captions?)?[.!]?$`),
];

/** The caption language a message names, or null. Hashtags ("#telugu") never count. */
export function languageIn(text: string): CaptionLanguage | null {
  const s = text.toLowerCase().replace(/#[\p{L}\p{N}_]+/gu, " ").replace(/\s+/g, " ");
  if (TENGLISH.test(s)) return "te-Latn";
  if (MIXED.test(s)) return "te-en";
  if (SAME.test(s)) return "video";
  for (const re of SINGLE) {
    const m = re.exec(s);
    if (m) return CODE[m[1]!]!;
  }
  return null;
}

/** What a language button on the preview card says in the chat; languageIn reads it back. */
export function languageSay(l: CaptionLanguage): string {
  return l === "video" ? "Write them in the same language as the video" : l === "te-en" ? "Write them in Telugu and English mixed" : l === "te-Latn" ? "Write them in Tenglish" : `Write them in ${LANGUAGE_LABEL[l]}`;
}

/** "Telugu" for the preview's lead line; nothing for the default. */
export const languageNote = (l: CaptionLanguage | null | undefined): string => (l && l !== "video" ? ` Written in ${LANGUAGE_LABEL[l]}.` : "");

type Pointer = { next: (n: number) => string; last: string };
/** The series pointer in the caption's own language. Telugu with English mixed uses the Telugu one. */
const POINTER: Partial<Record<CaptionLanguage, Pointer>> = {
  te: { next: (n) => `Part ${n} తర్వాత వస్తుంది. మిస్ అవ్వకుండా Follow చేయండి.`, last: "ఇదే చివరి Part. Profile లో Part 1 నుంచి చూడండి." },
  hi: { next: (n) => `Part ${n} आगे आएगा। मिस न करें, Follow करें।`, last: "यह आख़िरी Part है। Profile पर Part 1 से देखें।" },
  ta: { next: (n) => `Part ${n} அடுத்து வரும். தவறவிடாமல் Follow செய்யுங்கள்.`, last: "இதுதான் கடைசி Part. Profile-ல் Part 1-இலிருந்து பாருங்கள்." },
  "te-Latn": { next: (n) => `Part ${n} next vasthundi. Miss avvakunda Follow cheyandi.`, last: "Idhe last Part. Profile lo Part 1 nunchi chudandi." },
};
const EN: Pointer = { next: (n) => `Part ${n} is next. Follow so you don't miss it.`, last: "That's the last part. Start from Part 1 on the profile." };
export const seriesPointer = (l: CaptionLanguage | null | undefined): Pointer => POINTER[l === "te-en" ? "te" : (l ?? "video")] ?? EN;
