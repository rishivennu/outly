/** R1370: JSON-LD on a page against the fields Google documents for the types Outlly uses. Pure. */
export type LdNode = Record<string, unknown>;

export function extractJsonLd(html: string): { nodes: LdNode[]; errors: string[] } {
  const nodes: LdNode[] = [];
  const errors: string[] = [];
  const blocks = [...html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)];
  blocks.forEach((m, i) => {
    try {
      collect(JSON.parse(m[1].trim()), nodes);
    } catch (e) {
      errors.push(`Block ${i + 1}: ${e instanceof Error ? e.message.slice(0, 120) : "not JSON"}`);
    }
  });
  return { nodes, errors };
}

/** Top-level nodes: an array, a @graph or a single object. Nested nodes are checked through their parent. */
function collect(v: unknown, out: LdNode[]) {
  if (Array.isArray(v)) for (const x of v) collect(x, out);
  else if (v && typeof v === "object") {
    const o = v as LdNode;
    if (Array.isArray(o["@graph"])) collect(o["@graph"], out);
    else out.push(o);
  }
}

export const typesOf = (n: unknown): string[] => {
  if (!n || typeof n !== "object") return [];
  const t = (n as LdNode)["@type"];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === "string");
};

/** Every @type on the page, nested ones included, once each. */
export function nodeTypes(nodes: LdNode[]): string[] {
  const seen = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    for (const t of typesOf(v)) seen.add(t);
    for (const x of Object.values(v as LdNode)) if (x && typeof x === "object") walk(x);
  };
  nodes.forEach(walk);
  return [...seen];
}

const present = (v: unknown): boolean => {
  if (v == null) return false;
  if (typeof v === "string") return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0 && v.some(present);
  return true;
};
const text = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" ? text((v as LdNode).text ?? (v as LdNode).name) : "");

export const REQUIRED: Record<string, string[]> = {
  Organization: ["name", "url", "logo"],
  WebSite: ["name", "url"],
  SoftwareApplication: ["name", "applicationCategory", "operatingSystem", "offers"],
  Article: ["headline", "datePublished", "author", "image"],
  BlogPosting: ["headline", "datePublished", "author", "image"],
  BreadcrumbList: ["itemListElement"],
  FAQPage: ["mainEntity"],
  HowTo: ["name", "step"],
};

/** Missing required fields, FAQ entries without question or answer text, and any rating or review (we publish none). */
export function schemaIssues(nodes: LdNode[]): string[] {
  const out: string[] = [];
  const walk = (v: unknown, top: boolean) => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, top));
    if (!v || typeof v !== "object") return;
    const n = v as LdNode;
    for (const k of ["aggregateRating", "review"]) if (k in n) out.push(`${typesOf(n)[0] ?? "Node"}: has ${k} (Outlly publishes no ratings or reviews)`);
    for (const t of typesOf(n)) {
      if (t === "AggregateRating" || t === "Review") out.push(`${t} node found (Outlly publishes no ratings or reviews)`);
      // Required fields apply to the page's own nodes; a nested one (an article's publisher, a Blog's list of
      // posts) is a reference, not the thing the page is about.
      if (!top) continue;
      for (const f of REQUIRED[t] ?? []) if (!present(n[f])) out.push(`${t}: missing ${f}`);
      if (t === "FAQPage") {
        const qs = (Array.isArray(n.mainEntity) ? n.mainEntity : [n.mainEntity]).filter(Boolean);
        qs.forEach((q, i) => {
          const qn = q as LdNode;
          if (!text(qn.name).trim()) out.push(`FAQPage: question ${i + 1} has no question text`);
          if (!text(qn.acceptedAnswer).trim()) out.push(`FAQPage: question ${i + 1} has no answer text`);
        });
      }
    }
    for (const [k, x] of Object.entries(n)) if (k !== "@context" && x && typeof x === "object") walk(x, false);
  };
  nodes.forEach((n) => walk(n, true));
  return [...new Set(out)];
}

/** Expected types the page does not carry. */
export const missingTypes = (expected: readonly string[], found: readonly string[]) => expected.filter((t) => !found.includes(t) && !(t === "Article" && found.includes("BlogPosting")));
