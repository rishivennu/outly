import type { Platform } from "../domain";
import type { Verdict } from "../ai/llm-core";
import { isLatinKey, langKey, languageName, TENGLISH } from "./languages";
import { captionRoom, cleanTags, detectLanguage, fitTags, isIndic, nativeScript, versionProblem } from "./multilingual-core";

/**
 * R1628: the pure half of "say this caption in another language". A caption that already exists is rewritten as it is
 * (same point, joke, call to action, names and numbers), one text per place, so a YouTube description and an Instagram
 * caption of the same post each stay themselves. The writing itself is ./rewrite.ts.
 *
 * Until now a language could only be ADDED next to the video's own one (Original / English / Bilingual / Custom), so
 * "make this caption Tenglish" had no answer anywhere in the app.
 */

export interface RewritePlace {
  /** The destination's own id for a post's row; a platform name for words that are not saved yet. */
  id: string;
  platform: Platform | null;
  text: string;
  hashtags?: string;
}
export interface RewriteItem {
  key: string;
  /** The words sent to the writer: the closing hashtag lines are put aside and put back as they were. */
  text: string;
  tail: string;
  room: number;
  ids: string[];
}

export const REWRITE_ITEMS = 6;

/** "words\n\n#a #b" -> the words, and the closing hashtags with the space before them, so they go back untouched. */
export function splitTail(text: string): { text: string; tail: string } {
  const t = (text ?? "").replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  const m = /(?:\s*(?:^|(?<=\s))#[\p{L}\p{N}\p{M}_]+)+$/u.exec(t);
  if (!m || !m[0].trim()) return { text: t.trim(), tail: "" };
  const head = t.slice(0, m.index);
  return head.trim() ? { text: head.trim(), tail: t.slice(head.trimEnd().length) } : { text: t.trim(), tail: "" };
}

/** Places with the same words are written once; each item keeps the shortest room among its places. */
export function itemsOf(places: readonly RewritePlace[]): RewriteItem[] {
  const out: RewriteItem[] = [];
  for (const p of places) {
    const s = splitTail(p.text);
    if (!s.text) continue;
    const room = Math.max(60, (p.platform ? captionRoom(p.platform) : 2000) - [...s.tail].length);
    const same = out.find((i) => i.text === s.text && i.tail === s.tail);
    if (same) {
      same.room = Math.min(same.room, room);
      same.ids.push(p.id);
    } else out.push({ key: String(out.length + 1), text: s.text, tail: s.tail, room, ids: [p.id] });
  }
  return out;
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
const HANDLE_RE = /(?<![\p{L}\p{N}_.@])@[\p{L}\p{N}_](?:[\p{L}\p{N}_.]*[\p{L}\p{N}_])?/gu;
const NUM_RE = /\d+(?:[.,:]\d+)*/g;
/** Digits of any script as 0-9, so "౫" and "5" are the same number. */
const plainDigits = (s: string) =>
  s.replace(/\p{Nd}/gu, (ch) => {
    const c = ch.codePointAt(0)!;
    if (c < 128) return ch;
    // Every Unicode digit block starts at a multiple of 16 plus 0 or 6 and runs ten long.
    for (const z of [c & ~15, (c & ~15) + 6, (c & ~15) - 10]) if (c - z >= 0 && c - z < 10 && /\p{Nd}/u.test(String.fromCodePoint(z))) return String(c - z);
    return ch;
  });

/** What a rewrite may never lose: links, @handles and numbers (episode, part, price, date). */
export function keptFacts(text: string): { urls: string[]; handles: string[]; numbers: string[] } {
  const t = plainDigits(text ?? "");
  const urls = [...new Set(t.match(URL_RE) ?? [])].map((u) => u.replace(/[.,!?]+$/, ""));
  const rest = urls.reduce((s, u) => s.split(u).join(" "), t);
  const handles = [...new Set((rest.match(HANDLE_RE) ?? []).map((h) => h.toLowerCase()))];
  const noHandles = rest.replace(HANDLE_RE, " ").replace(/#[\p{L}\p{N}\p{M}_]+/gu, " ");
  const numbers = [...new Set((noHandles.match(NUM_RE) ?? []).map((n) => n.replace(/^0+(?=\d)/, "")))];
  return { urls, handles, numbers };
}

/** Why one rewritten caption can't be used, or null. `min`: a short caption may stay short. */
export function rewriteProblem(lang: string, before: string, after: string, room: number): Verdict {
  const t = (after ?? "").trim();
  const was = before.trim();
  if (!t) return "no caption";
  const chars = (s: string) => [...s].length;
  if (chars(t) < Math.min(12, Math.ceil(chars(was) * 0.4))) return "the caption lost most of its words";
  // versionProblem turns down anything under 20 characters; a five-word caption is still a caption here.
  const long = chars(t) >= 20 ? t : `${t} ${t} ${t} ${t}`.slice(0, 400);
  const bad = versionProblem(lang, chars(long) >= 20 ? long : long.padEnd(20, "."));
  // One or two words can't prove a language ("Super!"), so only the letters are asked for.
  if (bad && !(chars(t) < 20 && /reads as English/.test(bad))) return bad;
  const need = keptFacts(was);
  const have = keptFacts(t);
  const lost = need.urls.find((u) => !have.urls.some((x) => x.toLowerCase() === u.toLowerCase())) ?? need.handles.find((h) => !have.handles.includes(h));
  if (lost) return `the caption lost ${lost}`;
  const number = need.numbers.find((n) => !have.numbers.includes(n));
  if (number) return { why: `the caption lost the number ${number}`, soft: true };
  if (chars(t) > room + 20) return { why: `the caption is ${chars(t)} characters, room for ${room}`, soft: true };
  return null;
}

/** The language a caption is in now ("te-Latn" for Tenglish), or "" when it can't be told. */
export function captionLanguage(text: string): string {
  const s = splitTail(text).text;
  if (!s) return "";
  const d = detectLanguage([{ text: s, origin: "text" }]);
  if (!d.language || d.status === "no_speech") return "";
  return d.script === "latin" && nativeScript(d.language) !== "Latin" ? langKey(`${d.language}-Latn`) : langKey(d.language);
}

/** Already in that language, so a rewrite would only change words nobody asked to change. */
export const alreadyIn = (lang: string, text: string) => {
  const k = langKey(lang);
  return !!k && captionLanguage(text) === k && !versionProblem(k, splitTail(text).text.padEnd(20, " ."));
};

export const isIndicTarget = (lang: string) => isIndic(langKey(lang).split("-")[0] ?? "");

const inWords = (lang: string) => {
  const k = langKey(lang);
  if (k === TENGLISH) return "Tenglish: Telugu typed in English letters (no Telugu script, no accents)";
  if (isLatinKey(k)) return `${languageName(k)}: ${languageName(k.split("-")[0]!)} typed in English letters`;
  const s = nativeScript(k);
  return s && s !== "Latin" ? `${languageName(k)}, in ${s} script` : languageName(k);
};

const fence = (t: string) => t.replace(/"""/g, "'");

export function rewritePrompt(o: { lang: string; items: readonly RewriteItem[]; heard?: string | null; seen?: string | null; tags?: boolean; note?: string }): string {
  const many = o.items.length > 1;
  return [
    `Write ${many ? "each of these captions" : "this caption"} again in ${inWords(o.lang)}.${o.note ? `\n${o.note}` : ""}`,
    ...o.items.map((i) => `[${i.key}] (at most ${i.room} characters)\n"""\n${fence(i.text)}\n"""`),
    o.heard?.trim() ? `What is said in the video, only to understand the caption (do not add it):\n"""\n${fence(o.heard.trim()).slice(0, 2500)}\n"""` : "",
    o.seen?.trim() ? `What the video shows, only to understand the caption (do not add it): ${o.seen.trim().slice(0, 400)}` : "",
    `Answer in JSON only:\n{"captions": [{"id": string, "caption": string${o.tags ? ', "hashtags": string' : ""}}]}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function readRewrites(a: Record<string, unknown>, items: readonly RewriteItem[]): Map<string, { text: string; tags: string }> {
  const list = Array.isArray(a.captions) ? a.captions : Array.isArray(a.items) ? a.items : typeof a.caption === "string" ? [a] : [];
  const out = new Map<string, { text: string; tags: string }>();
  list.forEach((m, n) => {
    if (!m || typeof m !== "object") return;
    const o = m as Record<string, unknown>;
    const id = String(o.id ?? "").replace(/[[\]\s]/g, "");
    const item = items.find((i) => i.key === id) ?? (list.length === items.length ? items[n] : undefined);
    const raw = typeof o.caption === "string" ? o.caption : typeof o.text === "string" ? o.text : "";
    if (!item || out.has(item.key) || !raw.trim()) return;
    const cut = splitTail(raw.replace(/\s*[\u2014\u2013]\s*/g, ", ").replace(/[ \t]+\n/g, "\n"));
    const tags = Array.isArray(o.hashtags) ? o.hashtags.join(" ") : typeof o.hashtags === "string" ? o.hashtags : "";
    // Closing tags the writer added on its own belong in the tags field; tags the caption had come back with `tail`.
    out.set(item.key, { text: cut.text, tags: [tags.trim(), cut.tail.trim()].filter(Boolean).join(" ") });
  });
  return out;
}

/** The writer's answer onto the places. A place whose text was turned down is left out, never half written. */
export function placeRewrites(places: readonly RewritePlace[], items: readonly RewriteItem[], got: ReadonlyMap<string, { text: string; tags: string }>, tags: boolean): { id: string; text: string; hashtags?: string }[] {
  const out: { id: string; text: string; hashtags?: string }[] = [];
  for (const p of places) {
    const item = items.find((i) => i.ids.includes(p.id));
    const g = item ? got.get(item.key) : undefined;
    if (!item || !g) continue;
    const set = tags && p.platform ? fitTags(p.platform, cleanTags(g.tags)).join(" ") : "";
    out.push({ id: p.id, text: g.text + item.tail, ...(set ? { hashtags: set } : {}) });
  }
  return out;
}
