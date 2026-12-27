import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { llmText } from "../ai/llm";
import { RISKY_CLAIM_RE, type Faq, type TocSection } from "./core";
import { firstPages } from "./pdf";
import { oneAtATime, versionBytes } from "./products";

/**
 * R1594 AI product page draft. Gemini reads the first pages of the uploaded PDF itself (inline PDF part) and drafts
 * the words for the sales page. Nothing is saved: the admin sees the draft in the editor, changes what they like and
 * saves it as their own. The model is told to use only what the PDF says, and every line that still reads like a
 * review, a guarantee, an income promise or a bonus is dropped (and listed, so the admin sees what went).
 */
export type ProductDraft = {
  titles: string[];
  headline: string;
  subtitle: string;
  summary: string;
  description: string;
  benefits: string[];
  outcomes: string[];
  audience: string[];
  problems: string[];
  toc: TocSection[];
  faqs: Faq[];
  seoTitle: string;
  seoDescription: string;
  dropped: string[];
  pagesRead: number;
  model: string;
};

const PAGES_READ = 40;

const SYSTEM = `You write the product page for a digital PDF sold on the Outlly Store (outlly.com/store).
Rules, all strict:
- Use ONLY what the attached PDF actually contains. If the PDF does not say it, do not write it.
- Never invent reviews, testimonials, ratings, sales numbers, student counts, awards or endorsements.
- Never promise results, income, earnings, followers, guarantees or refunds. No "get rich", "passive income", "guaranteed".
- Never mention bonuses, extras, templates, videos, community access or updates unless the PDF itself contains them.
- Plain, warm, specific English for Indian creators and small businesses. No hype words (ultimate, secret, revolutionary).
- The table of contents follows the PDF's own chapters and headings, with page numbers only when the PDF prints them.
Answer with one JSON object and nothing else:
{"titles": [3 title ideas, max 80 chars], "headline": "max 120 chars", "subtitle": "max 150 chars",
 "summary": "2 sentences, max 280 chars", "description": "2-4 short paragraphs separated by blank lines",
 "benefits": ["what the buyer gets: concrete contents of the PDF", ...max 8],
 "outcomes": ["what the reader will be able to do after reading", ...max 8],
 "audience": ["who it is for", ...max 6], "problems": ["problems the PDF helps with", ...max 6],
 "toc": [{"title": "chapter", "page": number|null, "items": ["sub-topic", ...]}],
 "faqs": [{"q": "question about the CONTENT", "a": "answer from the PDF"}, ...max 6],
 "seoTitle": "max 60 chars", "seoDescription": "max 155 chars"}`;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const para = (v: unknown, max: number) =>
  typeof v === "string"
    ? v
        .split(/\n\s*\n/)
        .map((x) => x.replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join("\n\n")
        .slice(0, max)
    : "";

/** Pure: turns the model's JSON into a safe draft, dropping risky claims. Exported for the tests. */
export function cleanDraft(raw: unknown, pagesRead: number, model: string): ProductDraft {
  const j = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const dropped: string[] = [];
  const ok = (s: string) => {
    if (!s) return false;
    if (RISKY_CLAIM_RE.test(s)) {
      dropped.push(s);
      return false;
    }
    return true;
  };
  const one = (v: unknown, max: number) => {
    const s = str(v, max);
    return ok(s) ? s : "";
  };
  const many = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(ok).slice(0, n) : []);
  const description = para(j.description, 6000)
    .split("\n\n")
    .filter(ok)
    .join("\n\n");
  const toc: TocSection[] = Array.isArray(j.toc)
    ? j.toc
        .map((t: any) => ({ title: str(t?.title, 160), page: Number.isInteger(t?.page) && t.page > 0 ? t.page : null, items: Array.isArray(t?.items) ? t.items.map((x: unknown) => str(x, 200)).filter(Boolean).slice(0, 20) : [] }))
        .filter((t) => t.title)
        .slice(0, 40)
    : [];
  const faqs: Faq[] = Array.isArray(j.faqs)
    ? j.faqs
        .map((f: any) => ({ q: str(f?.q, 200), a: str(f?.a, 1000) }))
        .filter((f) => f.q && f.a && ok(f.q) && ok(f.a))
        .slice(0, 6)
    : [];
  return {
    titles: many(j.titles, 3, 120),
    headline: one(j.headline, 140),
    subtitle: one(j.subtitle, 160),
    summary: one(j.summary, 300),
    description,
    benefits: many(j.benefits, 8, 240),
    outcomes: many(j.outcomes, 8, 240),
    audience: many(j.audience, 6, 240),
    problems: many(j.problems, 6, 240),
    toc,
    faqs,
    seoTitle: one(j.seoTitle, 70),
    seoDescription: one(j.seoDescription, 170),
    dropped,
    pagesRead,
    model,
  };
}

export function parseJsonLoose(text: string): unknown {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(text.slice(a, b + 1));
  } catch {
    return null;
  }
}

export async function draftFromPdf(productId: string): Promise<ProductDraft> {
  const p = await db.digitalProduct.findUnique({ where: { id: productId }, select: { currentVersionId: true, title: true } });
  if (!p) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  if (!p.currentVersionId) throw new HttpError(400, "Upload the PDF first; the draft is written from it.", "NO_FILE");
  const v = await db.digitalProductVersion.findUnique({ where: { id: p.currentVersionId }, select: { pageCount: true } });
  const paid = await versionBytes(p.currentVersionId);
  const part = await oneAtATime(() => firstPages(paid, PAGES_READ));
  if (part.length > 18 * 1024 * 1024) throw new HttpError(413, "The first pages of this PDF are too large for the AI reader (over 18 MB). Write the page by hand, or upload a lighter PDF.", "TOO_LARGE");
  const read = Math.min(PAGES_READ, v?.pageCount ?? PAGES_READ);
  const prompt = `The PDF is attached (${read === v?.pageCount ? "the whole file" : `its first ${read} of ${v?.pageCount} pages`}). Its working title is "${p.title.replace(/"/g, "'")}". Write the product page JSON.`;
  const r = await llmText(SYSTEM, prompt, {
    json: true,
    providers: ["gemini"],
    models: ["gemini-3.6-flash", "gemini-3.5-flash-lite"],
    images: [{ mime: "application/pdf", data: Buffer.from(part).toString("base64") }],
    timeoutMs: 90_000,
    temperature: 0.4,
    maxTokens: 4096,
    meter: { feature: "store" },
    check: (t) => (parseJsonLoose(t) ? null : "not JSON"),
  });
  if (!r) throw new HttpError(503, "The AI writer isn't available right now (it needs the Gemini key). Try again in a minute, or write the page by hand.", "AI_DOWN");
  const draft = cleanDraft(parseJsonLoose(r.text), read, r.model);
  if (!draft.summary && !draft.benefits.length && !draft.toc.length) throw new HttpError(502, "The AI couldn't read enough from this PDF. Try again, or write the page by hand.", "AI_EMPTY");
  return draft;
}
