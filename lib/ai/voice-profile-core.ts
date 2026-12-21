/**
 * R1543: the creator's voice as numbers, not only examples. Eight pasted captions told the model "match this", and it
 * matched the words it liked; a profile says it outright: how long they write, how many lines, emoji or none, all
 * lowercase or not, a question at the end, the openers and sign-offs they reuse, the script they write in. The samples
 * shown are the ones closest to the post being written (R1543), so a food reel is matched to their food captions.
 * R1549: the same profile per platform, so their LinkedIn voice is not their Instagram voice.
 * Pure: tested in tests/round-1543-voice-learning.test.ts.
 */
import { contentWords } from "./grounding-core";

export interface VoiceProfile {
  n: number;
  /** Median characters, hashtag lines left out. */
  length: number;
  /** Median lines with words in them. */
  lines: number;
  /** Share (0 to 1) of captions with at least one emoji, and the median count when they have any. */
  emojiShare: number;
  emojiEach: number;
  /** Share written all in lowercase. */
  lowercase: number;
  /** Share that end on a question. */
  question: number;
  /** Share with an exclamation mark. */
  exclaim: number;
  /** Share with hashtags in the caption itself. */
  hashtags: number;
  /** First words (two at most) used to open two or more captions. */
  openers: string[];
  /** Last lines used to close two or more captions. */
  signoffs: string[];
  /** The script most of their words are in, and whether they mix Hindi words in Latin letters. */
  script: "latin" | "devanagari" | "other";
  hinglish: boolean;
}

const EMOJI = /\p{Extended_Pictographic}/gu;
const TAG_LINE = /^\s*(hashtags|keywords)\s*:/i;
const HINGLISH = /\b(hai|hain|nahi|nahin|kya|kyun|yaar|bhai|accha|acha|bas|matlab|kuch|sab|bohot|bahut|mera|meri|tera|tumhe|aap|apna|chalo|karo|kar|raha|rahi|toh)\b/gi;

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const share = (xs: boolean[]) => (xs.length ? Math.round((xs.filter(Boolean).length / xs.length) * 100) / 100 : 0);

/** The caption without its labelled hashtag lines and loose trailing tags. */
export function bodyOf(caption: string) {
  return caption
    .split("\n")
    .filter((l) => !TAG_LINE.test(l))
    .join("\n")
    .replace(/(\s#[\p{L}\p{N}_]+)+\s*$/u, "")
    .trim();
}

function repeated(items: string[], min = 2, max = 3) {
  const count = new Map<string, number>();
  for (const i of items) if (i) count.set(i, (count.get(i) ?? 0) + 1);
  return [...count.entries()]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([k]) => k);
}

/** The profile of a set of captions; null under two (one caption is not a voice). */
export function profileOf(samples: readonly string[]): VoiceProfile | null {
  const bodies = samples.map(bodyOf).filter((b) => b.length >= 10);
  if (bodies.length < 2) return null;
  const lines = bodies.map((b) => b.split("\n").filter((l) => l.trim()));
  const emoji = bodies.map((b) => b.match(EMOJI)?.length ?? 0);
  const letters = bodies.join(" ");
  const deva = (letters.match(/[\u0900-\u097F]/g) ?? []).length;
  const latin = (letters.match(/[A-Za-z]/g) ?? []).length;
  const other = (letters.match(/\p{L}/gu) ?? []).length - deva - latin;
  return {
    n: bodies.length,
    length: median(bodies.map((b) => b.length)),
    lines: median(lines.map((l) => l.length)),
    emojiShare: share(emoji.map((e) => e > 0)),
    emojiEach: median(emoji.filter((e) => e > 0)),
    lowercase: share(bodies.map((b) => /\p{Ll}/u.test(b) && !/\p{Lu}/u.test(b))),
    question: share(bodies.map((b) => /\?\s*\p{Extended_Pictographic}*\s*$/u.test(b))),
    exclaim: share(bodies.map((b) => b.includes("!"))),
    hashtags: share(samples.map((s) => /(^|\s)#[\p{L}\p{N}_]+/u.test(s))),
    openers: repeated(lines.map((l) => (l[0] ?? "").toLowerCase().match(/[\p{L}\p{N}']+/gu)?.slice(0, 2).join(" ") ?? "")),
    signoffs: repeated(lines.filter((l) => l.length > 1).map((l) => l[l.length - 1].trim().toLowerCase()).filter((l) => l.length <= 60)),
    script: deva > latin ? "devanagari" : other > latin ? "other" : "latin",
    hinglish: latin > deva && bodies.filter((b) => (b.match(HINGLISH)?.length ?? 0) >= 2).length >= Math.ceil(bodies.length / 3),
  };
}

const often = (x: number) => (x >= 0.8 ? "almost always" : x >= 0.5 ? "usually" : x >= 0.25 ? "sometimes" : x > 0 ? "rarely" : "never");

/** The profile in plain lines for the prompt. */
export function profileNote(p: VoiceProfile): string {
  const out = [
    `About ${p.length} characters over ${p.lines} line${p.lines === 1 ? "" : "s"}.`,
    p.emojiShare === 0 ? "No emoji." : `Emoji: ${often(p.emojiShare)}, about ${p.emojiEach} when they do.`,
    p.lowercase >= 0.6 ? "All lowercase, no capitals." : "",
    p.question >= 0.4 ? `They ${often(p.question)} end on a question.` : "",
    p.exclaim === 0 ? "No exclamation marks." : p.exclaim >= 0.6 ? "They like exclamation marks." : "",
    p.hashtags >= 0.6 ? "Hashtags sit in the caption itself." : "",
    p.openers.length ? `Openers they reuse: ${p.openers.map((o) => `"${o}"`).join(", ")}.` : "",
    p.signoffs.length ? `Sign-offs they reuse: ${p.signoffs.map((o) => `"${o}"`).join(", ")}.` : "",
    p.hinglish ? "They mix Hindi words in Latin letters (Hinglish): keep that mix." : p.script === "devanagari" ? "They write in Devanagari." : "",
  ].filter(Boolean);
  return out.join(" ");
}

/**
 * The samples most like the post being written: shared telling words first, newest first on a tie. Always the
 * newest few when nothing is shared, so a new topic still sounds like them.
 */
export function closestSamples(samples: readonly string[], about: string | null | undefined, k = 4): string[] {
  if (!about?.trim() || samples.length <= k) return samples.slice(0, k);
  const want = new Set(contentWords(about));
  const scored = samples.map((s, i) => ({ s, i, score: contentWords(s).filter((w) => want.has(w)).length }));
  return scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, k)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s);
}

/**
 * R1549: how the creator writes on one platform, said only where it differs from their voice overall (a longer
 * LinkedIn, no emoji on X). Empty when the platform has under two samples or nothing stands out.
 */
export function platformNote(name: string, own: VoiceProfile | null, all: VoiceProfile | null): string {
  if (!own) return "";
  if (!all) return `On ${name}: ${profileNote(own)}`;
  const diff: string[] = [];
  if (own.length >= all.length * 1.5 || own.length <= all.length / 1.5) diff.push(`about ${own.length} characters`);
  if (own.lines !== all.lines && Math.abs(own.lines - all.lines) >= 2) diff.push(`${own.lines} lines`);
  if ((own.emojiShare === 0) !== (all.emojiShare === 0)) diff.push(own.emojiShare === 0 ? "no emoji" : "emoji");
  if (Math.abs(own.lowercase - all.lowercase) >= 0.5) diff.push(own.lowercase >= 0.5 ? "all lowercase" : "normal capitals");
  if (Math.abs(own.question - all.question) >= 0.5) diff.push(own.question >= 0.5 ? "ending on a question" : "no closing question");
  return diff.length ? `On ${name} they write differently: ${diff.join(", ")}.` : "";
}
