import type { MetadataRoute } from "next";

/** R1370: the search and AI crawlers the admin can see and switch. Pure, shared by robots.ts and the admin tab. */
export type CrawlerUse = "search" | "answers" | "training";
export type Crawler = { id: string; owner: string; use: CrawlerUse; what: string; locked?: true; docs?: string };

export const CRAWLER_USE_LABEL: Record<CrawlerUse, string> = { search: "Search index", answers: "AI answers with links", training: "AI training" };

export const CRAWLERS: readonly Crawler[] = [
  { id: "Googlebot", owner: "Google", use: "search", what: "Google Search, including AI Overviews.", locked: true, docs: "https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers" },
  { id: "Bingbot", owner: "Microsoft", use: "search", what: "Bing Search and the web results behind Copilot.", locked: true, docs: "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0" },
  { id: "Google-Extended", owner: "Google", use: "training", what: "Use of pages to train and ground Gemini. Does not change Google Search.", docs: "https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers" },
  { id: "GPTBot", owner: "OpenAI", use: "training", what: "Collects pages that may train OpenAI models.", docs: "https://platform.openai.com/docs/bots" },
  { id: "OAI-SearchBot", owner: "OpenAI", use: "answers", what: "ChatGPT search results, with links to the page.", docs: "https://platform.openai.com/docs/bots" },
  { id: "ChatGPT-User", owner: "OpenAI", use: "answers", what: "Fetches a page when a ChatGPT user asks about it.", docs: "https://platform.openai.com/docs/bots" },
  { id: "ClaudeBot", owner: "Anthropic", use: "training", what: "Collects pages that may train Claude models.", docs: "https://support.anthropic.com/en/articles/8896518" },
  { id: "Claude-SearchBot", owner: "Anthropic", use: "answers", what: "Claude search results, with links to the page.", docs: "https://support.anthropic.com/en/articles/8896518" },
  { id: "PerplexityBot", owner: "Perplexity", use: "answers", what: "Perplexity's search index, cited with links.", docs: "https://docs.perplexity.ai/guides/bots" },
  { id: "Perplexity-User", owner: "Perplexity", use: "answers", what: "Fetches a page when a Perplexity user asks about it.", docs: "https://docs.perplexity.ai/guides/bots" },
  { id: "Applebot-Extended", owner: "Apple", use: "training", what: "Use of pages Applebot crawled to train Apple models. Does not change Siri or Spotlight search.", docs: "https://support.apple.com/en-us/119829" },
  { id: "CCBot", owner: "Common Crawl", use: "training", what: "The open Common Crawl dataset many models train on.", docs: "https://commoncrawl.org/ccbot" },
  { id: "Bytespider", owner: "ByteDance", use: "training", what: "Collects pages that may train ByteDance models." },
  { id: "meta-externalagent", owner: "Meta", use: "training", what: "Collects pages that may train Meta AI models.", docs: "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers" },
  { id: "Amazonbot", owner: "Amazon", use: "answers", what: "Alexa answers and Amazon's AI services.", docs: "https://developer.amazon.com/amazonbot" },
  { id: "DuckAssistBot", owner: "DuckDuckGo", use: "answers", what: "DuckAssist answers in DuckDuckGo, with links.", docs: "https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot" },
];

/** Stored under the settings key "seo". A map, not a list: the settings merge replaces arrays but merges objects. */
export interface SeoConfig {
  blockedBots: Record<string, boolean>;
}
export const SEO_DEFAULT: SeoConfig = { blockedBots: {} };

const LOCKED = new Set(CRAWLERS.filter((c) => c.locked).map((c) => c.id));
const KNOWN = new Set(CRAWLERS.map((c) => c.id));

/** Bots the config blocks, known and switchable ones only, in the table's order. */
export const blockedBots = (cfg: Partial<SeoConfig> | null | undefined): string[] =>
  CRAWLERS.map((c) => c.id).filter((id) => KNOWN.has(id) && !LOCKED.has(id) && cfg?.blockedBots?.[id] === true);

export const canBlock = (id: string) => KNOWN.has(id) && !LOCKED.has(id);

/** The first rule is the site-wide one robots.txt has had since 1143; each blocked bot gets its own group after it. */
export function robotsRules(blocked: readonly string[]): MetadataRoute.Robots["rules"] {
  return [
    { userAgent: "*", allow: "/", disallow: ["/api/"] },
    ...blocked.filter(canBlock).map((id) => ({ userAgent: id, disallow: "/" })),
  ];
}
