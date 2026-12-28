import { LINKEDIN_PAGES_NOTE, PUBLISH_NAMES, TIKTOK_PENDING } from "../marketing/product";

/**
 * R1175 Content Studio: what the blog agent writes about, for whom, and when. Client-safe (no secrets):
 * imported by the settings form and by lib/settings.ts.
 */
export const BLOG_TONES = ["conversational", "friendly", "practical", "authoritative"] as const;
export type BlogTone = (typeof BLOG_TONES)[number];
export const BLOG_MODELS = ["kimi-k2.6"] as const;
export type BlogModel = (typeof BLOG_MODELS)[number];

export interface BlogFeatureRef {
  /** Short id used in prompts and tie-in records. */
  id: string;
  name: string;
  /** One line: the creator problem it solves. Used ONLY when a topic genuinely touches it. */
  helpsWith: string;
  href: string;
}

export interface BlogSchedule {
  enabled: boolean;
  /** HH:MM in `timezone`: when the daily run starts. */
  startTime: string;
  /** HH:MM in `timezone`: when the morning card promises the draft. Display only. */
  readyBy: string;
  perDay: number;
  /** Always false: Approve & Publish is a human step. Kept so the form can show it is locked. */
  autoPublish: false;
}

export interface BlogConfig {
  audience: string;
  tone: BlogTone;
  minWords: number;
  maxWords: number;
  timezone: string;
  categories: string[];
  restrictedTopics: string[];
  featureRefs: BlogFeatureRef[];
  /** Short brand facts the writer may rely on without a source. */
  brandLines: string[];
  author: string;
  schedule: BlogSchedule;
  /** Pause everything (manual and scheduled) without losing the schedule. */
  paused: boolean;
  model: BlogModel;
  /** Research: ask the model for cited web sources through OpenRouter's web plugin (costs a little per call). */
  webResearch: boolean;
  /** R1178: YYYY-MM-DD days (blog timezone) the daily run sits out. Pruned of old days on every save. */
  skipDates: string[];
}

export const BLOG_CATEGORIES_DEFAULT = ["Content Strategy", "Growth", "Scheduling & Workflow", "Captions & Copy", "Analytics", "Monetisation", "Creator Life"];

/**
 * R1367: each line says only what works today and links to the feature's own page. The lines before named seven
 * platforms and "every platform in one view"; publishing is supported to Instagram Reels, YouTube Shorts and X, and
 * analytics cover the Reels and Shorts published through Outlly.
 * R1374: publishing is supported to Instagram, YouTube, X, Threads, Facebook and LinkedIn; TikTok waits on TikTok's
 * approval, so it is still not named. Analytics read Instagram, YouTube, Facebook and Threads.
 * R1469: LinkedIn company Pages are named with LINKEDIN_PAGES_NOTE. R1599: Meta approved the Page permissions on 12-27
 * and the Threads app was published on 12-28, so Threads and Facebook are in PUBLISH_NAMES.
 */
export const BLOG_FEATURES_DEFAULT: BlogFeatureRef[] = [
  { id: "scheduler", name: "Scheduler", helpsWith: "posting the same video to each supported platform from one place, now or at a set time", href: "/features/social-media-scheduler" },
  { id: "captions", name: "AI captions", helpsWith: "turning a rough idea into a caption and hashtags sized for each platform", href: "/features/ai-caption-generator" },
  { id: "subtitles", name: "Caption Studio", helpsWith: "turning speech into accurate, styled subtitles for short videos", href: "/features/ai-content-creation" },
  { id: "clipper", name: "Clip cutter", helpsWith: "cutting a long recording into vertical clips", href: "/features/ai-shorts-clipper" },
  { id: "analytics", name: "Analytics", helpsWith: "seeing how each post published through Outlly performed on Instagram, YouTube, Facebook and Threads", href: "/features/social-media-analytics" },
  { id: "ideas", name: "Idea assistant", helpsWith: "getting out of a content rut with ideas based on what already worked", href: "/features/content-intelligence" },
];

/** The brand facts the writer may state without a source. The first is the product's one definition (lib/marketing/product.ts ENTITY_DEFINITION), word for word. */
export const BLOG_BRAND_LINES_DEFAULT = [
  "Outlly is an AI-powered content growth platform that helps creators, businesses and agencies create, adapt, publish, manage and understand social media content across supported platforms.",
  `Outlly publishes to ${PUBLISH_NAMES}. X is on paid plans, and the free plan connects any three platforms other than X at a time. ${LINKEDIN_PAGES_NOTE} ${TIKTOK_PENDING}`,
  "Outlly is made by a small team in India.",
];

/*
 * R1367: the lines this file shipped before, word for word. A saved blog setting stores the whole list, so changing
 * the defaults above would never reach a site that saved its settings once, and the writer would keep stating seven
 * platforms and "used by creators worldwide". upgradeBlogDefaults() runs when the setting is read (lib/settings.ts):
 * a line that is still exactly the old default becomes today's default; a line an admin wrote is left alone.
 * Nothing is written to the database.
 */
const RETIRED_FEATURES: BlogFeatureRef[] = [
  { id: "scheduler", name: "Cross-platform scheduler", helpsWith: "posting the same piece to Instagram, YouTube, X, TikTok, Facebook, Threads and LinkedIn from one place", href: "/#features" },
  { id: "captions", name: "AI captions", helpsWith: "turning a rough idea into platform-sized captions and hashtags", href: "/#features" },
  { id: "subtitles", name: "Caption Studio", helpsWith: "burning accurate, styled subtitles into short videos", href: "/#demo" },
  { id: "clipper", name: "Clip cutter", helpsWith: "cutting a long recording into vertical clips", href: "/#features" },
  { id: "analytics", name: "Unified analytics", helpsWith: "seeing what performed across every platform in one view", href: "/#features" },
  { id: "ideas", name: "Idea assistant", helpsWith: "getting out of a content rut with ideas based on what already worked", href: "/#features" },
];
const RETIRED_BRAND_LINES = [
  "Outlly is a creator tool for planning, captioning, scheduling and measuring posts across social platforms.",
  "Outlly is made by a small team in India and used by creators worldwide.",
];
/** R1374: the R1367 defaults that named only Instagram, YouTube and X. Untouched, they become today's lines. */
const RETIRED_FEATURES_1367: BlogFeatureRef[] = [
  { id: "scheduler", name: "Scheduler", helpsWith: "posting the same video to Instagram Reels, YouTube Shorts and X from one place, now or at a set time", href: "/features/social-media-scheduler" },
  { id: "analytics", name: "Analytics", helpsWith: "seeing how each Reel and Short published through Outlly performed", href: "/features/social-media-analytics" },
];
const RETIRED_PLATFORM_LINE_1367 = "Outlly publishes to Instagram Reels and YouTube Shorts on every plan, and to X on paid plans.";
/** R1469: the R1374 defaults that called all six platforms open. Untouched, they become today's lines. */
const RETIRED_FEATURES_1374: BlogFeatureRef[] = [
  { id: "scheduler", name: "Scheduler", helpsWith: "posting the same video to Instagram, YouTube, X, Threads, Facebook and LinkedIn from one place, now or at a set time", href: "/features/social-media-scheduler" },
];
const RETIRED_PLATFORM_LINE_1374 = "Outlly publishes to Instagram, YouTube, Threads, Facebook and LinkedIn on every plan (the free plan connects any three at a time), and to X on paid plans. TikTok is built and switches on once TikTok approves the Outlly app.";
/** R1599: the R1469 default that said Threads and Facebook access may be limited. Untouched, it becomes today's line. */
const RETIRED_PLATFORM_LINE_1469 = "Outlly publishes to Instagram, YouTube, X and LinkedIn. X is on paid plans, and the free plan connects any three platforms other than X at a time. Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app. Posting as a LinkedIn company Page needs LinkedIn's separate approval and is offered only where it is switched on. TikTok is built and switches on once TikTok approves the Outlly app.";
const RETIRED_PLATFORM_LINES = [RETIRED_PLATFORM_LINE_1367, RETIRED_PLATFORM_LINE_1374, RETIRED_PLATFORM_LINE_1469];

export function upgradeBlogDefaults<T extends { featureRefs?: BlogFeatureRef[]; brandLines?: string[] }>(c: T): T {
  const refs = Array.isArray(c.featureRefs) ? c.featureRefs : [];
  const lines = Array.isArray(c.brandLines) ? c.brandLines : [];
  const featureRefs = refs.map((f) => {
    const untouched = [...RETIRED_FEATURES, ...RETIRED_FEATURES_1367, ...RETIRED_FEATURES_1374].some((old) => old.id === f.id && old.name === f.name && old.helpsWith === f.helpsWith && old.href === f.href);
    return (untouched && BLOG_FEATURES_DEFAULT.find((d) => d.id === f.id)) || f;
  });
  const whole = lines.length === RETIRED_BRAND_LINES.length && lines.every((l, i) => l === RETIRED_BRAND_LINES[i]);
  const brandLines = whole ? [...BLOG_BRAND_LINES_DEFAULT] : lines.map((l) => (l === RETIRED_BRAND_LINES[0] ? BLOG_BRAND_LINES_DEFAULT[0] : l === RETIRED_BRAND_LINES[1] ? BLOG_BRAND_LINES_DEFAULT[2] : RETIRED_PLATFORM_LINES.includes(l) ? BLOG_BRAND_LINES_DEFAULT[1] : l));
  return { ...c, featureRefs, brandLines };
}

export const BLOG_DEFAULT: BlogConfig = {
  audience: "Independent creators and small teams who post on more than one social platform and run their own growth.",
  tone: "practical",
  minWords: 900,
  maxWords: 1500,
  timezone: "Asia/Kolkata",
  categories: BLOG_CATEGORIES_DEFAULT,
  restrictedTopics: ["politics", "religion", "medical or legal advice", "get-rich-quick schemes", "competitor bashing", "buying followers or engagement"],
  featureRefs: BLOG_FEATURES_DEFAULT,
  brandLines: BLOG_BRAND_LINES_DEFAULT,
  author: "Outlly Team",
  schedule: { enabled: true, startTime: "06:00", readyBy: "08:00", perDay: 1, autoPublish: false },
  paused: false,
  model: "kimi-k2.6",
  webResearch: true,
  skipDates: [],
};

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day as YYYY-MM-DD (2026-02-30 is not). */
export const isDay = (s: string) => {
  const t = DATE_RE.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN;
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};
/** Whole days from `a` to `b`, both YYYY-MM-DD. */
export const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** R1178: unique, sorted, and without days more than 30 days before `today`, so the list cannot grow forever. */
export function pruneSkipDates(dates: string[], today: string): string[] {
  return [...new Set(dates.filter((d) => typeof d === "string" && (!isDay(d) || dayDiff(d, today) <= 30)))].sort();
}

/** Admin form validation that lives next to the shape so the API and the UI agree. */
export function blogConfigIssues(c: BlogConfig): string[] {
  const out: string[] = [];
  if (!(c.minWords >= 300 && c.minWords <= 3000)) out.push("Minimum words must be between 300 and 3000.");
  if (!(c.maxWords >= c.minWords && c.maxWords <= 4000)) out.push("Maximum words must be at least the minimum and at most 4000.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.schedule.startTime)) out.push("Start time must be HH:MM.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.schedule.readyBy)) out.push("Ready-by time must be HH:MM.");
  if (!(c.schedule.perDay >= 1 && c.schedule.perDay <= 3)) out.push("Posts per day must be 1 to 3.");
  if (!c.categories.length) out.push("Keep at least one category.");
  if ((c.schedule as { autoPublish: boolean }).autoPublish) out.push("Auto-publish is not available: a person approves every article.");
  if (!c.author.trim()) out.push("Author cannot be empty.");
  const skip = c.skipDates ?? [];
  if (!Array.isArray(skip) || skip.some((d) => typeof d !== "string" || !isDay(d))) out.push("Skipped days must be dates as YYYY-MM-DD.");
  else if (skip.length > 120) out.push("At most 120 skipped days.");
  try {
    new Intl.DateTimeFormat("en", { timeZone: c.timezone });
  } catch {
    out.push("Timezone is not a valid IANA name (e.g. Asia/Kolkata).");
  }
  return out;
}
