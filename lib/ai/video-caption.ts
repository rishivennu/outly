import "server-only";
import { asTags, gemini, type GeminiOpts } from "./creative";
import type { Verdict } from "./llm-core";
import { withHashtags } from "./adapt-core";
import { captionRules } from "./engine-store";
import { isEnglish, isLatinKey, langKey, LANG_RE, languageName } from "../captions/languages";
import { nativeScript, versionProblem } from "../captions/multilingual-core";
import { guardVerdict } from "./caption-guard-core";
import { CLICHE_RULE } from "./cliche-core";
import { copiesSpeech, NATURAL_VOICE, SPOKEN_REGISTER, TRANSCRIPT_RULE } from "./natural-voice";
import { factsBlock, factsOf } from "./grounding-core";
import { redoPrompt, type Redo } from "./redo-core";

/**
 * 1160: the assistant watches a video and writes the creator's "what's this video about" story: the plain caption
 * the hook writer and the platform writers already work from. Until now the creator typed it themselves. It sees a
 * handful of still frames spread across the video in order (read in the browser from the file, so nothing waits on
 * the upload) and, when the video's captions have already been read, what is said in it.
 *
 * R1180: with Gemini out of the way (NVIDIA Super VL first, Kimi behind it) the answer read like a frame-by-frame
 * report ("A scene shows a sign that says HQ BOARD MEETING... The final scene shows..."), copying the burned-in
 * subtitles. Gemini had been working out the point on its own; the others need to be asked. So the model now says
 * what it saw, then the point of the reel (the joke, payoff or takeaway), then the caption the creator would post,
 * in that order, so the caption is written after it has looked and understood. A caption that still narrates frames
 * is asked for once more. Measured 11-17 on Reels 50-53: Super VL 1.5-2 s, every caption on the point.
 *
 * R1540 (12-21, a 49 s draft got "couldn't watch your video" nine times in a row): NVIDIA's picture screening was
 * down (503), and the one model that answered sent a cut-off reply that parsed to nothing, which was then cached for
 * ten minutes, so every retry replayed it. Now an answer without a real caption is turned down inside the model race
 * (the next model is asked, nothing is cached), and when no model can look at the frames but the video has words,
 * the text models write it from what is said.
 */
export type VideoStory = { story: string; seen?: string };

const asText = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const SYSTEM = `You are the social media manager for a short-form video creator. You watch their video (still frames in order, and sometimes what is said in it) and write the caption they post with it.
First work out the point: the joke, the twist, the surprise or the feeling a viewer leaves with. The caption reacts to that moment; it never retells the plot.
Words burned into the frames are usually subtitles of what is said: read them to understand the video, never copy them line after line.
${TRANSCRIPT_RULE}
Never describe the frames or narrate scenes: no "scene", "frame", "shows", "we see", "in this video", "the video", "the final shot".
Write the caption in the language and script the speaker uses (or the words on screen when nothing is said). Hindi and English mixed in Latin letters stays that way. Never translate it to English unless asked.
${SPOKEN_REGISTER}
Use only what is really shown or said. Never invent names, relationships (my kid, my boss), places, numbers, prices, dates, products or claims; when a brand or app appears, call it exactly what the video calls it. Never promise a link, a discount or a giveaway the video does not mention.
No em dashes. No hashtags inside the caption: they go in their own field.
${NATURAL_VOICE}
${CLICHE_RULE}`;

/** The transcript is the creator's own words, so it is kept whole up to this many characters. */
export const TRANSCRIPT_MAX = 6000;

/** R1480: the spoken language the transcript was read in, as a hint. English, "auto" or a bad tag adds nothing.
 * R1607: the creator's pick or a sure detection; Tenglish ("te-Latn") is Telugu written in English letters. */
export function languageHint(code: string | null | undefined, transcript?: string | null) {
  const c = (code ?? "").trim();
  if (!c || !LANG_RE.test(c) || isEnglish(c)) return "";
  const k = langKey(c);
  if (isLatinKey(k)) {
    const spoken = languageName(k.split("-")[0]);
    return ` The speaker talks in ${spoken}: write the caption in ${languageName(k)}, ${spoken} words written in plain English letters (no ${spoken} script, no accents), with the English words they use kept in English. Never write it as an English caption.`;
  }
  // R1607b: always the language's own script, as the verdict checks; romanised speech is its own key ("te-Latn").
  const script = (nativeScript(k) ?? "Latin") !== "Latin";
  // R1607c: with nothing heard the models fell back to English letters; the frames tell the story, the script stays.
  const unheard = script && !transcript?.trim() ? ` Nothing said in it was heard, so the frames tell the story, but the caption is still written in ${languageName(c)} script, never in English letters.` : "";
  return ` The speaker talks in ${languageName(c)}: write the caption in ${languageName(c)}${script ? `, in ${languageName(c)} script` : ""}, with the English words they use kept in English. Never write it as an English caption or translate it.${unheard}`;
}

/** R1607c: the ask again after every answer came in the wrong script: the race cannot say why, so this does. */
export function scriptAgain(code: string | null | undefined): string {
  const c = (code ?? "").trim();
  if (!c || !LANG_RE.test(c) || isEnglish(c) || isLatinKey(langKey(c)) || (nativeScript(langKey(c)) ?? "Latin") === "Latin") return "";
  return `\nYour last answer was not in ${languageName(c)} script. Write the caption in ${languageName(c)}, in ${languageName(c)} script (English words they use may stay in English letters), the way the creator would type it.`;
}

/** R1607b: the first line is a tip that fits any video ("Stop splitting the bill, here's why"). */
export const tipOpener = (caption: string) => /^\s*(stop|quit)\b[^\n]{0,80}?,?\s*here['\u2019]?s (why|how)\b/i.test(caption.split("\n").find((l) => l.trim()) ?? "");

/** R1607: a caption meant for this language that is in another one (an English caption for a Telugu reel). */
export function captionLanguageProblem(caption: string, language: string | null | undefined): string | null {
  const c = (language ?? "").trim();
  if (!c || !LANG_RE.test(c) || isEnglish(c)) return null;
  const bad = versionProblem(langKey(c), caption, isLatinKey(langKey(c)) ? "latin" : "native");
  return bad && !/only \d+ chars/.test(bad) ? bad : null;
}

const ANSWER = `Answer in JSON only:
{"seen": string, "point": string, "caption": string, "hashtags": string}`;

export function videoPrompt(frames: number, transcript: string | null, duration?: number | null, language?: string | null) {
  const len = duration && duration > 0 ? ` It is ${Math.round(duration)} seconds long.` : "";
  const lang = languageHint(language, transcript);
  const heard = transcript ? `\nWhat is said in it, in order:\n"""\n${transcript.slice(0, TRANSCRIPT_MAX)}\n"""${factsBlock(factsOf([transcript]))}` : "\nThere is no transcript: go by what the frames show.";
  return `These are ${frames} frame${frames === 1 ? "" : "s"} from one video, in order from start to end.${len}${lang}${heard}
${ANSWER}
- seen: one sentence under 160 characters on what is on screen: the look (live action, animation, screen recording, talking head...), the setting, who or what appears, and any brand or product shown.
${FIELDS}`;
}

/** R1540: no model could look at the frames, so the caption is written from what is said in the video. */
export function heardPrompt(transcript: string, duration?: number | null, language?: string | null) {
  const len = duration && duration > 0 ? ` It is ${Math.round(duration)} seconds long.` : "";
  return `The frames of this video could not be looked at, so go by what is said in it, in order from start to end.${len}${languageHint(language, transcript)}
"""
${transcript.slice(0, TRANSCRIPT_MAX)}
"""${factsBlock(factsOf([transcript]))}
${ANSWER}
- seen: an empty string (nothing was looked at).
${FIELDS}`;
}

const FIELDS = `- point: one sentence on what the video is really about for a viewer: the joke, the payoff or the feeling. Not a summary of events.
- caption: the caption this creator posts with the video, in their own voice (first person when they speak to camera, otherwise talking to the viewer), the way they would type it. 1 to 3 short lines that react to the moment; the first line makes someone stop without giving the payoff away. A question at the end only when a person would really ask it; never "link in bio" unless the video says it. About 40 to 220 characters, up to 2 emoji, no hashtags.
- With speech, the caption tells THIS video's story: the names, the twist and the numbers or money said. Never a tip that fits any video ("stop X, here's why"). Use capital letters where the script has them.
- hashtags: 3 to 6 hashtags as "#a #b", niche and specific to what is shown or said, nothing off-topic, in English letters even when the caption is in another script (at most one tag in that script).`;

/** A frame-by-frame report instead of a caption: "A scene shows...", "The final scene...", "In this video we see...". */
export function narrates(text: string): boolean {
  const hits = text.match(/\b(scenes?|frames?|we see|is shown|are shown|in this video|the video shows|the final shot|on screen,)\b|\bshows? (a|an|the|one|two|three)\b/gi);
  return (hits?.length ?? 0) >= 2 || /^\s*(a|an|the)\b[^.\n]{0,80}\b(scene|frame|shot)\b/i.test(text);
}

const AGAIN = `\nYour last answer described the frames instead of writing a caption. Write the caption a creator would really post: a short, natural reaction to the moment, the way they would type it.`;

const tidy = (s: string) =>
  s
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "")
    .replace(/\s*[\u2014\u2013]\s*/g, ", ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 1500);

/** R1510: the model's hashtags, at most 6, without the ones the playbook bans. Empty when it sent none. */
async function videoTags(v: unknown): Promise<string> {
  const all = asTags(v).split(/\s+/).filter(Boolean);
  if (!all.length) return "";
  const banned = new Set((await captionRules()).bannedTags.map((t) => t.toLowerCase()));
  return all.filter((t) => !banned.has(t.slice(1).toLowerCase())).slice(0, 6).join(" ");
}

/** R1540: shorter than this is a cut-off or empty reply, never a caption (the prompt asks for about 40 to 220 characters). */
export const CAPTION_MIN = 30;

/** R1540: why a video answer can't go in the caption box, or null. Checked inside the model race, so the next model is asked. */
export function videoAnswerProblem(a: Record<string, unknown>): string | null {
  // An older answer shape ({"story"}) still counts: the caption is what goes in the box either way.
  const c = tidy(asText(a.caption) || asText(a.story));
  if (!c) return "no caption";
  return c.length < CAPTION_MIN ? `caption only ${c.length} chars` : null;
}

/**
 * R1541 + R1542: videoAnswerProblem, then the cliche and grounding guard. Grounded in what is said when there is a
 * transcript (the frames themselves can't be read here, so without one only cliches are checked). A redo also has to
 * differ from the caption the creator turned down.
 */
export function videoVerdict(transcript: string | null, voice?: string, previous?: string, language?: string | null) {
  return (a: Record<string, unknown>): Verdict => {
    const bad = videoAnswerProblem(a);
    if (bad) return bad;
    const c = tidy(asText(a.caption) || asText(a.story));
    if (previous && sameCaption(c, previous)) return { why: "same caption again", soft: true, keep: true };
    // R1607b: the next model is asked, and a caption in the wrong language is never used after all: the language is the
    // creator's pick or a sure one, so no caption (Try again) beats an English one labelled Telugu.
    const wrong = captionLanguageProblem(c, language);
    if (wrong) return { why: wrong, soft: true };
    if (tipOpener(c)) return { why: "a tip that fits any video", soft: true };
    // R1622: what the recogniser heard, pasted in as the caption with its garbled spelling (scheduled for 01-01).
    if (copiesSpeech(c, transcript)) return { why: "the transcript copied out", soft: true };
    // Only what the creator said is a source: the model's own "seen" and "point" would vouch for a number it made up.
    return guardVerdict([c], { sources: [transcript], voice, ground: !!transcript });
  };
}

/** Two captions that open with the same line, or are the same words, are the same caption to the creator. */
export function sameCaption(a: string, b: string) {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const first = (s: string) => norm(s.split("\n").find((l) => l.trim()) ?? "");
  return norm(a) === norm(b) || (!!first(a) && first(a) === first(b));
}

/** The whole watch fits in the route's 60 s, with room to answer. */
const BUDGET_MS = 55_000;

/** Null when no model could watch the video in time (and, when it has words, none could write it from them). */
export async function generateVideoStory(
  frames: { mime: string; data: string }[],
  transcript: string | null,
  opts: GeminiOpts & { voice?: string; duration?: number | null; language?: string | null; redo?: Redo | null } = {},
): Promise<VideoStory | null> {
  const { voice, duration, language, redo, ...rest } = opts;
  // R1545: a caption the creator turned down (Regenerate caption, with or without a reason) is shown to the model, so
  // the new one is really new and fixes what they said was wrong; it also keeps the 10-minute memory from replaying it.
  const redoText = redoPrompt(redo);
  const valid = videoVerdict(transcript, voice, redo?.previous, language);
  const began = Date.now();
  const left = (most: number) => Math.min(most, rest.timeoutMs ?? most, BUDGET_MS - (Date.now() - began));
  /** Enough time left for one more ask (a caller's own short timeout counts as enough). */
  const room = (most: number) => left(most) >= Math.min(5_000, rest.timeoutMs ?? 5_000);
  type Answer = { caption?: unknown; story?: unknown; seen?: unknown; hashtags?: unknown };
  const ask = (extra = "") =>
    gemini<Answer>(SYSTEM + (voice ?? ""), videoPrompt(frames.length, transcript, duration, language) + redoText + extra, {
      temperature: redo ? 0.9 : 0.7,
      ...rest,
      timeoutMs: left(30_000),
      valid,
      ...(extra ? { cacheKey: undefined } : {}),
      images: frames,
    });
  let g = await ask();
  // R1540: no model could look at the frames. The text models (more of them, and up far more often) write it from what is said.
  const fromWords = !g && !!transcript && !rest.signal?.aborted && room(20_000);
  if (fromWords) g = await gemini<Answer>(SYSTEM + (voice ?? ""), heardPrompt(transcript!, duration, language) + redoText, { temperature: redo ? 0.9 : 0.7, ...rest, timeoutMs: left(20_000), valid, images: undefined });
  // R1607c: every model wrote it in the wrong script (often a silent or unheard video): asked once more, saying so.
  const nudge = !g && !fromWords && !rest.signal?.aborted ? scriptAgain(language) : "";
  if (nudge && room(20_000)) g = await ask(nudge);
  let story = tidy(asText(g?.caption) || asText(g?.story));
  // Asking again means looking at the frames again: not when no model could look at them.
  if (g && story && !fromWords && narrates(story) && !rest.signal?.aborted && room(30_000)) {
    const again = await ask(AGAIN);
    const better = tidy(asText(again?.caption) || asText(again?.story));
    if (again && better && !narrates(better)) (g = again), (story = better);
  }
  if (!g || !story) return null;
  // R1510: the caption comes with hashtags on their own labelled line, which every platform then reads as keywords.
  const tags = await videoTags(g.hashtags);
  if (tags) story = withHashtags(story, tags);
  const seen = tidy(asText(g.seen)).slice(0, 300);
  return seen ? { story, seen } : { story };
}
