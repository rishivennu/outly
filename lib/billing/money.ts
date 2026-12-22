/** Client-safe money helpers. Amounts are always integer minor units. */
import type { Perk } from "./plan-rules";

export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "CAD", "AUD", "SGD", "AED"] as const;
export type Currency = (typeof CURRENCIES)[number];

const LOCALE: Record<string, string> = { INR: "en-IN", USD: "en-US", EUR: "en-IE", GBP: "en-GB" }; // others use en-US, which prints CA$ / A$ / SGD / AED unambiguously;

export function formatMoney(minor: number, currency: string, opts: { compact?: boolean } = {}) {
  const v = minor / 100;
  try {
    return new Intl.NumberFormat(LOCALE[currency] ?? "en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: opts.compact || Number.isInteger(v) ? 0 : 2,
      notation: opts.compact && Math.abs(v) >= 100000 ? "compact" : "standard",
    }).format(v);
  } catch {
    return `${currency} ${v.toFixed(2)}`;
  }
}

export const intervalLabel = (i: string) => (i === "year" ? "/yr" : "/mo");

export interface PublicPlan {
  id: string;
  slug: string;
  name: string;
  priceMinor: number;
  currency: string;
  interval: string;
  note: string;
  features: string[];
  state: "available" | "soon" | "hidden";
  highlight: boolean;
  sortOrder: number;
  /** Admin-set prices in other currencies (minor units). Missing ones are converted. */
  prices: Partial<Record<Currency, number>>;
  /** Yearly price in `currency` for a monthly plan. 0 = monthly x (12 - free months). */
  yearlyMinor: number;
  /** Posts per calendar month; 0 = unlimited. */
  postLimit: number;
  aiCaptions: boolean;
  seats: number;
  /** Window postLimit counts over. */
  postPeriod: "week" | "month";
  /** Max upload per file in MB; 0 = server maximum. */
  maxUploadMb: number;
  /** Inbox replies per week; 0 = unlimited. */
  replyLimit: number;
  /** Videos per month with AI captions; 0 = unlimited. */
  captionVideos: number;
  burnCaptions: boolean;
  /** Connected accounts in total, several per platform allowed (1037). 0 = one per platform. */
  accountLimit: number;
  /** Total storage across all files in MB; 0 = no cap. */
  storageMb: number;
  /** 1096. Exact yearly prices in other currencies (minor units); missing ones scale from the monthly price. */
  yearlyPrices: Partial<Record<Currency, number>>;
  /** Different platforms connected at once; 0 = every platform. */
  platformLimit: number;
  /** Accounts (brands) per platform; 0 = the older rules (one per platform, or accountLimit). */
  brandLimit: number;
  /** Posts to X per month; 0 = no X cap, -1 = X is not on this plan (1112). */
  xPostLimit: number;
  /** Days of analytics history; 0 = the default 90. */
  analyticsDays: number;
  /** "Unlimited" posts past this many a period notify the admin; never blocks. 0 = off. */
  fairUsePosts: number;
  /** Extra features on the plan; null = every one. */
  perks: Perk[] | null;
  /** 1112. AI requests per calendar month; 0 = no monthly cap. */
  aiMonthly: number;
  /** 1112. AI requests per UTC day; 0 = the server default. */
  aiDaily: number;
  /** R1209. Upload allowance per cycle in MB; null = the server default, 0 = no monthly cap. */
  uploadMonthlyMb?: number | null;
  /** R1209. auto | monthly | storage | both (lib/storage/quota-core.ts). */
  quotaPolicy?: string;
  /** R1209. billing | signup | calendar: when the monthly allowance starts again. */
  cycleAnchor?: string;
  /** R1366. Minutes of source video the server Clipper renders a month; 0 = not in this plan. */
  clipMinutes: number;
  /** R1410. Outlly Agent workflows a month; 0 = the agent is not on this plan. Optional so older fixtures stay valid. */
  agentRuns?: number;
  /** R1410. Automatic (autopilot) agent replies a month; 0 = no automatic replies. */
  agentReplies?: number;
  /** R1562. The Editor's tallest export (short side, px); 0 = the plan's default (lib/editor/doc-core.ts). Optional so older fixtures stay valid. */
  editorExportP?: number;
  /** R1564. Editor export minutes a month; 0 = the plan's default (lib/editor/export-minutes.ts). */
  editorMinutes?: number;
  /**
   * R1455b. Keyword auto-replies on Instagram comments. Not a plan column: listPlans() sets it on every paid plan while
   * the admin switch (Admin > Social platforms > Instagram) is on, so a card never promises them while they are off.
   */
  keywordReplies?: boolean;
}

/** Lines a plan card shows before the rest fold under "+N more" (1038; R1440: 6, so the agent line fits; R1455b: 7, for the keyword auto-replies line). */
export const CARD_FEATURES = 7;

type CardPlan = Pick<PublicPlan, "features" | "accountLimit"> & Partial<Pick<PublicPlan, "agentRuns" | "agentReplies" | "perks" | "keywordReplies" | "replyLimit">>;

/** 0 means Outlly does not enforce a weekly cap; the provider’s own limits still apply. */
export const inboxReplyLimitLine = (n: number) => n > 0 ? `${n} inbox ${n === 1 ? "reply" : "replies"} a week` : "no weekly cap on inbox replies";

/** Flag reply limits that fall instead of rising in the public plan-card order. */
export function replyLimitDrops<T extends Pick<PublicPlan, "replyLimit" | "sortOrder" | "state">>(plans: readonly T[]) {
  const onSale = plans.filter((p) => p.state === "available").sort((a, b) => a.sortOrder - b.sortOrder);
  return onSale.flatMap((next, i) => {
    const previous = onSale[i - 1];
    // Zero is the uncapped sentinel. An uncapped plan can’t be a drop.
    return previous && next.replyLimit > 0 && (previous.replyLimit === 0 || previous.replyLimit > next.replyLimit)
      ? [{ previous, next }] : [];
  });
}

/** Qualify the old preset text without modifying saved plan rows or changing connection rights. */
function qualifyPlatformLine(line: string) {
  return line.replace(/^Any (\d+) platforms\b/i, "Up to $1 supported platforms")
    .replace(/^Every platform\b/i, "Every supported platform")
    .replace(/\bon every platform\b/i, "on each supported platform");
}

/** R1440: the agent's card line, from the plan's own allowances. null = the agent isn't on the plan. */
export function agentLine(p: Partial<Pick<PublicPlan, "agentRuns" | "agentReplies" | "perks">>): string | null {
  const runs = p.agentRuns ?? 0;
  if (runs <= 0 || (p.perks != null && !p.perks.includes("agent"))) return null;
  const replies = p.agentReplies ?? 0;
  return `Outlly Agent: ${runs} tasks${replies > 0 ? ` and ${replies} auto-replies` : ""} a month`;
}

/** R1455b: the keyword auto-replies card line (lib/auto-replies). Every paid plan, no monthly count, Instagram only. */
export const KEYWORD_LINE = "Keyword auto-replies and DMs on Instagram comments";
export const keywordLine = (p: Pick<CardPlan, "keywordReplies">): string | null => (p.keywordReplies ? KEYWORD_LINE : null);

/**
 * The feature list a card shows. A multi-account plan always states its account limit, even when the admin's
 * feature text doesn't mention it (or mentions an old number), so the card can never promise the wrong count.
 * R1440: the same for the Outlly Agent. Its line comes from Plan.agentRuns / agentReplies and takes the last slot
 * a card shows before "+N more"; an admin line that names the agent is dropped, so a card never promises it wrongly.
 * R1455b: keyword auto-replies the same way, right after the agent line, from the admin switch (keywordReplies).
 */
export function planFeatures(p: CardPlan): string[] {
  const extra = [agentLine(p), keywordLine(p)].filter((x): x is string => !!x);
  const features = p.features
    .filter((f) => !/\boutlly agent\b/i.test(f) && !/\bkeyword (auto-?)?repl/i.test(f))
    .map((f) => p.replyLimit !== undefined && /^(?:(?:up to )?\d+|unlimited) inbox repl(?:y|ies)(?: (?:a|per) week|\/week)?$/i.test(f.trim())
      ? (p.replyLimit === 0 ? "No weekly cap on inbox replies" : inboxReplyLimitLine(p.replyLimit)) : qualifyPlatformLine(f));
  const lines = withAccounts([...new Set(features)], p.accountLimit ?? 0);
  if (!extra.length) return lines;
  const at = Math.min(lines.length, CARD_FEATURES - extra.length);
  return [...lines.slice(0, at), ...extra, ...lines.slice(at)];
}

function withAccounts(features: string[], n: number): string[] {
  if (n <= 0) return features;
  const line = `Up to ${n} connected accounts`;
  // A line that leads with the account count ("10 accounts, 5 team seats") keeps only the rest, so the card
  // never says the number twice (1096).
  const rest = features
    .filter((f) => !/\bconnected accounts?\b/i.test(f))
    .map((f) => f.replace(/^\s*(up to\s+)?\d+\s+accounts?\s*(,|and|\+|·)\s*/i, ""))
    .map((f) => (f ? f[0].toUpperCase() + f.slice(1) : f))
    .filter((f) => f && !/^\s*(up to\s+)?\d+\s+accounts?\s*$/i.test(f));
  const at = rest.findIndex((f) => /^everything in\b/i.test(f));
  return at === 0 ? [rest[0], line, ...rest.slice(1)] : [line, ...rest];
}

export function priceLabel(p: Pick<PublicPlan, "priceMinor" | "currency" | "interval" | "state">) {
  if (p.state === "soon") return "Coming soon";
  if (p.priceMinor === 0) return "Free";
  return `${formatMoney(p.priceMinor, p.currency)}${intervalLabel(p.interval)}`;
}
