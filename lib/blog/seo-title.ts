/**
 * R1357: page titles that fit a search result. The SEO stage asked the model for "under 60 characters" and then
 * cut whatever came back at 70, mid-word, and the page added " · Outlly" on top: all four live articles had a
 * 72 to 79 character title ending like "(And What to Do I · Outlly" (audit 12-03).
 *
 * TITLE_MAX matches the audit (outlly-seo skill): 65 characters, brand suffix included.
 */
export const TITLE_MAX = 65;
export const TITLE_SUFFIX = " \u00b7 Outlly";

/** Words a title must not end on after a cut. */
const DANGLING = /\s+(?:a|an|and|as|at|by|for|from|how|in|is|of|on|or|that|the|to|what|when|why|with|your)$/i;
/** Where a subtitle starts: " (", ": ", "? ", or a spaced dash or bar. The main clause before it stands alone. */
const SUBTITLE = [/\s+\(.*$/, /:\s.*$/, /(?<=\?)\s.*$/, /\s[-\u2013\u2014|]\s.*$/];
const MIN_HEAD = 20;

/** The title, whole when it fits; otherwise its main clause, otherwise cut at a word, never mid-word. */
export function fitTitle(raw: string, max = TITLE_MAX): string {
  const t = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  for (const re of SUBTITLE) {
    const head = t.replace(re, "").trim();
    if (head.length >= MIN_HEAD && head.length <= max) return head;
  }
  const window = t.slice(0, max + 1);
  const at = window.lastIndexOf(" ");
  let out = (at >= MIN_HEAD ? window.slice(0, at) : t.slice(0, max)).replace(/[\s,;:(\-\u2013\u2014|]+$/, "");
  while (DANGLING.test(out) && out.replace(DANGLING, "").length >= MIN_HEAD) out = out.replace(DANGLING, "").replace(/[\s,;:(\-\u2013\u2014|]+$/, "");
  return out;
}

/**
 * For Next's `metadata.title`: a plain string gets the root layout's " · Outlly" appended, so a title that would
 * pass TITLE_MAX with it goes out absolute, without the brand.
 */
export function pageTitle(raw: string): string | { absolute: string } {
  const t = fitTitle(raw);
  return t.length + TITLE_SUFFIX.length <= TITLE_MAX ? t : { absolute: t };
}
