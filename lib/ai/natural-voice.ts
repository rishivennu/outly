/**
 * R1607c: captions that read like a person, not a marketing template. The watch, the language versions, the mixed
 * caption and the platform writers all carry NATURAL_VOICE, and the caption guard (caption-guard-core) turns down a
 * caption built on one of TEMPLATES softly: the next model is asked, and when every model writes one it is still used.
 * Pure: tested in tests/round-1607-voice.test.ts.
 */

export const NATURAL_VOICE = `Sound like the creator typing to their own followers: casual, spoken, warm and short. Not a marketer, not an ad.
React to this post's own moment (the funny bit, the twist, the number, the relatable part). A story stays a story: never turn it into a tip, a lesson or advice.
Name at least one concrete thing from THIS post (what happened, who, the number or amount, the turn it took), so the caption could never sit under another video.
No fixed structure: 1 to 3 short lines. End with a question or a nudge only when a real person would ask it, about this post; never a template call to action.
Never use these templates: "here's why", "here's how", "why it matters", "save this", "send this to a friend who", "tag someone who", "let that sink in", "you won't believe", "the lesson", "pro tip", "this is your sign", "this video feels so real", "watch till the end", "relatable, right?". Never talk about "this video" itself.
Up to 2 emoji where a person would put them. Normal sentence case, never all lowercase and never Title Case.`;

/** Indian languages, for the prompts that write them. */
export const SPOKEN_REGISTER =
  "Indian languages are written in the everyday spoken register people type on Instagram and YouTube, never textbook, news or translated language: keep the English words people really say (party, plan, budget, bill, shock) in English letters inside native-script captions, and pick the everyday word over the formal one. In Telugu, join lines the way people talk, never with the book word \u0c2e\u0c30\u0c3f\u0c2f\u0c41.";

/** Hashtags for a video in any language. */
export const TAGS_RULE =
  "Hashtags: 3 to 6 topic tags people really search, in English letters, also for a video in an Indian language (at most one tag in its own script). Never generic reach tags like #viral #trending #fyp #foryou #explore #reels.";

interface Template {
  label: string;
  re: RegExp;
}

const t = (label: string, re: RegExp): Template => ({ label, re });

const APOS = "['\u2019]";

export const TEMPLATES: readonly Template[] = [
  t("here's why", new RegExp(`\\bhere${APOS}?s (why|how)\\b`, "i")),
  t("why it matters", /\bwhy (it|this|that) (matters|is important)\b/i),
  t("save this", /\bsave this\b(?! (money|much|time))|\bsave it for\b/i),
  t("send this to a friend", /\bsend (this|it) to (a |the |your |that )?(friend|someone|anyone|bestie|buddy)\b/i),
  t("tag someone", /\btag (someone|a friend|your (friend|bestie)|that friend|the friend)\b/i),
  t("let that sink in", /\blet (that|this) sink in\b/i),
  t("the lesson", /\bthe (real )?lesson\b/i),
  t("pro tip", /\bpro[\s-]tip\b/i),
  t("this is your sign", /\bthis is your sign\b/i),
  t("why it matters (te)", /(ఇది )?ఎందుకు ముఖ్యమో|\b(idi )?enduku mukhyamo\b/i),
  t("send this to a friend (te)", /(స్నేహితుడికి|స్నేహితులకు|ఫ్రెండ్‌?కి) పంపండి|\bsnehitu(diki|laku) pampandi\b/i),
  t("why it matters (hi)", /(यह|ये) क्यों (ज़|ज)रूरी है|\b(ye|yeh) kyu[n]? (zaroori|zaruri|jaruri) hai\b/i),
  t("this video feels real", /\b(this|the) (video|reel|clip) (feels|is|looks) (so |too |very )?(real|relatable)\b|\bee (video|reel) (chusthe|chuste|chusthunte)\b|\breal ?ga anipisth?undi\b|ఈ (వీడియో|రీల్) చూస్తే|రియల్ ?గా అనిపిస్తుంది|\b(ye|yeh|is) (video|reel) (ko )?(dekh ?ke|dekhkar)\b/i),
  t("watch till the end", /\bwatch (till|until|to|til) the end\b|\bend (varaku|daaka|dhaaka) chudandi\b|चूकना मत|\bend tak (dekho|dekhna)\b/i),
  t("relatable, right?", /\b(so )?relatable,? (right|na|kada|haina)\b|\bso relatable\b|\b(who|anyone) (else )?(can )?relate\b|\bcan you relate\b/i),
  t("send this to a friend (hi)", /(दोस्त|दोस्तों) को (भेजें|भेजो|भेजिए)|\bdost(on)? ko (bhejo|bhejein|bhejiye|bhejen) jo\b/i),
];

/** The templates in `text`, by label, each once. A phrase the creator said themselves (`own`) is theirs, never counted. */
export function templateHits(text: string, own: readonly string[] = []): string[] {
  const mine = own.join("\n");
  return TEMPLATES.filter((k) => k.re.test(text) && !k.re.test(mine)).map((k) => k.label);
}

/** R1607c: the transcript is speech recognition, with its slips; it is for understanding the video, never for copying. */
export const TRANSCRIPT_RULE =
  "What is said comes from speech recognition and can have garbled words or broken, repeated syllables. Use its facts (who, what happened, the amounts and the turn it took) and say them in fresh, clean words: never copy it line by line and never copy a garbled bit.";

const VIRAMA = "\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D";
/** Consonants with no vowel at all ("క్క్"): no word in any Indian script is spelled that way. */
const VOWELLESS = new RegExp(`^(\\p{L}[${VIRAMA}]){2,}$`, "u");
const LAUGH = /^(ha|he|hi|ho|hu|lol|ok|no|na|yes|ya|yo|bye)+$/;
/** One Indic consonant letter on its own ("म"), not an independent vowel ("ఆ", "ఓ"): every Indic block puts its vowels at offsets 0x04-0x14. */
const bareConsonant = (w: string) => {
  const cs = [...w];
  if (cs.length !== 1) return false;
  const cp = cs[0].codePointAt(0) ?? 0;
  return cp >= 0x900 && cp <= 0xdff && ((cp & 0x7f) < 0x04 || (cp & 0x7f) > 0x14) && /\p{L}/u.test(cs[0]);
};
const nonLatin = (w: string) => /\p{L}/u.test(w) && !/^[\p{Script=Latin}\p{M}]+$/u.test(w);

/**
 * R1607c: a caption that copied the recogniser's junk: a vowelless syllable, a broken syllable said three times, or
 * two short broken syllables each said twice in a row ("ఒక్ ఒక్ క్క్ క్క్"). A word said twice for stress passes.
 */
export function brokenSpeech(text: string): boolean {
  const words = text.toLowerCase().split(/[\s.,!?\u2026:;"'()\u2019]+/u).filter(Boolean);
  if (words.some((w) => VOWELLESS.test(w))) return true;
  const runs: { w: string; n: number }[] = [];
  for (const w of words) {
    const last = runs[runs.length - 1];
    if (last?.w === w) last.n++;
    else runs.push({ w, n: 1 });
  }
  const stutter = (r: { w: string; n: number } | undefined) => !!r && r.n >= 2 && [...r.w].length <= 4 && !/^\p{N}+$/u.test(r.w) && !LAUGH.test(r.w);
  // A native word said for stress ("చాలా చాలా చాలా", "ఆ ఆ ఆ") is natural; only a broken syllable (no vowel sign, or a bare consonant) counts.
  const broken = (w: string | undefined) => !!w && nonLatin(w) && (VIRAMA.includes(w.slice(-1)) || bareConsonant(w));
  return runs.some((r, i) => (stutter(r) && broken(r.w) && r.n >= 3) || (stutter(r) && stutter(runs[i + 1]) && (!nonLatin(r.w) || broken(r.w) || broken(runs[i + 1]?.w))));
}

/**
 * R1622: a long native-script caption that is the recogniser's text pasted in, garbled spelling and all:
 * most of its runs of four words are in what was heard. Short captions and English-letter ones are never counted: a
 * line the creator said is a fair caption.
 */
export function copiesSpeech(caption: string, heard: string | null | undefined): boolean {
  const list = (s: string) => s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const words = list(caption);
  if (!heard || words.length < 20 || words.filter(nonLatin).length < words.length / 2) return false;
  const runs = (w: string[]) => w.slice(3).map((_, i) => w.slice(i, i + 4).join(" "));
  const said = new Set(runs(list(heard)));
  const mine = runs(words);
  return mine.filter((r) => said.has(r)).length / mine.length >= 0.6;
}

/** Every Brahmic block (0x0900-0x0DFF) lays its consonants out alike, from offset 0x15; each to the letter it sounds like. */
const INDIC = "kkggncc" + "jjnttddnttddnnppbbmyrrlllvsss";
/** A word's consonants as sounds, vowels and "h" dropped, doubles folded: "ఇస్తాయి" and "isthayi" are both "sty". */
function skeleton(w: string): string {
  let out = "";
  if (/^[\p{Script=Latin}\p{M}]+$/u.test(w)) {
    out = w
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/ch/g, "C")
      .replace(/ck|c|q/g, "k")
      .replace(/x/g, "ks")
      .replace(/w/g, "v")
      .replace(/f/g, "p")
      .replace(/z/g, "j")
      .replace(/[aeiouh]/g, "")
      .replace(/C/g, "c");
  } else
    for (const ch of w) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp < 0x900 || cp > 0xdff) continue;
      const o = cp & 0x7f;
      if (o === 0x02) out += "n";
      else if (o >= 0x15 && o < 0x15 + INDIC.length) out += INDIC[o - 0x15];
    }
  return out.replace(/(.)\1+/g, "$1");
}

/** The words of a caption in another script than Latin, as skeletons worth comparing. */
const nativeSkeletons = (text: string) => (text.match(/[\p{L}\p{M}]+/gu) ?? []).filter(nonLatin).map(skeleton).filter((k) => k.length >= 2);

/**
 * R1607d: `latin` is `native` written out in English letters (a Tenglish version that is the Telugu one
 * transliterated), not its own caption: most of the native words come back sounding the same, in the first line
 * or in the whole caption.
 */
export function transliterated(native: string, latin: string): boolean {
  const first = (s: string) => s.split("\n").find((l) => l.trim()) ?? "";
  const share = (n: string, l: string, min: number) => {
    const words = nativeSkeletons(n);
    if (words.length < min) return 0;
    const have = new Set((l.match(/[\p{L}\p{M}]+/gu) ?? []).map(skeleton));
    return words.filter((k) => have.has(k)).length / words.length;
  };
  return share(first(native), first(latin), 3) >= 0.75 || share(native, latin, 4) >= 0.6;
}
