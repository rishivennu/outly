import type { PublicPageEntry } from "./page-registry";

/* R1367: the words on a page's share picture (app/og/[name]/route.tsx). Pure, so the tests can check the fit. */

/** The headline shrinks as it gets longer, so a long guide title still fits in three lines. */
export const cardFontSize = (title: string) => (title.length <= 26 ? 92 : title.length <= 44 ? 76 : title.length <= 64 ? 62 : 52);

/** The line under the headline: the page's one-line note, cut at a word so it never ends mid-word. */
export function cardNote(note: string, max = 118) {
  const t = note.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[\s,;:.]+$/, "")}...`;
}

export const cardTitle = (p: PublicPageEntry) => p.card ?? p.label;
