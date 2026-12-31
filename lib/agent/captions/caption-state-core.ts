import type { CaptionContext, CaptionInfo, CaptionInput, CaptionState, Platform } from "../contract";
import { seriesPointer, type CaptionLanguage } from "./caption-language-core";

/**
 * R1595: one answer to "does this destination have a real caption?", shared by retrieval, bulk writing and the Calendar.
 * Pure: no database, safe on client and server.
 *
 * The field is the one the publisher sends (checked against lib/social/*, 12-27):
 *   youtube.ts       snippet.description = youtubeDescription(content.description, hashtags); the title is never the caption
 *   instagram.ts, threads.ts, tiktok.ts, x.ts   content.caption only
 *   facebook.ts, linkedin.ts, bluesky-text.ts, telegram-text.ts   content.caption, else content.description
 * So YouTube reads `description`, every other platform `caption` (four of them fall back to description).
 */

const READS: Record<Platform, readonly ("caption" | "description")[]> = {
  youtube: ["description"],
  instagram: ["caption"],
  threads: ["caption"],
  tiktok: ["caption"],
  x: ["caption"],
  facebook: ["caption", "description"],
  linkedin: ["caption", "description"],
  bluesky: ["caption", "description"],
  telegram: ["caption", "description"],
};

export const captionField = (platform: Platform): "caption" | "description" => READS[platform]?.[0] ?? "caption";

/** "Part 1 of 10" exactly as the clipper writes it (lib/clipper/modes-core.ts seriesTag), on its own line. */
const SERIES_LINE = /^\s*part\s+\d{1,4}\s+of\s+\d{1,4}\s*$/i;
const MEDIA_EXT = /\.(?:mp4|mov|m4v|webm|mkv|avi|wmv|3gp|jpe?g|png|heic|heif|gif|webp|tiff?|bmp|mp3|wav|m4a)$/i;
const CAMERA = /^(?:(?:img|vid|dsc|dscn|dscf|pxl|mvi|gopr|untitled|screen ?shot|screen ?recording|screenrecording|rpreplay)(?:[\s_\-.]*\d[\w\-.:]*(?: (?:at )?[\d\-.:]+)*)?|(?:mov|gp|video|image|photo|clip|trim|whatsapp ?(?:image|video)|snapchat|signal)[\s_\-.]*\d[\w\-.:]*(?: (?:at )?[\d\-.:]+)*)$/i;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** 20241227_101530, 2024-12-27 10.15.30, 1703671234567 and the like: a time stamp, not words. */
const STAMP = /^(?:\d[\d\s_\-.:tT]{7,}\d|\d{10,13})$/;

const norm = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const stemOf = (name: string | null | undefined) => norm((name ?? "").replace(/^.*[\\/]/, "").replace(MEDIA_EXT, "")).replace(/[_\-.+]+/g, " ").trim();

/** The series tag inside a caption ("Part 3 of 10"), or null. */
export function seriesTagOf(text: string | null | undefined): string | null {
  for (const line of (text ?? "").split(/\r?\n/)) if (SERIES_LINE.test(line)) return line.trim().replace(/\s+/g, " ");
  return null;
}

/** The caption without its series line, so "Part 1 of 10\n\nReal words" is judged by "Real words". */
export const withoutSeries = (text: string) =>
  text
    .split(/\r?\n/)
    .filter((l) => !SERIES_LINE.test(l))
    .join("\n")
    .trim();

/** True for text that is a file's name: "IMG_2041.mp4", "VID-20241227-WA0003", a uuid, a time stamp, or the upload's own stem. */
export function looksLikeFilename(text: string, filename?: string | null): boolean {
  const t = text.trim();
  if (!t || /\n/.test(t)) return false;
  if (MEDIA_EXT.test(t) && t.split(" ").length <= 6) return true;
  const bare = t.replace(MEDIA_EXT, "");
  if (UUID.test(bare) || STAMP.test(bare) || CAMERA.test(bare)) return true;
  const stem = stemOf(filename);
  return !!stem && (stemOf(t) === stem || norm(t) === norm(filename));
}

const SEGMENTER = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const graphemes = (s: string) => (SEGMENTER ? [...SEGMENTER.segment(s)].length : [...s].length);
/** One ideograph or syllable block is a word ("好", "안"). */
const WORD_CHAR = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * A cut-off or a stub, not a caption: no letters at all ("...", "-") or one lone letter ("a"). Counted in graphemes
 * with combining marks kept, so Telugu "హాయ్", "GM", "Yes!" and CJK "你好" are real short captions (REVIEW2 S6).
 * Emoji-only captions count as words.
 */
const isStub = (text: string) => {
  if (/\p{Extended_Pictographic}/u.test(text)) return false;
  const letters = text.replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  return graphemes(letters) < 2 && !WORD_CHAR.test(letters);
};

function stateOf(raw: string | null, t: CaptionInput, ctx: CaptionContext, other: string | null): CaptionState {
  if (raw === null) return other?.trim() ? "destination_missing" : "missing_null";
  if (raw === "") return other?.trim() ? "destination_missing" : "empty";
  if (!raw.trim()) return "whitespace";
  if (!ctx.userEdited && ctx.genStatus && ctx.genStatus !== "done") return "generation_incomplete";
  const text = withoutSeries(raw);
  // A hand edit never turns a bare series tag or a file name into a caption (REVIEW2 S5).
  if (!text) return "placeholder_series";
  if (looksLikeFilename(text, ctx.filename)) return "placeholder_filename";
  if (ctx.userEdited) return "ok";
  const k = norm(text);
  if ([t.title, ctx.postTitle, ctx.hook].some((x) => !!norm(x) && norm(x) === k)) return "placeholder_title";
  if (isStub(text)) return "truncated";
  return "ok";
}

/**
 * The state of one destination's caption. A caption the creator edited (ctx.userEdited, per destination: see
 * editedHere) is "ok" unless it is empty, a bare series tag or a file name, so a short "Yes" they wrote is never replaced.
 */
export function captionState(t: CaptionInput, ctx: CaptionContext = {}): CaptionInfo {
  const reads = READS[t.platform] ?? ["caption"];
  const field = reads[0];
  const own = t[field];
  // Facebook and the others publish the description when the caption is empty: that text is what goes out.
  const fallback = reads.length > 1 && !own?.trim() ? t[reads[1]] : null;
  const raw = fallback?.trim() ? fallback : own;
  const other = field === "caption" ? t.description : t.caption;
  const state = stateOf(raw, t, ctx, fallback?.trim() ? null : other);
  return { state, field, length: (raw ?? "").trim().length, seriesTag: seriesTagOf(raw) };
}

export const captionOk = (t: CaptionInput, ctx: CaptionContext = {}): boolean => captionState(t, ctx).state === "ok";

/** Hand-edited words per post (CaptionSignal.finalText, lib/ai/signals.ts), already passed through editedKey. */
export type EditedTexts = ReadonlyMap<string, readonly string[]>;
/** signals.ts clips finalText at 2000 characters. */
const SIGNAL_MAX = 2000;
export const editedKey = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** True when THIS destination still holds words the creator edited by hand; another destination's edit doesn't count. */
export function editedHere(texts: readonly string[] | undefined, t: Pick<CaptionInput, "caption" | "description">): boolean {
  if (!texts?.length) return false;
  return [t.caption, t.description].some((v) => {
    const k = editedKey(v);
    return !!k && texts.some((x) => x === k || (x.length >= SIGNAL_MAX - 50 && k.startsWith(x)));
  });
}

/**
 * DECISIONS 4: a written caption keeps the series tag, on its own line, never twice. On top, where the clipper puts it
 * (lib/clipper/modes-core.ts withSeriesTag), so a later clipper pass sees it as already tagged (REVIEW2 N3).
 */
export function keepSeriesTag(written: string, tag: string | null): string {
  const body = withoutSeries(written);
  return tag ? (body ? `${tag}\n\n${body}` : tag) : body;
}

/**
 * R1598: the series tag of a post that has none in its words, from its title ("Part 02") and its batch's size
 * ("Series · clip.mp4 · 10 parts"). Null when either is missing.
 */
export function seriesTagFrom(title: string | null | undefined, batchName: string | null | undefined): string | null {
  const n = /\bpart\s*0*(\d{1,4})\b/i.exec(title ?? "");
  const m = /\b(\d{1,4})\s+parts\b/i.exec(batchName ?? "") ?? /\bpart\s*\d{1,4}\s+of\s+(\d{1,4})\b/i.exec(title ?? "");
  if (!n || !m) return null;
  const i = Number(n[1]);
  const of = Number(m[1]);
  return i > 0 && of >= i ? `Part ${i} of ${of}` : null;
}

/** R1598: a series caption keeps "Part N of M" first and points to the next part (the last part points back to the first). */
export function seriesCaption(written: string, tag: string | null, language: CaptionLanguage | null = null): string {
  const out = keepSeriesTag(written, tag);
  const m = tag ? /part\s+(\d{1,4})\s+of\s+(\d{1,4})/i.exec(tag) : null;
  if (!m) return out;
  const i = Number(m[1]);
  const of = Number(m[2]);
  if (of < 2) return out;
  const next = i < of ? i + 1 : 1;
  // The writer already pointed there: never said twice.
  if (new RegExp(`\\bpart\\s*0*${next}\\b`, "i").test(withoutSeries(written))) return out;
  const say = seriesPointer(language);
  return `${out}\n\n${i < of ? say.next(next) : say.last}`;
}
