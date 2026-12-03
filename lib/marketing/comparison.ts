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
 * and "All three in one plan" are Partly, not Yes: a feature kept to a higher tier is Partly for a competitor
 * (docs/COMPETITORS.md), so it is Partly for Outlly. AI drafting is Partly for the same reason Later's is: every
 * plan meters it with a monthly allowance. The free plan covers Reels and Shorts; team seats exist on the higher
 * plans. Plans are edited in the admin: when they change, re-read these five notes (tests/round-1358 fails if the
 * plan preset and these cells disagree).
 *
 * Research notes and quotes: docs/COMPETITORS.md
 */

export type Cell = "yes" | "no" | "partial" | "unknown";

export interface Competitor {
  id: string;
  name: string;
  /** How they describe who they are for, in our words. */
  positioning: string;
  lastVerified: string;
  sources: { label: string; url: string }[];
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
    },
  },
  {
    feature: "All three in one plan",
    detail: "Reels, Shorts and X reachable without an add-on or a tier jump.",
    outly: { value: "partial", note: "Reels and Shorts are on every plan. X is on paid plans, with a monthly limit on X posts." },
    cells: {
      buffer: { value: "yes", note: "All three are supported channels; you pay per channel." },
      metricool: { value: "partial", note: "Reels and Shorts yes; X needs the add-on." },
      later: { value: "no", note: "X is not a supported platform." },
      hootsuite: { value: "yes", note: "All three supported; priced per user seat." },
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
    },
  },
  {
    feature: "Free plan",
    outly: { value: "yes", note: "The free plan covers Reels and Shorts, with limits on posts, storage and AI captions. X and higher limits are on paid plans." },
    cells: {
      buffer: { value: "yes", note: "Free forever: up to 3 channels, 10 scheduled posts per channel." },
      metricool: { value: "yes", note: "Free plan: one brand, all networks except LinkedIn and X, limited scheduled posts." },
      later: { value: "no", note: "Pricing page lists paid Starter, Growth and Scale plans only." },
      hootsuite: { value: "no", note: "Free 14-day trial on every plan; no free tier on the plans page." },
    },
  },
  {
    feature: "Unified inbox and comment replies",
    outly: { value: "partial", note: "One inbox for comments on your Reels, Shorts and X posts, with inline replies and AI-suggested replies. No DMs; X comments need a paid X API tier." },
    cells: {
      buffer: { value: "yes", note: "Community inbox on every plan; AI replies are capped at 5 suggestions a week on Free." },
      metricool: { value: "yes", note: "Inbox is listed as a product on the pricing page." },
      later: { value: "partial", note: "Instagram, Facebook and TikTok conversations on Growth and Scale." },
      hootsuite: { value: "yes", note: "\"Respond to messages from one inbox\" on every plan." },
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
    },
  },
  {
    feature: "Networks beyond Reels, Shorts and X",
    detail: "LinkedIn, TikTok, Pinterest, Facebook, Threads and so on.",
    outly: { value: "no", note: "Three destinations by design today. More are on the roadmap, none are connected." },
    cells: {
      buffer: { value: "yes", note: "Facebook, LinkedIn, TikTok, Pinterest, Threads, Bluesky, Mastodon, Google Business Profile." },
      metricool: { value: "yes", note: "LinkedIn, Facebook, TikTok, Pinterest, Threads, Bluesky, Google Business Profile." },
      later: { value: "yes", note: "Facebook, TikTok, Threads, Pinterest, LinkedIn, Snapchat." },
      hootsuite: { value: "yes", note: "Facebook, LinkedIn, TikTok, Threads, WhatsApp, Pinterest." },
    },
  },
];

export const COMPARISON_DISCLAIMER =
  "Checked on 3 December 2026 against each company's own pricing, feature and help pages, linked below. \u201CUnverified\u201D means we could not confirm it publicly, not that it is missing. These products ship weekly; check the source before relying on a row.";

export const CELL_LABEL: Record<Cell, string> = {
  yes: "Yes",
  no: "No",
  partial: "Partly",
  unknown: "Unverified",
};

/** Section bands for the table, in ROWS order. Counts must add up to ROWS.length (checked in tests). */
export const ROW_GROUPS: { label: string; rows: number }[] = [
  { label: "Publishing", rows: 4 },
  { label: "Creating", rows: 2 },
  { label: "Planning and tracking", rows: 3 },
  { label: "Insight and price", rows: 2 },
  { label: "Beyond publishing", rows: 3 },
];
