import "server-only";
import { gemini, type GeminiOpts } from "./creative";
import { guardVerdict } from "./caption-guard-core";
import { CLICHE_RULE } from "./cliche-core";
import { NATURAL_VOICE } from "./natural-voice";

/**
 * 1133: the assistant looks at the photos of a photo post or carousel (and reads any words in them: signs,
 * menus, slides, labels, screenshots) and writes the Instagram caption, hashtags and one description per photo.
 * Instagram gives a carousel one caption, so each photo gets its own description (alt text) instead.
 * R1408: the post can also go to Threads, Facebook, LinkedIn and X, so the composer sends the tightest caption
 * limit of the places it goes (X 280, hashtags included) and the caption is written to fit it.
 */
export type PhotoCopy = { caption: string; hashtags: string; alts: string[] };

const asText = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const SYSTEM = `You write social media captions for a creator, from their photos. Look closely at every photo and read any text in it (signs, menus, posters, slides, product labels, screenshots, price tags) and use those facts. Be specific to what is really there. Never invent names, places, prices, dates or claims you can't see. Sound like a friendly person, not a brand: short lines, plain words, at most one emoji per line, no hashtags inside the caption.
Write the caption in the language and script the creator uses: their own captions below when there are any, else the words written in the photos. Hindi and English mixed in Latin letters stays that way. Never translate it to English unless asked.
${NATURAL_VOICE}
${CLICHE_RULE}`;

/** Hashtags as "#a #b", at most `max`, each one word. */
export function tidyTags(raw: string, max = 10) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of raw.split(/[\s,]+/)) {
    const t = w.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(`#${t}`);
    if (out.length >= max) break;
  }
  return out.join(" ");
}

/** Room for the caption once the hashtags are added (they share the limit on X); at most 900 as before. */
export const captionRoom = (maxChars = 2200) => Math.min(900, maxChars < 1000 ? maxChars - 60 : maxChars);

/** A caption cut to fit: whole lines from the top, else whole words of the first line. */
export function fitCaption(text: string, room: number) {
  if (text.length <= room) return text;
  const lines = text.split("\n");
  let out = "";
  for (const l of lines) {
    const next = out ? `${out}\n${l}` : l;
    if (next.trimEnd().length > room) break;
    out = next;
  }
  if (out.trim()) return out.trim();
  const cut = text.slice(0, room);
  return (cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut).trim();
}

export function photoPrompt(count: number, format: "photo" | "carousel", maxChars = 2200) {
  const what = format === "carousel" ? `a carousel of ${count} photos, in swipe order (photo 1 is the cover)` : "one photo post";
  const short = maxChars < 1000;
  const room = captionRoom(maxChars);
  return `This is ${what}.
Answer in JSON only:
{"caption": string, "hashtags": string, "alts": [string, ...]}
- caption: the first line is a hook under 120 characters that makes people stop; then 1 to 4 short lines about what the photos show${format === "carousel" ? " (it can nudge people to swipe)" : ""}; under ${room} characters in all; no hashtags.
- hashtags: ${short ? "2 or 3" : "5 to 10"} relevant hashtags separated by spaces${short ? `, all of them under 55 characters together` : ""}.
- alts: exactly ${count} item${count === 1 ? "" : "s"}, one per photo in order: one plain sentence under 180 characters saying what is in that photo for someone who can't see it, including any important words written in it.`;
}

/** Null when no model could look at the photos in time. */
export async function generatePhotoCopy(images: { mime: string; data: string }[], format: "photo" | "carousel", opts: GeminiOpts & { voice?: string; maxChars?: number } = {}): Promise<PhotoCopy | null> {
  const { voice, maxChars, ...rest } = opts;
  const g = await gemini<{ caption?: unknown; hashtags?: unknown; alts?: unknown }>(SYSTEM + (voice ?? ""), photoPrompt(images.length, format, maxChars), {
    temperature: 0.8,
    timeoutMs: 30_000,
    ...rest,
    // R1540: an answer without a caption is turned down inside the race, so the next model looks at the photos.
    // R1541: and one without generic AI copy (the photos can't be read here, so only cliches are checked, never facts).
    valid: (a) => {
      const c = asText(a.caption).replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "").trim();
      // The alts are the model's own words, so they can't excuse a cliche in its caption.
      return c ? guardVerdict([c], { voice, ground: false }) : "no caption";
    },
    images,
  });
  const caption = fitCaption(asText(g?.caption).replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "").trim().slice(0, 1800), maxChars ? captionRoom(maxChars) : 1800);
  if (!g || !caption) return null;
  const alts = Array.isArray(g.alts) ? g.alts.map((a) => asText(a).slice(0, 1000)) : [];
  let hashtags = tidyTags(asText(g.hashtags), (maxChars ?? 2200) < 1000 ? 3 : 10);
  // Caption, a blank line and the hashtags share one limit on X: drop tags from the end until they fit.
  while (maxChars && hashtags && caption.length + 2 + hashtags.length > maxChars) hashtags = hashtags.split(" ").slice(0, -1).join(" ");
  return { caption, hashtags, alts: images.map((_, i) => alts[i] ?? "") };
}
