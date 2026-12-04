/**
 * R1370: visits from AI assistants and search engines, from PostHog's $referring_domain. Only fixed domain lists reach
 * the HogQL, never request text. PostHog loads only after cookie consent, so these count consenting visitors only.
 */
export const AI_REFERRERS: readonly { label: string; domains: readonly string[] }[] = [
  { label: "ChatGPT", domains: ["chatgpt.com", "chat.openai.com"] },
  { label: "Perplexity", domains: ["perplexity.ai", "www.perplexity.ai"] },
  { label: "Gemini", domains: ["gemini.google.com"] },
  { label: "Copilot", domains: ["copilot.microsoft.com"] },
  { label: "Claude", domains: ["claude.ai"] },
  { label: "You.com", domains: ["you.com"] },
  { label: "Phind", domains: ["phind.com", "www.phind.com"] },
  // DuckDuckGo's AI answers and its normal results send the same referrer, so they cannot be told apart.
  { label: "DuckDuckGo, all", domains: ["duckduckgo.com"] },
];
export const SEARCH_REFERRERS: readonly { label: string; domains: readonly string[] }[] = [
  { label: "Google Search", domains: ["www.google.com", "google.com", "www.google.co.in", "google.co.in"] },
  { label: "Bing", domains: ["www.bing.com", "bing.com"] },
  { label: "Yahoo", domains: ["search.yahoo.com"] },
  { label: "Brave Search", domains: ["search.brave.com"] },
  { label: "Ecosia", domains: ["www.ecosia.org", "ecosia.org"] },
];

const ALL = [...AI_REFERRERS, ...SEARCH_REFERRERS].flatMap((g) => g.domains);
const SAFE = /^[a-z0-9.-]+$/;

export function referralQuery(days = 30): string {
  const d = Number.isInteger(days) && days > 0 && days <= 90 ? days : 30;
  const list = ALL.filter((x) => SAFE.test(x)).map((x) => `'${x}'`).join(", ");
  return `SELECT properties.$referring_domain AS domain, count() AS views, count(DISTINCT person_id) AS visitors FROM events WHERE event = '$pageview' AND timestamp >= now() - INTERVAL ${d} DAY AND properties.$referring_domain IN (${list}) GROUP BY domain ORDER BY visitors DESC`;
}

export type ReferralRow = { label: string; views: number; visitors: number };
const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);

/** Domains folded into their product. Visitors are summed per domain, so one person who came from two domains counts twice. */
export function parseReferrals(rows: unknown[][]): { ai: ReferralRow[]; search: ReferralRow[] } {
  const by = new Map(rows.map((r) => [String(r[0] ?? ""), { views: num(r[1]), visitors: num(r[2]) }]));
  const fold = (groups: typeof AI_REFERRERS) =>
    groups.map((g) => g.domains.reduce<ReferralRow>((a, d) => ({ label: g.label, views: a.views + (by.get(d)?.views ?? 0), visitors: a.visitors + (by.get(d)?.visitors ?? 0) }), { label: g.label, views: 0, visitors: 0 }));
  return { ai: fold(AI_REFERRERS), search: fold(SEARCH_REFERRERS) };
}
