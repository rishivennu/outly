import { z } from "zod";

/*
 * R1455: keyword auto-replies, the pure part (no database, no network), so the rules and limits are tested on their own.
 * A creator makes a rule: an Instagram account, which posts, the words that trigger it, then a public reply under the
 * comment and/or a private message (Instagram's "private reply", one message per comment) with an optional link button.
 * Paid plans, no monthly count: matching is plain text, so no AI is involved and a reply costs nothing but the API call.
 */

export const POST_MODES = ["specific", "any", "next"] as const;
export type PostMode = (typeof POST_MODES)[number];

export const LIMITS = {
  name: 60,
  keywords: 20,
  keywordChars: 40,
  replies: 3,
  replyChars: 140,
  dmChars: 1000,
  /** Instagram's button template takes 640 characters of text above the button. */
  dmCharsWithButton: 640,
  buttonChars: 20,
  urlChars: 500,
  rulesPerAccount: 50,
} as const;

/**
 * Meta allows 750 private replies an hour per account on posts and reels. Outlly stays well under it: the count is
 * read before each send, so sends running side by side can pass it by a few.
 */
export const DM_PER_HOUR = 500;
/** Public replies an hour per account. Past it the public part is left out (the message still goes). */
export const REPLIES_PER_HOUR = 200;
/** Instagram takes a private reply up to 7 days after the comment. */
export const PRIVATE_REPLY_MS = 7 * 24 * 3600_000;
/** The backup read of each rule's posts, for comments the webhook did not deliver. */
export const POLL_EVERY_MS = 15 * 60_000;
/** Minutes to wait before try 2, 3, 4, 5 (then it stops). */
export const BACKOFF_MIN = [1, 5, 15, 60] as const;
/** A send that has said "sending" for this long was cut off (restart, crash). */
export const STUCK_MS = 10 * 60_000;

/** Lower case, same-looking characters folded (NFKC), spaces collapsed. */
export function normalize(s: string): string {
  return s.normalize("NFKC").toLocaleLowerCase("en").replace(/\s+/g, " ").trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Letters, marks (Indian scripts), digits and underscore: a keyword never matches inside a longer word. */
const WORD = "[\\p{L}\\p{M}\\p{N}_]";
const cache = new Map<string, RegExp>();
function wordRegex(k: string): RegExp {
  let r = cache.get(k);
  if (!r) {
    r = new RegExp(`(?<!${WORD})${k.split(" ").map(escape).join("\\s+")}(?!${WORD})`, "u");
    if (cache.size > 2000) cache.clear();
    cache.set(k, r);
  }
  return r;
}

/**
 * The first keyword found in the comment as a whole word or phrase, or null. Not case sensitive: "Guide", "GUIDE"
 * and "send the guide pls" match "guide"; "guided" and "misguide" do not. "ai" matches "AI tools" but not "pain".
 */
export function keywordHit(text: string, keywords: readonly string[]): string | null {
  const t = normalize(text);
  if (!t) return null;
  for (const raw of keywords) {
    const k = normalize(raw);
    if (k && wordRegex(k).test(t)) return raw;
  }
  return null;
}

/** Cleaned keyword list: trimmed, no duplicates (ignoring case), empty ones dropped. */
export function cleanKeywords(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const k = raw.replace(/\s+/g, " ").trim();
    const n = normalize(k);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(k);
  }
  return out;
}

export interface RuleLike {
  id: string;
  postMode: string;
  mediaId: string | null;
  keywords: string[];
  createdAt: Date;
}

const MODE_RANK: Record<string, number> = { specific: 0, next: 1, any: 2 };

/** Does this rule cover comments on `mediaId`? A "next post" rule covers nothing until its post is known. */
export function coversMedia(r: Pick<RuleLike, "postMode" | "mediaId">, mediaId: string) {
  return r.postMode === "any" || (!!r.mediaId && r.mediaId === mediaId);
}

/**
 * Which rule answers a comment: only one ever does. A rule for this exact post beats a "next post" rule, which beats
 * an "any post" rule; within those, a keyword rule beats an "any comment" rule; then the oldest rule.
 */
export function pickRule<R extends RuleLike>(rules: readonly R[], mediaId: string, text: string): { rule: R; keyword: string | null } | null {
  const order = [...rules].filter((r) => coversMedia(r, mediaId)).sort((a, b) => {
    const m = (MODE_RANK[a.postMode] ?? 3) - (MODE_RANK[b.postMode] ?? 3);
    if (m) return m;
    const k = (a.keywords.length ? 0 : 1) - (b.keywords.length ? 0 : 1);
    if (k) return k;
    return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
  });
  for (const rule of order) {
    if (!rule.keywords.length) return { rule, keyword: null };
    const keyword = keywordHit(text, rule.keywords);
    if (keyword) return { rule, keyword };
  }
  return null;
}

/** One of the public replies, picked at random so the same words do not repeat under every comment. */
export function pickReply(replies: readonly string[], rand: () => number = Math.random): string | null {
  const list = replies.map((r) => r.trim()).filter(Boolean);
  if (!list.length) return null;
  return list[Math.min(list.length - 1, Math.floor(rand() * list.length))];
}

/** When try `attempt` (1-based, the one that just failed) may run again, or null when it should stop. */
export function nextTry(attempt: number, now: Date, commentAt: Date, waitMs = 0): Date | null {
  const step = BACKOFF_MIN[attempt - 1];
  if (step === undefined) return null;
  const at = new Date(now.getTime() + Math.max(step * 60_000, waitMs));
  return at.getTime() < commentAt.getTime() + PRIVATE_REPLY_MS ? at : null;
}

export const isHttpsUrl = (u: string) => {
  try {
    const x = new URL(u);
    return x.protocol === "https:" && !!x.hostname && x.hostname.includes(".") && !x.username && !x.password;
  } catch {
    return false;
  }
};

/** The fields a rule is made of. Checks that need more than one field are in ruleProblem. */
export const RuleFields = z.object({
  socialAccountId: z.string().trim().min(1).max(40),
  name: z.string().trim().max(LIMITS.name).default(""),
  postMode: z.enum(POST_MODES),
  mediaId: z.string().trim().regex(/^[\w-]{1,80}$/).nullable().default(null),
  mediaTitle: z.string().trim().max(200).nullable().default(null),
  mediaUrl: z.string().trim().max(500).nullable().default(null),
  keywords: z.array(z.string().max(LIMITS.keywordChars, `A keyword can have up to ${LIMITS.keywordChars} characters.`)).max(LIMITS.keywords, `Up to ${LIMITS.keywords} keywords.`).default([]),
  replies: z.array(z.string().max(LIMITS.replyChars, `A public reply can have up to ${LIMITS.replyChars} characters.`)).max(LIMITS.replies, `Up to ${LIMITS.replies} public replies.`).default([]),
  dmText: z.string().max(LIMITS.dmChars, `A message can have up to ${LIMITS.dmChars} characters.`).default(""),
  buttonLabel: z.string().trim().max(LIMITS.buttonChars, `A button label can have up to ${LIMITS.buttonChars} characters.`).default(""),
  buttonUrl: z.string().trim().max(LIMITS.urlChars).default(""),
  active: z.boolean().default(true),
});
export type RuleInput = z.output<typeof RuleFields>;

/** The whole rule, cleaned (keywords de-duplicated, empty replies dropped). */
export function cleanRule(r: RuleInput): RuleInput {
  return {
    ...r,
    name: r.name.trim(),
    // A "next post" rule learns its post by itself (lib/auto-replies/engine.ts), so what the client sent is ignored.
    mediaId: r.postMode === "specific" ? r.mediaId : null,
    mediaTitle: r.postMode === "specific" ? r.mediaTitle : null,
    mediaUrl: r.postMode === "specific" ? r.mediaUrl : null,
    keywords: cleanKeywords(r.keywords),
    replies: r.replies.map((x) => x.trim()).filter(Boolean),
    dmText: r.dmText.trim(),
  };
}

/** What is wrong with a whole rule, in the creator's words, or null. */
export function ruleProblem(r: RuleInput): string | null {
  if (r.postMode === "specific" && !r.mediaId) return "Pick the post this auto-reply is for.";
  if (!r.dmText && !r.replies.length) return "Add a message or at least one public reply, so the auto-reply has something to send.";
  const button = !!r.buttonLabel || !!r.buttonUrl;
  if (button && !(r.buttonLabel && r.buttonUrl)) return "A button needs both a label and a link.";
  if (button && !r.dmText) return "A button goes with the message. Write the message first.";
  if (r.buttonUrl && !isHttpsUrl(r.buttonUrl)) return "The button link must be a full https:// address.";
  if (button && r.dmText.length > LIMITS.dmCharsWithButton) return `With a button, the message can have up to ${LIMITS.dmCharsWithButton} characters.`;
  return null;
}

/** Instagram's message body: a button template when there is a button, plain text otherwise. */
export function dmMessage(text: string, button: { label: string; url: string } | null) {
  if (!button) return { text };
  return { attachment: { type: "template", payload: { template_type: "button", text, buttons: [{ type: "web_url", url: button.url, title: button.label }] } } };
}

/** The same message as plain text, for when Instagram refuses the button: the link goes under the words. */
export const dmFallbackText = (text: string, url: string) => `${text}\n\n${url}`.slice(0, LIMITS.dmChars);

export const HIT_STATUSES = ["pending", "sending", "sent", "failed", "expired", "skipped"] as const;
export type HitStatus = (typeof HIT_STATUSES)[number];

/** Plain words for a part that did not go, from the publisher error code. */
export function failureWords(code: string, part: "dm" | "reply"): string {
  if (code === "AUTH_EXPIRED") return "Instagram signed Outlly out. Reconnect Instagram in Accounts.";
  if (code === "FORBIDDEN")
    return part === "dm"
      ? "Instagram did not allow the message. Reconnect Instagram and allow messages, and check that Allow access to messages is on in Instagram (Settings, Messages and story replies, Message controls, Connected tools)."
      : "Instagram did not allow the public reply. Reconnect Instagram and allow comments.";
  if (code === "RATE_LIMITED") return "Instagram asked Outlly to slow down. It will try again.";
  if (code === "NETWORK" || code === "PLATFORM_DOWN") return "Instagram did not answer. It will try again.";
  if (code === "NOT_FOUND" || code === "MEDIA_REJECTED") return part === "dm" ? "Instagram refused the message. The comment may have been deleted, or it already got its one private reply." : "Instagram refused the public reply. The comment may have been deleted.";
  return part === "dm" ? "Instagram refused the message." : "Instagram refused the public reply.";
}

/** Bots and link previews are not people tapping the button. R1458 review: plus the card fetchers of Bluesky (Cardyb) and
 * Mastodon (http.rb), and plain HTTP libraries (undici, Node, Go, okhttp, axios, Java) and embed services. */
export const isBotAgent = (ua: string | null) =>
  !ua || /bot|crawl|spider|slurp|preview|facebookexternalhit|facebookcatalog|whatsapp|telegram|curl|wget|python|headless|cardyb|mastodon|http\.rb|undici|node-fetch|^node$|go-http-client|okhttp|axios|java\/|embedly|iframely/i.test(ua);

export const parseList = (raw: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** A rule as the studio sees it. */
export interface RuleView {
  id: string;
  socialAccountId: string;
  name: string;
  postMode: PostMode;
  mediaId: string | null;
  mediaTitle: string | null;
  mediaUrl: string | null;
  keywords: string[];
  replies: string[];
  dmText: string;
  buttonLabel: string;
  buttonUrl: string;
  active: boolean;
  createdAt: string;
  stats: { matched: number; sent: number; dms: number; replies: number; clicks: number; failed: number; lastAt: string | null };
}

export interface HitView {
  id: string;
  ruleId: string;
  fromName: string;
  status: HitStatus;
  dmStatus: string;
  replyStatus: string;
  error: string | null;
  clicks: number;
  at: string;
}

/* R1464: the Auto-replies dashboard. Totals over every rule (all time) and the same counts day by day, in the creator's
 * own time zone, so "today" ends at their midnight and not the server's. Pure, so it is unit tested. */

/** Days of history the dashboard reads: the longest range it shows (30) and the 30 before it, for the change. */
export const SUMMARY_DAYS = 60;
export const SUMMARY_RANGES = [7, 30] as const;
/** The most answers the dashboard reads (newest first). Past it, the oldest days are left incomplete and say so (`from`). */
export const SUMMARY_CAP = 20_000;
export type SummaryRange = (typeof SUMMARY_RANGES)[number];

export interface DayCount {
  /** The calendar day in the creator's zone, YYYY-MM-DD. */
  day: string;
  matched: number;
  dms: number;
  replies: number;
  clicks: number;
  /** Messages whose button was tapped at least once. */
  tapped: number;
  failed: number;
}

export interface AutoRepliesSummary {
  /** How many auto-replies there are, and how many are on. */
  rules: number;
  active: number;
  /** All time, every rule. */
  totals: { matched: number; dms: number; replies: number; clicks: number; failed: number };
  /** SUMMARY_DAYS days, oldest first, the last one is today. */
  days: DayCount[];
  tz: string;
  /** The first day counted in full when more than SUMMARY_CAP answers came in the window (the older days miss some); null when every day is whole. */
  from: string | null;
}

/** One answered comment, as the day counts read it. */
export interface HitDay {
  createdAt: Date;
  status: string;
  dmStatus: string;
  replyStatus: string;
  clicks: number;
}

/** A zone Intl accepts, or UTC. */
export function safeZone(tz: string | null | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

const DAY_FMT = new Map<string, Intl.DateTimeFormat>();

/** The calendar day of a moment in a zone, YYYY-MM-DD. One formatter per zone, since the day counts call this once per answer. */
export function dayKey(at: Date, tz: string): string {
  const zone = safeZone(tz);
  let fmt = DAY_FMT.get(zone);
  if (!fmt) DAY_FMT.set(zone, (fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })));
  const parts = fmt.formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The `n` calendar days ending on `now`'s day in `tz`, oldest first. Stepped on the date itself, so a clock change never skips or repeats one. */
export function lastDays(now: Date, tz: string, n: number): string[] {
  const [y, m, d] = dayKey(now, tz).split("-").map(Number) as [number, number, number];
  const end = Date.UTC(y, m - 1, d);
  return Array.from({ length: Math.max(0, n) }, (_, i) => new Date(end - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

/** Answered comments counted per day of the creator's zone; anything older than the window is left out. */
export function countDays(hits: HitDay[], now: Date, tz: string, n = SUMMARY_DAYS): DayCount[] {
  const days = lastDays(now, tz, n).map((day) => ({ day, matched: 0, dms: 0, replies: 0, clicks: 0, tapped: 0, failed: 0 }));
  const at = new Map(days.map((d, i) => [d.day, i]));
  for (const h of hits) {
    const i = at.get(dayKey(h.createdAt, tz));
    if (i === undefined) continue;
    const c = days[i]!;
    c.matched += 1;
    if (h.dmStatus === "sent") c.dms += 1;
    if (h.replyStatus === "sent") c.replies += 1;
    if (h.status === "failed") c.failed += 1;
    c.clicks += Math.max(0, h.clicks || 0);
    if (h.clicks > 0) c.tapped += 1;
  }
  return days;
}

/**
 * The dashboard's numbers: all-time totals from each rule's own counts, and the day counts. `capped` says the store hit
 * SUMMARY_CAP: the answers come newest first, so every day after the oldest one read is whole, and `from` names the first.
 */
export function summarize(rules: Pick<RuleView, "active" | "stats">[], hits: HitDay[], now: Date, tz: string, capped = false): AutoRepliesSummary {
  const totals = { matched: 0, dms: 0, replies: 0, clicks: 0, failed: 0 };
  for (const r of rules) {
    totals.matched += r.stats.matched;
    totals.dms += r.stats.dms;
    totals.replies += r.stats.replies;
    totals.clicks += r.stats.clicks;
    totals.failed += r.stats.failed;
  }
  const zone = safeZone(tz);
  let from: string | null = null;
  if (capped && hits.length) {
    const oldest = hits.reduce((a, h) => (h.createdAt < a ? h.createdAt : a), hits[0]!.createdAt);
    const [y, m, d] = dayKey(oldest, zone).split("-").map(Number) as [number, number, number];
    from = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  }
  return { rules: rules.length, active: rules.filter((r) => r.active).length, totals, days: countDays(hits, now, zone), tz: zone, from };
}

/**
 * One range of the dashboard: its day counts added up, and the same for the range just before it (null when the history
 * is too short, or when part of it is past `from`, the first whole day). `partial` says the range itself reaches past it.
 */
export function rangeTotals(days: DayCount[], range: number, from: string | null = null): { now: Omit<DayCount, "day">; before: Omit<DayCount, "day"> | null; partial: boolean } {
  const add = (list: DayCount[]) => list.reduce((s, d) => ({ matched: s.matched + d.matched, dms: s.dms + d.dms, replies: s.replies + d.replies, clicks: s.clicks + d.clicks, tapped: s.tapped + d.tapped, failed: s.failed + d.failed }), { matched: 0, dms: 0, replies: 0, clicks: 0, tapped: 0, failed: 0 });
  const n = Math.max(1, Math.min(range, days.length));
  const cur = days.slice(-n);
  const prev = days.length >= n * 2 ? days.slice(-n * 2, -n) : null;
  const whole = (list: DayCount[]) => !from || (list[0]?.day ?? "") >= from;
  return { now: add(cur), before: prev && whole(prev) ? add(prev) : null, partial: !whole(cur) };
}

/** A short title for a rule that has no name of its own. */
export function ruleTitle(r: Pick<RuleView, "name" | "keywords" | "postMode">): string {
  if (r.name.trim()) return r.name.trim();
  const words = r.keywords.length ? r.keywords.slice(0, 3).map((k) => `"${k}"`).join(", ") : "Any comment";
  return r.postMode === "any" ? `${words} on any post` : r.postMode === "next" ? `${words} on your next post` : words;
}
