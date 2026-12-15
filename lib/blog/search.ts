import "server-only";
import { env } from "../env";
import type { WebCitation } from "./llm";

/**
 * R1490: live web search for the blog's research stage, through Tavily (free plan: 1,000 credits a month, no card).
 * Each query is one "basic" search (1 credit) and the research stage sends three, so a daily run uses ~90 a month.
 * Every result is a page the search really returned, which is what lets the research stage mark a source verified.
 * Empty TAVILY_API_KEY = no search; research then writes without the web, exactly as before.
 */
export interface SearchQuery {
  query: string;
  /** Only these sites (the platforms' own help pages). */
  includeDomains?: string[];
  /** Never these sites (social feeds: a reel or a post is not a source). */
  excludeDomains?: string[];
  maxResults?: number;
}

export class SearchError extends Error {}

export const searchReady = () => !!env.TAVILY_API_KEY;

/** The writer reads at most this many pages; more only makes the research prompt slower. */
export const MAX_RESULTS = 12;

/**
 * Runs the queries in parallel and merges their results, one from each query in turn, without repeating a page.
 * A query that fails is skipped; throws only when every query failed.
 */
export async function webSearch(queries: SearchQuery[], timeoutMs = 12_000): Promise<WebCitation[]> {
  const settled = await Promise.allSettled(queries.map((q) => one(q, timeoutMs)));
  const lists = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  if (!lists.length) {
    const first = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
    throw new SearchError(`Web search failed: ${first ? (first.reason instanceof Error ? first.reason.message : String(first.reason)) : "no queries"}`);
  }
  const seen = new Set<string>();
  const out: WebCitation[] = [];
  for (let i = 0; out.length < MAX_RESULTS && lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const c = l[i];
      if (!c || out.length >= MAX_RESULTS) continue;
      const k = pageKey(c.url);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(c);
    }
  }
  return out;
}

async function one(q: SearchQuery, timeoutMs: number): Promise<WebCitation[]> {
  const body = {
    query: q.query.trim().slice(0, 380),
    search_depth: "basic",
    max_results: q.maxResults ?? 5,
    chunks_per_source: 2,
    include_answer: false,
    include_raw_content: false,
    include_images: false,
    ...(q.includeDomains?.length ? { include_domains: q.includeDomains } : {}),
    ...(q.excludeDomains?.length ? { exclude_domains: q.excludeDomains } : {}),
  };
  let r: Response;
  try {
    r = await fetch("https://api.tavily.com/search", { method: "POST", headers: { authorization: `Bearer ${env.TAVILY_API_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e: any) {
    throw new SearchError(e?.name === "TimeoutError" || e?.name === "AbortError" ? "the search did not answer in time" : `the search failed: ${e?.message ?? e}`);
  }
  if (!r.ok) {
    const why = r.status === 432 ? " (this month's search credits are used up)" : r.status === 401 ? " (the search key was refused)" : "";
    throw new SearchError(`HTTP ${r.status}${why}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
  }
  const d: any = await r.json().catch(() => null);
  return (Array.isArray(d?.results) ? d.results : [])
    .filter((x: any) => typeof x?.url === "string" && /^https?:\/\//i.test(x.url))
    .map((x: any) => ({
      url: String(x.url),
      // R1491: one line, like the content, so a page title cannot add lines (or a fake [n] entry) to the results block.
      title: String(x.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
      content: String(x.content ?? "").replace(/\s+/g, " ").trim().slice(0, 700),
      ...(x.published_date ? { published: String(x.published_date).slice(0, 40) } : {}),
    }));
}

/** A language-region first folder (/en-gb/, /pt_BR/). Only real language codes, so /to-do/ or /ux-ui/ stay a path. */
const LOCALE_DIR = /^\/(?:ar|cs|da|de|el|en|es|fi|fr|he|hi|hu|id|it|ja|ko|ms|nb|nl|pl|pt|ro|ru|sv|th|tr|uk|vi|zh)[-_][a-z]{2}(?=\/|$)/i;

/**
 * One page, whatever language or tracking tag it was linked with: help pages come back once per ?hl=, and some
 * sites once per locale folder (/en-gb/news/x and /news/x).
 */
export function pageKey(u: string): string {
  try {
    const x = new URL(u);
    for (const k of [...x.searchParams.keys()]) if (/^(hl|utm_.+|ref|si|igsh|fbclid|gclid)$/i.test(k)) x.searchParams.delete(k);
    const path = x.pathname.replace(LOCALE_DIR, "").replace(/\/+$/, "");
    return `${x.hostname.replace(/^www\./, "")}${path}${x.search}`.toLowerCase();
  } catch {
    return "";
  }
}
