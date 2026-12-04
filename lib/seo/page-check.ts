import { extractJsonLd, nodeTypes, schemaIssues } from "./schema-check";

/** R1370: what one public page says about itself, read from its HTML. Pure, so it is tested on fixture HTML. */
export type PageResult = {
  path: string;
  status: number;
  finalPath: string;
  title: string;
  description: string;
  canonical: string;
  robots: string;
  h1: number;
  ogImage: boolean;
  jsonLdTypes: string[];
  schemaErrors: string[];
  schemaIssues: string[];
  hasFaq: boolean;
  questionHeadings: number;
  words: number;
  linksOut: number;
  linksIn: number;
  links: string[];
  problems: string[];
  error?: string;
};

export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 160;
export const THIN_WORDS = 300;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

export function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? "");
  return out;
}

const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((m) => attrs(m[0]));
const strip = (s: string) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/** Path of an href on the same site, without query, hash or trailing slash; null for other sites, mailto and anchors. */
export function internalPath(href: string, base: string): string | null {
  const h = href.trim();
  if (!h || h.startsWith("#") || /^(mailto|tel|javascript|data):/i.test(h)) return null;
  try {
    const origin = new URL(base);
    const u = new URL(h, origin);
    const host = (x: string) => x.replace(/^www\./, "");
    if (!/^https?:$/.test(u.protocol) || host(u.host) !== host(origin.host)) return null;
    return normPath(u.pathname);
  } catch {
    return null;
  }
}
export const normPath = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p) || "/";

export function bodyText(html: string): string {
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? html;
  return strip(main.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " "));
}
export const wordCount = (text: string) => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

/**
 * Reads the page. `expectIndex` is false for a page the site means to keep out of search (then noindex is not a
 * problem). Duplicate titles and descriptions need the whole set: see addDuplicateProblems.
 */
export function checkPage(html: string, o: { path: string; status: number; finalUrl?: string; base: string; expectIndex?: boolean }): PageResult {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? html;
  const metas = tags(head, "meta");
  const meta = (k: string) => metas.find((m) => (m.name ?? m.property ?? "").toLowerCase() === k)?.content?.trim() ?? "";
  const title = strip(head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const canonical = tags(head, "link").find((l) => (l.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"))?.href?.trim() ?? "";
  const robots = meta("robots");
  const h1 = (html.match(/<h1\b/gi) ?? []).length;
  const headings = [...html.matchAll(/<h[2-4]\b[^>]*>([\s\S]*?)<\/h[2-4]>/gi)].map((m) => strip(m[1]));
  const questionHeadings = headings.filter((h) => h.endsWith("?")).length;
  const ld = extractJsonLd(html);
  const types = nodeTypes(ld.nodes);
  const links = new Set<string>();
  for (const a of tags(html, "a")) {
    const p = a.href ? internalPath(a.href, o.base) : null;
    if (p && p !== normPath(o.path)) links.add(p);
  }
  const words = wordCount(bodyText(html));
  const finalPath = o.finalUrl ? (internalPath(o.finalUrl, o.base) ?? o.finalUrl) : normPath(o.path);
  const r: PageResult = {
    path: o.path,
    status: o.status,
    finalPath,
    title,
    description: meta("description"),
    canonical,
    robots,
    h1,
    ogImage: !!meta("og:image"),
    jsonLdTypes: types,
    schemaErrors: ld.errors,
    schemaIssues: schemaIssues(ld.nodes),
    hasFaq: types.includes("FAQPage") || questionHeadings > 0,
    questionHeadings,
    words,
    linksOut: links.size,
    linksIn: 0,
    links: [...links].slice(0, 300),
    problems: [],
  };
  r.problems = pageProblems(r, o.base, o.expectIndex !== false);
  return r;
}

export function pageProblems(r: PageResult, base: string, expectIndex: boolean): string[] {
  const p: string[] = [];
  if (r.status !== 200) p.push(r.status ? `Answers ${r.status}` : "Did not answer");
  if (normPath(r.finalPath) !== normPath(r.path)) p.push(`Redirects to ${r.finalPath}`);
  if (r.status !== 200) return p;
  if (!r.title) p.push("No title");
  else if (r.title.length > TITLE_MAX) p.push(`Title is ${r.title.length} characters (over ${TITLE_MAX})`);
  if (!r.description) p.push("No meta description");
  else if (r.description.length > DESCRIPTION_MAX) p.push(`Description is ${r.description.length} characters (over ${DESCRIPTION_MAX})`);
  if (!r.canonical) p.push("No canonical");
  else {
    const c = internalPath(r.canonical, base);
    if (c === null) p.push(`Canonical points to another site (${r.canonical})`);
    else if (c !== normPath(r.path)) p.push(`Canonical points elsewhere (${c})`);
  }
  if (r.h1 === 0) p.push("No h1");
  else if (r.h1 > 1) p.push(`${r.h1} h1 headings`);
  if (!r.ogImage) p.push("No og:image");
  if (r.words < THIN_WORDS) p.push(`Thin page (${r.words} words)`);
  if (expectIndex && /noindex/i.test(r.robots)) p.push("noindex on a page that should be indexed");
  if (r.schemaErrors.length) p.push(`${r.schemaErrors.length} JSON-LD block(s) do not parse`);
  return p;
}

/** Second pass over the whole run: duplicate titles and descriptions, and links in from the other checked pages. */
export function finishRun(results: PageResult[]): PageResult[] {
  const ok = results.filter((r) => r.status === 200);
  const count = (k: "title" | "description") => {
    const m = new Map<string, number>();
    for (const r of ok) if (r[k]) m.set(r[k], (m.get(r[k]) ?? 0) + 1);
    return m;
  };
  const titles = count("title");
  const descs = count("description");
  const inbound = new Map<string, number>();
  for (const r of ok) for (const l of r.links) inbound.set(l, (inbound.get(l) ?? 0) + 1);
  return results.map((r) => {
    const extra: string[] = [];
    if (r.status === 200 && r.title && (titles.get(r.title) ?? 0) > 1) extra.push("Duplicate title");
    if (r.status === 200 && r.description && (descs.get(r.description) ?? 0) > 1) extra.push("Duplicate description");
    return { ...r, linksIn: inbound.get(normPath(r.path)) ?? 0, problems: [...r.problems, ...extra] };
  });
}
