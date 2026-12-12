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

/** A short title for a rule that has no name of its own. */
export function ruleTitle(r: Pick<RuleView, "name" | "keywords" | "postMode">): string {
  if (r.name.trim()) return r.name.trim();
  const words = r.keywords.length ? r.keywords.slice(0, 3).map((k) => `"${k}"`).join(", ") : "Any comment";
  return r.postMode === "any" ? `${words} on any post` : r.postMode === "next" ? `${words} on your next post` : words;
}
