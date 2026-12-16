/*
 * R1496: pure YouTube text rules (no network), shared by the publisher and the composer.
 * From https://developers.google.com/youtube/v3/docs/videos: snippet.title "has a maximum length of 100 characters and
 * can contain any valid UTF-8 characters except < and >"; snippet.description is 5,000 characters, same exception.
 * A single "<" or ">" anywhere, such as a quote mark pasted from Markdown ("> Disclaimer: ..."), makes YouTube refuse
 * the whole upload (400 invalidDescription / invalidTitle), so the publisher sends them as the lookalike angle quotes.
 */

export const YT_TITLE_MAX = 100;

/** True when the text has a character YouTube refuses in a title or description. */
export const hasAngleBrackets = (s: string | null | undefined) => /[<>]/.test(s ?? "");

/** "<" and ">" become "‹" and "›" (U+2039, U+203A): they look the same and YouTube takes them. */
export const youtubeSafe = (s: string) => s.replace(/</g, "\u2039").replace(/>/g, "\u203A");

/**
 * The title YouTube gets: safe characters, never blank (YouTube refuses an empty title), at most 100, and never cut
 * through the middle of an emoji (half of one is not valid UTF-8, which YouTube also refuses).
 */
export function youtubeTitle(raw: string | null | undefined): string {
  const t = youtubeSafe((raw ?? "").trim());
  if (!t) return "Untitled";
  if (t.length <= YT_TITLE_MAX) return t;
  const cut = t.slice(0, YT_TITLE_MAX);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trimEnd();
}

/** The description YouTube gets: the description, then the hashtags field, with the refused characters swapped. */
export function youtubeDescription(description: string | null | undefined, hashtags: string | null | undefined): string {
  return youtubeSafe([description, hashtags].filter(Boolean).join("\n\n"));
}
