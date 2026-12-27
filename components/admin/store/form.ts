import { PREVIEW_PAGES_MAX, type Faq, type TocSection } from "@/lib/store/core";

/**
 * R1594 the editor's text forms of a product's structured fields, both ways. Pure, so tests read them directly.
 * Prices are typed in major units ("499" or "499.50") and turned into minor units without floating point.
 */
export function majorToMinor(s: string): number | null {
  const m = /^\s*(\d{1,7})(?:[.,](\d{1,2}))?\s*$/.exec(s.replace(/[₹$€£\s]/g, ""));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}
export const minorToMajor = (n: number | null | undefined) => (typeof n === "number" ? (n % 100 === 0 ? String(n / 100) : `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`) : "");

export const listToText = (l: string[]) => l.join("\n");
export const textToList = (t: string, max = 12) =>
  t
    .split(/\r?\n/)
    .map((x) => x.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, max);

/** "Section | 12" per line; lines starting with "-" are items under the section above. */
export function tocToText(toc: TocSection[]): string {
  return toc.map((s) => [`${s.title}${s.page ? ` | ${s.page}` : ""}`, ...s.items.map((i) => `- ${i}`)].join("\n")).join("\n");
}
export function textToToc(t: string): TocSection[] {
  const out: TocSection[] = [];
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[-*•]\s*/.test(line)) {
      const item = line.replace(/^[-*•]\s*/, "").trim();
      if (item && out.length) out[out.length - 1].items.push(item.slice(0, 200));
      continue;
    }
    const m = /^(.*?)\s*\|\s*(\d{1,5})\s*$/.exec(line);
    out.push({ title: (m ? m[1] : line).slice(0, 160), page: m ? Number(m[2]) || null : null, items: [] });
  }
  return out.slice(0, 40).map((s) => ({ ...s, items: s.items.slice(0, 20) }));
}

/** "1, 3-5" and back. At most PREVIEW_PAGES_MAX pages. */
export function textToPages(t: string): number[] {
  const set = new Set<number>();
  for (const part of t.split(/[,\s]+/)) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let n = Math.min(a, b); n <= Math.max(a, b) && set.size < PREVIEW_PAGES_MAX * 4; n++) if (n > 0) set.add(n);
  }
  return [...set].sort((x, y) => x - y).slice(0, PREVIEW_PAGES_MAX);
}
export function pagesToText(p: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < p.length; i++) {
    let j = i;
    while (j + 1 < p.length && p[j + 1] === p[j] + 1) j++;
    out.push(j > i ? `${p[i]}-${p[j]}` : String(p[i]));
    i = j;
  }
  return out.join(", ");
}

export const cleanFaqs = (f: Faq[]) => f.map((x) => ({ q: x.q.trim(), a: x.a.trim() })).filter((x) => x.q && x.a).slice(0, 15);
