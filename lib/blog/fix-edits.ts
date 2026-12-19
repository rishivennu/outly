/**
 * R1535 "Fix it for me" on the review desk: the AI proposes exact find/replace edits for the sentences a check
 * flagged, and code applies only the safe ones. Pure, so the rules are tested. Nothing here publishes: the admin
 * still reads the result and presses Approve & Publish.
 */

export type FixProblem = { label: string; note: string };

/** The ask. The model answers with passages copied from the article, so code can find them exactly. */
export function fixPrompt(a: { title: string; keyword: string; body: string; problems: FixProblem[] }): string {
  return `Article title: ${a.title}
Primary keyword: ${a.keyword || "none"}

An editor flagged these problems:
${a.problems.map((p) => `- ${p.label}${p.note ? `: ${p.note}` : ""}`).join("\n")}

Fix ONLY these problems, with the smallest edits that solve them. Leave everything else exactly as it is.
- An invented or unsourced number, study, quote or story: remove it, or rewrite the sentence as advice or a likely cause without the number.
- Filler: cut it.
- A missing primary keyword: work the exact phrase into one existing sentence where it reads naturally.
- A forced product mention: remove it.
Never add numbers, studies, sources or links. Keep every heading as it is. No emoji, no em dashes.

Each edit replaces one passage. "find" is copied character for character from the article (a sentence or a short paragraph that appears only once); "replace" is the new text, or "" to delete it.

Article (Markdown):
${a.body.slice(0, 14000)}

JSON: {"edits":[{"find":string,"replace":string}]}`;
}

const headings = (s: string): string => ((s.match(/^#{1,6}\s.*$/gm) ?? []) as string[]).join("\n");
const links = (s: string): string[] => [...s.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
const figures = (s: string): string[] => [...(s.match(/\d+(?:[.,]\d+)?\s?(?:%|x\b|×)/gi) ?? [])];

/**
 * Applies the edits in order. One is skipped when its passage is missing, short or not unique, when it would add,
 * drop or rename a heading, or when it brings in a link or a figure the passage did not have.
 */
export function applyEdits(body: string, edits: unknown, max = 20): { text: string; applied: number; skipped: number } {
  let text = body;
  let applied = 0;
  let skipped = 0;
  for (const e of Array.isArray(edits) ? edits.slice(0, max) : []) {
    const find = typeof e?.find === "string" ? e.find : "";
    const replace = typeof e?.replace === "string" ? e.replace.replace(/\u2014/g, ", ") : null;
    const at = find ? text.indexOf(find) : -1;
    const unique = at >= 0 && text.indexOf(find, at + 1) < 0;
    const safe =
      replace !== null &&
      find.trim().length >= 8 &&
      find !== replace &&
      unique &&
      headings(find) === headings(replace) &&
      links(replace).every((l) => links(find).includes(l)) &&
      figures(replace).every((f) => figures(find).includes(f));
    if (!safe) {
      skipped++;
      continue;
    }
    text = text.slice(0, at) + replace! + text.slice(at + find.length);
    applied++;
  }
  // A deleted passage can leave three or more line breaks behind; Markdown needs only two.
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), applied, skipped };
}
