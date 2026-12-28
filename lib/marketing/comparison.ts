/**
 * Competitor comparison data.
 *
 * Rules this file follows, so the table on the landing page stays defensible:
 *  - Every cell is drawn from the competitor's OWN public pricing or feature page
 *    (listed in `COMPETITORS[].sources`) on the `lastVerified` date below.
 *  - "unknown" means we could not confirm it on their public pages. It does NOT
 *    mean "no". Nothing is marked exclusive to Outlly on the strength of a gap we
 *    did not verify.
 *  - Outlly's own column describes what the product does today, including "no".
 *  - Competitors ship constantly. Re-verify before quoting this anywhere.
 *
 * R1358 (2026-12-03): every competitor cell was re-read against the pages in `sources` before the /compare pages
 * went up. Six cells moved (Buffer's history is 2 years on paid, not unlimited; Buffer's free AI replies are 5 a
 * week; Metricool now lists a media library and an approval system; Hootsuite lists per-network customising and an
 * asset library) and notes that quoted wording no longer on a page were reworded to what the page says today.
 *
 * R1358b (2026-12-03): Outlly's own column was read against the live plans (lib/billing/pricing-preset.ts and
 * the pricing section of the home page). X is on paid plans, with a monthly limit on X posts, so "Publishes to X"
 * and "Reels, Shorts and X in one plan" (called "All three in one plan" until R1374) are Partly, not Yes: a feature kept to a higher tier is Partly for a competitor
 * (docs/COMPETITORS.md), so it is Partly for Outlly. AI drafting is Partly for the same reason Later's is: every
 * plan meters it with a monthly allowance. The free plan covers Reels and Shorts (R1374: any three platforms except X); team seats exist on the higher
 * plans. Plans are edited in the admin: when they change, re-read these five notes (tests/round-1358 fails if the
 * plan preset and these cells disagree).
 *
 * R1369 (2026-12-04): Publer joins ROWS and OpusClip gets its own clipping rows (CLIP_ROWS). Both have a /compare
 * page but no column in the landing table (PAGE_ONLY_COMPETITORS), so the table and its admin switches are unchanged.
 * Hootsuite's inbox moved to Partly: its plans page lists the inbox from the Standard plan up, not on every plan.
 *
 * R1374 (2026-12-04): Outlly publishes to Threads, Facebook Pages and LinkedIn as well as Instagram, YouTube and X, so
 * "Publishes to Threads, Facebook and LinkedIn" joins the Publishing rows (and the clipping rows), and the old "Networks
 * beyond Reels, Shorts and X" row became "TikTok, Pinterest and more": TikTok is built in Outlly and waits on TikTok's
 * approval of the Outlly app, so it is No until that lands. Competitor notes for both rows are the network lists the
 * old row quoted, split in two. The free plan connects any three platforms except X.
 * R1469 (2026-12-12): Meta's reviews of the Outlly app are still open, so Outlly's cell on that row is Partly: LinkedIn
 * is open to every account, Threads and Facebook publish but access may be limited.
 * R1599 (2026-12-28): Meta approved the Page permissions and the Threads app is published, so the Meta clause is gone;
 * the cell stays Partly because LinkedIn company Pages need LinkedIn's separate approval.
 *
 * Research notes and quotes: docs/COMPETITORS.md
 */

import { CANDIDATES_MAX, MAX_SOURCE_BYTES, MAX_SOURCE_SEC, MIN_SOURCE_SEC } from "../clipper/settings-core";

export type Cell = "yes" | "no" | "partial" | "unknown";

export interface Competitor {
  id: string;
  name: string;
  /** How they describe who they are for, in our words. */
  positioning: string;
  lastVerified: string;
  sources: { label: string; url: string }[];
  /** A clipping tool is compared on CLIP_ROWS; everyone else on ROWS. */
  rows?: "clipping";
}

export const COMPETITORS: Competitor[] = [
  {
    id: "buffer",
    name: "Buffer",
    positioning: "Per-channel publishing, engagement and analytics for creators, teams and agencies.",
    lastVerified: "2026-12-03",
    sources: [
      { label: "Buffer pricing", url: "https://buffer.com/pricing" },
      { label: "Buffer publishing", url: "https://buffer.com/publish" },
      { label: "Buffer AI", url: "https://buffer.com/ai-assistant" },
    ],
  },
  {
    id: "metricool",
    name: "Metricool",
    positioning: "Multi-brand planner, analytics and reporting with an ads dashboard.",
    lastVerified: "2026-12-03",
    sources: [
      { label: "Metricool pricing", url: "https://metricool.com/pricing/" },
      { label: "Metricool YouTube", url: "https://metricool.com/analyze-youtube-with-metricool/" },
      { label: "Metricool planner", url: "https://metricool.com/social-media-planner/" },
    ],
  },
  {
    id: "later",
    name: "Later",
    positioning: "Visual planning and a media library, strongest around Instagram and link-in-bio.",
    lastVerified: "2026-12-03",
    sources: [{ label: "Later pricing", url: "https://later.com/pricing/" }],
  },
  {
    id: "hootsuite",
    name: "Hootsuite",
    positioning: "Per-seat social suite for organisations: inbox, listening, approvals, governance.",
    lastVerified: "2026-12-03",
    sources: [
      { label: "Hootsuite plans", url: "https://www.hootsuite.com/plans" },
      { label: "Hootsuite integrations", url: "https://www.hootsuite.com/platform/integrations" },
      { label: "Hootsuite publishing", url: "https://www.hootsuite.com/platform/publish" },
      { label: "Hootsuite help: publish to YouTube", url: "https://help.hootsuite.com/articles/en_US/Knowledge/publish-yt" },
    ],
  },
];

/** Tools with a /compare page and no column in the landing table. */
export const PAGE_ONLY_COMPETITORS: Competitor[] = [
  {
    id: "publer",
    name: "Publer",
    positioning: "Per-account scheduler for many networks, with bulk and CSV scheduling, recycling and AI Assist.",
    lastVerified: "2026-12-04",
    sources: [
      { label: "Publer pricing", url: "https://publer.com/pricing" },
      { label: "Publer AI Assist", url: "https://publer.com/features/ai-assist" },
      { label: "Publer analytics", url: "https://publer.com/features/analytics" },
      { label: "Publer calendar view", url: "https://publer.com/features/calendar-view" },
    ],
  },
  {
    id: "opusclip",
    name: "OpusClip",
    positioning: "AI clipping that turns long videos into short clips, with captions, reframing, an editor and a scheduler.",
    lastVerified: "2026-12-04",
    rows: "clipping",
    sources: [
      { label: "OpusClip pricing", url: "https://www.opus.pro/pricing" },
      { label: "OpusClip help centre", url: "https://help.opus.pro" },
    ],
  },
];

export interface Row {
  /** Short label for the table. */
  feature: string;
  /** One line of context shown under the label. */
  detail?: string;
  outly: { value: Cell; note?: string };
  cells: Record<string, { value: Cell; note?: string }>;
}

export const ROWS: Row[] = [
  {
    feature: "Publishes Instagram Reels",
    detail: "Scheduled video straight to a professional Instagram account.",
    outly: { value: "yes", note: "Business or Creator accounts only, as Meta's publishing API requires." },
    cells: {
      buffer: { value: "yes", note: "Automatic publishing listed for Instagram business and creator accounts." },
      metricool: { value: "yes", note: "Reels listed among the short-form formats the planner publishes." },
      later: { value: "yes", note: "Instagram Reels listed in the scheduling row; auto-publish for business/creator accounts." },
      hootsuite: { value: "yes", note: "Composer schedules Instagram feed posts, carousels and Reels." },
      publer: { value: "yes", note: "Pricing page: \"all post types including YT Shorts, IG Reels\"." },
    },
  },
  {
    feature: "Publishes YouTube Shorts",
    outly: { value: "yes", note: "Title and description are drafted separately from the social caption." },
    cells: {
      buffer: { value: "yes", note: "YouTube Shorts is among the channels Buffer publishes to." },
      metricool: { value: "yes", note: "\"Schedule Shorts and videos\" on their YouTube page." },
      later: { value: "yes", note: "YouTube Shorts listed in the scheduling row." },
      hootsuite: { value: "yes", note: "Help centre: videos, shorts and posts can be published or scheduled to a YouTube channel." },
      publer: { value: "yes", note: "YouTube Shorts named among the post types on the pricing page." },
    },
  },
  {
    feature: "Publishes to X",
    outly: { value: "partial", note: "On paid plans, with a monthly limit on X posts. What X allows also depends on the X API tier behind the connection." },
    cells: {
      buffer: { value: "yes", note: "X (Twitter) is a supported channel, threads included." },
      metricool: { value: "partial", note: "X is a paid add-on; the free plan covers social networks \"except LinkedIn and Twitter\"." },
      later: { value: "no", note: "Their pricing page lists Instagram, Facebook, TikTok, Threads, YouTube, Pinterest, LinkedIn and Snapchat. X is not among them." },
      hootsuite: { value: "yes", note: "X is listed among supported networks for posting and scheduling." },
      publer: { value: "partial", note: "Paid plans only: \"we can only support Twitter / X accounts on a paid subscription\". The free plan connects 3 accounts, except X." },
    },
  },
  {
    feature: "Reels, Shorts and X in one plan",
    detail: "All three reachable without an add-on or a tier jump.",
    outly: { value: "partial", note: "Reels and Shorts are on every plan. X is on paid plans, with a monthly limit on X posts." },
    cells: {
      buffer: { value: "yes", note: "All three are supported channels; you pay per channel." },
      metricool: { value: "partial", note: "Reels and Shorts yes; X needs the add-on." },
      later: { value: "no", note: "X is not a supported platform." },
      hootsuite: { value: "yes", note: "All three supported; priced per user seat." },
      publer: { value: "partial", note: "Reels and Shorts on every plan; X needs a paid plan." },
    },
  },
  {
    feature: "Publishes to Threads, Facebook and LinkedIn",
    detail: "The same upload, posted to each of the three.",
    outly: { value: "partial", note: "LinkedIn posts from your personal profile on every account; company Pages need LinkedIn's separate approval. Threads posts and Reels on a Facebook Page publish too." },
    cells: {
      buffer: { value: "yes", note: "Facebook, LinkedIn and Threads are among Buffer's channels." },
      metricool: { value: "yes", note: "LinkedIn, Facebook and Threads are among the networks it lists; LinkedIn is not on the free plan." },
      later: { value: "yes", note: "Facebook, Threads and LinkedIn are in the pricing page's list of platforms." },
      hootsuite: { value: "yes", note: "Facebook, LinkedIn and Threads are listed among supported networks." },
      publer: { value: "yes", note: "Facebook, LinkedIn and Threads are among the networks it lists." },
    },
  },
  {
    feature: "AI caption and copy drafting",
    outly: { value: "partial", note: "Captions, hooks, hashtags and titles per destination, within a monthly AI allowance on every plan." },
    cells: {
      buffer: { value: "yes", note: "AI Assistant on every plan, described as unlimited credits." },
      metricool: { value: "yes", note: "AI social media assistant listed from the free plan up." },
      later: { value: "partial", note: "Caption Writer and Ideas are credit-metered: 5 credits/month on Starter, 50 on Growth, 100 on Scale." },
      hootsuite: { value: "yes", note: "Plans page: \"Generate posts and images with AI\" on every plan." },
      publer: { value: "yes", note: "AI Assist drafts text and images, with Brand Voice and platform-specific edits; unlimited prompts on Business." },
    },
  },
  {
    feature: "Per-platform variants of one post",
    detail: "Different caption, hook or title per destination from a single upload.",
    outly: { value: "yes" },
    cells: {
      buffer: { value: "yes", note: "AI Assistant page: one post turned into formats \"tailored to each social media platform\"." },
      metricool: { value: "yes", note: "Planner step 3: \"publish the same video optimized for Shorts, Reels and TikTok in one click\"." },
      later: { value: "unknown", note: "Pricing page documents one post to multiple profiles and saved captions, but not per-profile text variants." },
      hootsuite: { value: "yes", note: "Plans page: \"customize your post for each network\"." },
      publer: { value: "yes", note: "Pricing page: \"Customize your post based on where you're posting to\"." },
    },
  },
  {
    feature: "Visual content calendar",
    outly: { value: "yes" },
    cells: {
      buffer: { value: "yes", note: "Visual content calendar on all plans." },
      metricool: { value: "yes", note: "Drag-and-drop planner and calendar." },
      later: { value: "yes", note: "Drag-and-drop calendar across all platforms." },
      hootsuite: { value: "yes", note: "Planner calendar view." },
      publer: { value: "yes", note: "Calendar view with drag and drop to reschedule." },
    },
  },
  {
    feature: "Reusable media library",
    detail: "Source files stored in the tool and linked to the posts made from them.",
    outly: { value: "yes" },
    cells: {
      buffer: { value: "partial", note: "Imports from Drive, Dropbox, OneDrive, Canva and Unsplash plus an Ideas store; no dedicated media library on the pricing page." },
      metricool: { value: "yes", note: "The planner lists a post library and an image and video bank." },
      later: { value: "yes", note: "Unlimited Media Library, 20 MB per photo and 512 MB per video." },
      hootsuite: { value: "yes", note: "Asset and content library for approved post templates and images." },
      publer: { value: "partial", note: "Media library and unlimited media storage are listed among the paid features." },
    },
  },
  {
    feature: "Per-destination status and single-destination retry",
    detail: "Each platform reports its own progress, and only the failed one is retried.",
    outly: { value: "yes", note: "Each destination is a separate job carrying the platform's own error." },
    cells: {
      buffer: { value: "unknown", note: "Not documented on their public pricing or feature pages." },
      metricool: { value: "unknown", note: "Not documented on their public pricing or feature pages." },
      later: { value: "unknown", note: "Not documented on their public pricing or feature pages." },
      hootsuite: { value: "unknown", note: "Not documented on their public pricing or feature pages." },
      publer: { value: "unknown", note: "Not documented on their public pricing or feature pages." },
    },
  },
  {
    feature: "Analytics included",
    outly: { value: "partial", note: "Per-post views and engagement wherever the platform's API exposes them; gaps are labelled, not zero-filled." },
    cells: {
      buffer: { value: "yes", note: "Insights on all plans; 30-day history on Free, 2-year history on paid." },
      metricool: { value: "yes", note: "Analytics and automated reports are the core of the product, including on the free plan." },
      later: { value: "partial", note: "Per-platform insights on all plans, but cross-profile Custom Analytics and shareable reports are Scale-only." },
      hootsuite: { value: "yes", note: "Report templates and post performance reports on every plan; customisable reports from Professional up." },
      publer: { value: "partial", note: "Analytics insights and reports, best times and competitor analysis are Business-plan items; Free and Professional get post history." },
    },
  },
  {
    feature: "Free plan",
    outly: { value: "yes", note: "The free plan connects any three platforms except X, with limits on posts, storage and AI captions. X and higher limits are on paid plans." },
    cells: {
      buffer: { value: "yes", note: "Free forever: up to 3 channels, 10 scheduled posts per channel." },
      metricool: { value: "yes", note: "Free plan: one brand, all networks except LinkedIn and X, limited scheduled posts." },
      later: { value: "no", note: "Pricing page lists paid Starter, Growth and Scale plans only." },
      hootsuite: { value: "no", note: "Free 14-day trial on every plan; no free tier on the plans page." },
      publer: { value: "yes", note: "Free forever: 1 user, 3 social accounts (except X), 10 scheduled posts per account." },
    },
  },
  {
    feature: "Unified inbox and comment replies",
    outly: { value: "partial", note: "One inbox for comments on your Instagram, YouTube, X and Threads posts, with inline replies and AI-suggested replies. Direct messages for Instagram only; X comments need a paid X API tier. Facebook and LinkedIn comments stay in their own apps." },
    cells: {
      buffer: { value: "yes", note: "Community inbox on every plan; AI replies are capped at 5 suggestions a week on Free." },
      metricool: { value: "yes", note: "Inbox is listed as a product on the pricing page." },
      later: { value: "partial", note: "Instagram, Facebook and TikTok conversations on Growth and Scale." },
      hootsuite: { value: "partial", note: "\"Respond to messages from one inbox\" is listed from the Standard plan up (plans page, read 4 December 2026)." },
      publer: { value: "unknown", note: "No inbox is listed on their pricing page or feature menu; the pricing page says AI Assist helps you respond to comments." },
    },
  },
  {
    feature: "Team approval workflows",
    outly: { value: "partial", note: "Share a review link; the reviewer approves or asks for changes, and posts can require approval before they publish. Team seats, with editor and manager roles, are on the higher plans." },
    cells: {
      buffer: { value: "partial", note: "Approval workflows on the Team plan only." },
      metricool: { value: "partial", note: "Post approval system and role management start on the Advanced plan." },
      later: { value: "partial", note: "Submit-and-approve and external review on Growth and Scale." },
      hootsuite: { value: "partial", note: "Approvals and internal collaboration start on the Advanced plan." },
      publer: { value: "partial", note: "Approval workflows for your team or external clients are a paid feature; extra members are an add-on." },
    },
  },
  {
    feature: "TikTok, Pinterest and more",
    detail: "Networks past Instagram, YouTube, X, Threads, Facebook and LinkedIn.",
    outly: { value: "no", note: "TikTok is built and switches on once TikTok approves the Outlly app. Pinterest, Bluesky, Mastodon and the rest are not supported." },
    cells: {
      buffer: { value: "yes", note: "TikTok, Pinterest, Bluesky, Mastodon, Google Business Profile." },
      metricool: { value: "yes", note: "TikTok, Pinterest, Bluesky, Google Business Profile." },
      later: { value: "yes", note: "TikTok, Pinterest, Snapchat." },
      hootsuite: { value: "yes", note: "TikTok, WhatsApp, Pinterest." },
      publer: { value: "yes", note: "TikTok, Pinterest, Bluesky, Mastodon, Google Business, Telegram, WordPress." },
    },
  },
];

const GB = MAX_SOURCE_BYTES / 1024 ** 3;
const HOURS = MAX_SOURCE_SEC / 3600;

/**
 * R1369: the rows for a clipping tool (OpusClip). Outlly's column is the Clipper as it is in lib/clipper, scored by
 * the same legend: kept to a higher tier or metered is Partly. No price row: the pages quote no prices.
 */
export const CLIP_ROWS: Row[] = [
  {
    feature: "Long-video import (file, URL)",
    detail: "Bring a long video in from your computer or from a link.",
    outly: { value: "partial", note: `An uploaded file only, ${MIN_SOURCE_SEC} seconds to ${HOURS} hours long and up to ${GB} GB. No import from a link.` },
    cells: {
      opusclip: { value: "yes", note: "A local file up to 10 GB (30 GB on Pro), a public MP4 link on Pro, and YouTube auto import." },
    },
  },
  {
    feature: "AI clip finding from a long video",
    outly: { value: "yes", note: `Proposes up to ${CANDIDATES_MAX} moments, each with the reason it was picked. When the daily AI allowance is used up, rules pick them from sentences, pauses and topic turns.` },
    cells: {
      opusclip: { value: "yes", note: "ClipAnything, topic search and prompt to clip, described in the help centre." },
    },
  },
  {
    feature: "Virality score",
    detail: "A number on each clip that guesses how well it will do.",
    outly: { value: "no", note: "Each moment carries a stated reason, not a score." },
    cells: {
      opusclip: { value: "partial", note: "\"AI clipping with Virality Score\" is listed from the Starter plan." },
    },
  },
  {
    feature: "Animated captions",
    outly: { value: "partial", note: "Captions can be burned into each clip in three styles (Bold pop, Boxed, Clean), whole lines at a time, with no word-by-word animation." },
    cells: {
      opusclip: { value: "yes", note: "Animated captions in 20+ languages, with emoji and keyword highlights; custom fonts on Pro." },
    },
  },
  {
    feature: "Auto reframe to 9:16",
    outly: { value: "yes", note: "Follows the faces it finds in each shot, or use a crop, the whole picture over a blurred copy, or a split screen; 9:16, 1:1 and 16:9." },
    cells: {
      opusclip: { value: "yes", note: "9:16 on the free plan; Pro adds 1:1 and 16:9 and moving-object tracking." },
    },
  },
  {
    feature: "In-app editor",
    outly: { value: "yes", note: "Trim, reframe and edit the subtitle lines, with a live preview." },
    cells: {
      opusclip: { value: "partial", note: "Text and timeline editor, B-roll, filler and silence removal from Starter up; the free plan says \"No editing\"." },
    },
  },
  {
    feature: "Schedules or posts to Instagram Reels",
    outly: { value: "yes", note: "A clip opens in Create and posts like any other video; Business or Creator accounts only." },
    cells: {
      opusclip: { value: "partial", note: "\"Auto post to YouTube Shorts, TikTok, IG Reels, or download\" is listed from the Starter plan." },
    },
  },
  {
    feature: "Schedules or posts to YouTube Shorts",
    outly: { value: "yes", note: "Title and description are drafted separately from the social caption." },
    cells: {
      opusclip: { value: "partial", note: "Listed from the Starter plan, in the same line as Reels and TikTok." },
    },
  },
  {
    feature: "Publishes to X",
    outly: { value: "partial", note: "On paid plans, with a monthly limit on X posts." },
    cells: {
      opusclip: { value: "unknown", note: "X is not named in the pricing lines we could read." },
    },
  },
  {
    feature: "Publishes to Threads, Facebook and LinkedIn",
    outly: { value: "partial", note: "A clip posts to your LinkedIn profile like any other video, and to Threads or a Facebook Page." },
    cells: {
      opusclip: { value: "unknown", note: "Threads, Facebook and LinkedIn are not named in the pricing lines we could read." },
    },
  },
  {
    feature: "Comment inbox",
    outly: { value: "yes", note: "Comments on your Instagram, YouTube, X and Threads posts in one inbox, with replies. Direct messages for Instagram only; X comments need a paid X API tier." },
    cells: {
      opusclip: { value: "unknown", note: "No comment inbox is listed on their pricing or help pages." },
    },
  },
  {
    feature: "Clip analytics",
    outly: { value: "partial", note: "A posted clip shows its post's results: views and engagement for Instagram, YouTube, Facebook and Threads where the platform shares them, none for X or LinkedIn." },
    cells: {
      opusclip: { value: "unknown", note: "A \"Clip analytics\" line is on the pricing page; which plans include it could not be read." },
    },
  },
  {
    feature: "Free plan",
    outly: { value: "yes", note: "The free plan finds the moments and exports clips from the browser tab, and publishes to any three platforms except X. Clips made on Outlly's servers and X are on paid plans." },
    cells: {
      opusclip: { value: "yes", note: "60 credits a month, with a watermark and no editing; clips can be exported for 3 days." },
    },
  },
];

/** Section bands for CLIP_ROWS, like ROW_GROUPS. */
export const CLIP_ROW_GROUPS: { label: string; rows: number }[] = [
  { label: "Clipping", rows: 6 },
  { label: "Publishing", rows: 4 },
  { label: "After posting and price", rows: 3 },
];

export const COMPARISON_DISCLAIMER =
  "Checked on 3 and 4 December 2026 against each company's own pricing, feature and help pages, linked below. \u201CUnverified\u201D means we could not confirm it publicly, not that it is missing. These products ship weekly; check the source before relying on a row.";

export const CELL_LABEL: Record<Cell, string> = {
  yes: "Yes",
  no: "No",
  partial: "Partly",
  unknown: "Unverified",
};

/** Section bands for the table, in ROWS order. Counts must add up to ROWS.length (checked in tests). */
export const ROW_GROUPS: { label: string; rows: number }[] = [
  { label: "Publishing", rows: 5 },
  { label: "Creating", rows: 2 },
  { label: "Planning and tracking", rows: 3 },
  { label: "Insight and price", rows: 2 },
  { label: "Beyond publishing", rows: 3 },
];
