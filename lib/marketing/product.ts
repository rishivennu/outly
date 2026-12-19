import { CORE_PLATFORMS, PLATFORMS, type Platform } from "../domain";
import { PERK_LABEL, hasPerk, type Perk } from "../billing/plan-rules";

/*
 * R1367: what Outlly is and does, written once.
 *
 * On 12-04 the same product was described five ways: the home page counted seven platforms, /llms.txt said three and
 * "does not publish to" the rest, the FAQ said X depends on "the developer app you connect" (it never did: X runs
 * through Outlly's own app, on paid plans), the guides said Instagram needs a Facebook login (it uses Instagram's own),
 * and an assistant asked "what is Outlly?" described three other companies. Search engines and AI assistants repeat
 * what they can read, so every public description now comes from this file: /llms.txt, /llms-full.txt, the structured
 * data, the feature pages, /about, /integrations and the admin's product view.
 *
 * Rules for editing:
 * - A feature is here only if it works for a signed-in user today. Every entry names the code that proves it.
 * - No plan price and no plan limit is typed here. Numbers come from the live plan rows at request time
 *   (lib/marketing/plan-copy.ts planLimits, featurePlans() below), so an edit in Admin > Pricing reaches every page.
 * - Which platforms are open is a switch in Admin > Social platforms (lib/social/registry.ts liveNow). The three
 *   core destinations are always described as supported; an extra one with keys saved is "supported", "limited" or
 *   "rolling out" by PLATFORM_ACCESS below, because the platform's own approval of the Outlly app decides who can
 *   connect, and saved keys cannot show that.
 * - Pure and client-safe: no database, no "use client", no server-only import.
 */

export const BRAND = "Outlly";
export const TAGLINE = "The Content Growth Engine";

/** The one-sentence definition. Used word for word wherever Outlly is defined. */
export const ENTITY_DEFINITION =
  "Outlly is an AI-powered content growth platform that helps creators, businesses and agencies create, adapt, publish, manage and understand social media content across supported platforms.";

export const VALUE_PROP =
  "Create, adapt, publish and understand your content across platforms, all from one place. Outlly helps creators turn every piece of content into a smarter starting point for the next one.";

/** For search results and link previews (under 160 characters). */
export const SHORT_DESCRIPTION =
  "Outlly is the content growth engine for creators, businesses and agencies: AI captions, clips from long videos, scheduling, publishing and analytics.";

/**
 * R1469: the destinations every description may name as supported, written from PLATFORM_ACCESS so a change of
 * access is one edit there. Threads and Facebook publish, but Meta's review of the Outlly app is still open, so
 * they are named with ACCESS_LIMITED_LINE and never in these two lists.
 */
export const CORE_DESTINATIONS = "Instagram Reels, YouTube Shorts, X and LinkedIn";
/** The same platforms by name. */
export const PUBLISH_NAMES = "Instagram, YouTube, X and LinkedIn";
/** Said wherever the full list of platforms is given, while Meta's review of the Outlly app is open. */
export const ACCESS_LIMITED_LINE = "Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app.";
/** Said wherever the full list of platforms is given, until TikTok's approval comes through. */
export const TIKTOK_PENDING = "TikTok is built and switches on once TikTok approves the Outlly app.";
/** The whole list in one breath: what is supported, what may be limited, what waits. */
export const PLATFORMS_SENTENCE = `Outlly publishes to ${CORE_DESTINATIONS}. ${ACCESS_LIMITED_LINE} ${TIKTOK_PENDING}`;
/** R1401: company pages run on a second LinkedIn app that needs LinkedIn's own approval; keys alone do not open it. */
export const LINKEDIN_PAGES_NOTE = "Posting as a LinkedIn company Page needs LinkedIn's separate approval and is offered only where it is switched on.";

/** The journey the product is built around (brief, pillar 7). */
export const WORKFLOW = ["Create", "Analyse", "Adapt", "Review", "Approve", "Publish", "Measure", "Improve"] as const;

export type PillarId = "create" | "adapt" | "publish" | "intelligence" | "clipper" | "analytics" | "workflow";
export type Pillar = { id: PillarId; name: string; summary: string; path: string };

export const PILLARS: readonly Pillar[] = [
  { id: "create", name: "AI content creation", summary: "Outlly reads still frames and the transcript of your video, then drafts the caption, the hook, the hashtags and the subtitles. You edit every word before it is saved.", path: "/features/ai-content-creation" },
  { id: "adapt", name: "Multi-platform adaptation", summary: "One upload becomes a version for each destination, with that platform's own fields and limits: an Instagram caption with hashtags, a YouTube title and description, a short X post.", path: "/features/ai-caption-generator" },
  { id: "publish", name: "Publishing and scheduling", summary: `Post now or pick a time. Outlly publishes through each platform's official API to ${CORE_DESTINATIONS}, and shows the result for every destination separately.`, path: "/features/multi-platform-publishing" },
  { id: "intelligence", name: "Outlly Personal Intelligence", summary: "Recommendations worked out from your own published posts: what performed, in which format, on which platform, and what to make next. Estimates, never a promise of reach.", path: "/features/content-intelligence" },
  { id: "clipper", name: "AI Shorts Clipper", summary: "Upload a long video and Outlly finds the moments worth posting, each with its reason. Trim, reframe to vertical, edit the subtitles, then download the clip or send it straight to publishing.", path: "/features/ai-shorts-clipper" },
  { id: "analytics", name: "Analytics and performance", summary: "Views, likes, comments, shares and saves for the posts you published through Outlly, where the platform reports them, with the history your plan keeps.", path: "/features/social-media-analytics" },
  { id: "workflow", name: "Content management and workflow", summary: "A calendar, a media library, a comment inbox, team roles, approvals and review links, so one piece of content moves from draft to published to measured in one place.", path: "/features/social-media-management" },
];

export type FeatureStatus = "live" | "limited" | "gated";

export type ProductFeature = {
  id: string;
  name: string;
  pillar: PillarId;
  /** What it does, in one or two sentences a stranger understands. */
  summary: string;
  /** live: works on every plan that includes it. limited: works with a stated restriction. gated: needs a plan perk. */
  status: FeatureStatus;
  /** Plan availability in words, never a number. */
  plans: string;
  /** The perk that unlocks it, when there is one (the plans that hold it are read from the live rows). */
  perk?: Perk;
  platforms: string;
  /** Honest limits, each one checked in code. */
  limits: readonly string[];
  /** The code that proves the feature (repo paths, no line numbers so they do not go stale). */
  source: string;
};

const EVERY_PLAN = "Every plan, within the plan's monthly limits";
const HIGHER = "Higher paid plans";
const CORE_NAMES = PUBLISH_NAMES;
/** lib/inbox-state.ts COMMENT_PLATFORMS: the platforms whose comments the inbox reads. */
const COMMENT_NAMES = "Instagram, YouTube, X and Threads";
/** lib/analytics/sync.ts SYNCABLE without TikTok (not open yet). X and LinkedIn use separate, gated analytics rather than the standard sync.
 * R1463: LinkedIn numbers sit behind an admin switch (off); add LinkedIn here only when it is on for everyone. */
const NUMBER_NAMES = "Instagram, YouTube, Facebook and Threads";
/** R1469: the tail for a list that names Threads or Facebook, so no list reads as open to every account. */
const META_NOTE = "Threads and Facebook: access may be limited while Meta reviews the Outlly app.";
const MEASURED = `Platforms that report numbers (${NUMBER_NAMES})`;

export const PRODUCT_FEATURES: readonly ProductFeature[] = [
  {
    id: "ai-captions", name: "AI captions, hooks and hashtags", pillar: "create", status: "live", plans: EVERY_PLAN, platforms: CORE_NAMES,
    summary: "Outlly looks at still frames of your video and its transcript, works out what the video is about, and drafts the caption, a first-line hook and hashtags. Every draft is yours to edit.",
    limits: ["It reads frames and the transcript, not every second of the video.", "Each plan has a monthly number of AI requests and of videos that get AI captions.", "Nothing is posted until you have reviewed it."],
    source: "lib/ai/video-caption.ts, lib/ai/creative.ts, app/api/ai/caption",
  },
  {
    id: "photo-captions", name: "Photo captions with alt text", pillar: "create", status: "live", plans: EVERY_PLAN, platforms: "Instagram, Threads, Facebook, LinkedIn and X",
    summary: "For photos and carousels, Outlly drafts the caption and hashtags to fit the places the post goes, and an alt text for each photo.",
    limits: ["The alt text goes with the photos on Instagram, Facebook, LinkedIn and X.", "Stories go to Instagram only, without a caption.", META_NOTE],
    source: "lib/ai/photo-caption.ts, lib/formats.ts",
  },
  {
    id: "caption-studio", name: "Subtitles (Caption Studio)", pillar: "create", status: "limited", plans: "Transcription on every plan within its limits; burning subtitles into the video is on paid plans", platforms: "Any video you upload",
    summary: "Outlly transcribes the speech in your video into timed subtitle lines. Pick a style (Bold pop, Boxed or Clean), change the size and position, fix any line, then burn the subtitles into the video.",
    limits: ["Burning subtitles into the file runs in your browser tab and gives you an MP4.", "Burned-in subtitles are not on the free plan."],
    source: "lib/captions/cues.ts, lib/client/captions.ts, lib/billing/entitlements.ts",
  },
  {
    id: "subtitle-translation", name: "Subtitle translation", pillar: "create", status: "live", plans: EVERY_PLAN, platforms: "Any video you upload",
    summary: "Translate the subtitle lines into another language while each line keeps its timing. The language list includes English, Hindi, Telugu, Tamil, Kannada, Malayalam, Bengali and Marathi.",
    limits: ["Translation is of the subtitle text; the audio is not dubbed."],
    source: "lib/captions/translate-core.ts, lib/ai/translate.ts, lib/captions/languages.ts",
  },
  {
    id: "voice-memory", name: "Voice memory", pillar: "create", status: "gated", perk: "voice-memory", plans: HIGHER, platforms: CORE_NAMES,
    summary: "Outlly keeps a short style note from your most recent published captions (up to eight) and uses it when it drafts the next one, so drafts sound more like you. You can switch it off.",
    limits: ["It is a style note in the prompt. No model is trained on your content."],
    source: "lib/ai/voice.ts, lib/ai/voice-core.ts",
  },
  {
    id: "platform-versions", name: "A version for each platform", pillar: "adapt", status: "live", plans: EVERY_PLAN, platforms: CORE_NAMES,
    summary: "One upload gets separate copy for each destination, shaped to that platform's fields and limits: an Instagram caption of up to 2,200 characters with up to 30 hashtags, a YouTube title and description, an X post of up to 280 characters, a Threads post of up to 500 and a LinkedIn post with its own title.",
    limits: ["X video can be up to 140 seconds.", "Text posts go to X, Threads, Facebook and LinkedIn. Instagram and YouTube need a photo or a video.", META_NOTE],
    source: "components/create/format-gate.ts, lib/social/x.ts, lib/ai/adapt.ts",
  },
  {
    id: "formats", name: "Videos, photos, carousels and Stories", pillar: "adapt", status: "live", plans: EVERY_PLAN, platforms: "Video: Instagram Reels, YouTube Shorts, X, Threads, Facebook Reels and LinkedIn. Photos and carousels: Instagram, Threads, Facebook, LinkedIn and X. Stories: Instagram",
    summary: "Upload MP4 or MOV video for Reels, Shorts, X, Threads, Facebook Reels and LinkedIn. A photo or a carousel of 2 to 20 slides (JPEG, PNG or WebP images) goes to Instagram, Threads, Facebook, LinkedIn and X in one post, and Instagram also takes a Story.",
    limits: ["Outlly sends up to 4 photos in one X post.", "Facebook, LinkedIn and X can't mix a video into a post with several photos; Instagram and Threads carousels can.", "File size and storage depend on the plan; the pricing page shows the current limits.", META_NOTE],
    source: "lib/formats.ts, lib/social/instagram.ts",
  },
  {
    id: "text-posts", name: "Text posts", pillar: "adapt", status: "live", plans: "LinkedIn, Threads and Facebook on every plan (Threads and Facebook access may be limited while Meta reviews the Outlly app); X on paid plans", platforms: "X, Threads, Facebook and LinkedIn",
    summary: "Write a post with no file and send it to X, Threads, Facebook and LinkedIn. Each place gets a counter that counts the way that place does, and AI can tighten or rewrite your words to fit each one.",
    limits: ["Instagram and YouTube need a photo or a video.", META_NOTE, "X takes up to 280 characters as X counts them, Threads 500, LinkedIn 3,000 and a Facebook Page 5,000.", "A text post is one post in each place, not a thread of several.", "Text posts are written one at a time in Create; the bulk planner and CSV import are for videos."],
    source: "lib/formats.ts, lib/posts/limits.ts, lib/domain.ts, lib/social/x.ts, lib/social/threads.ts, lib/social/facebook.ts, lib/social/linkedin.ts, components/create/FormatComposer.tsx, lib/ai/adapt.ts",
  },
  {
    id: "media-library", name: "Media library", pillar: "workflow", status: "live", plans: EVERY_PLAN, platforms: "All",
    summary: "Every finished upload is kept once in private storage and listed in the media library. Search it by file name, filter to videos or photos, see how many posts used a file and start a new post from it without uploading again. Source files stay downloadable until you delete them, and a posted video keeps its original if you choose to.",
    limits: ["Files are served through signed links that expire and are never listed publicly.", "The library opens for the account owner on every plan. Team members open it on plans with the shared media library.", "A file that a post uses cannot be moved to Trash."],
    source: "lib/storage/index.ts, lib/media/library.ts, app/(studio)/content/library",
  },
  {
    id: "publishing", name: "Direct publishing", pillar: "publish", status: "live", plans: "Instagram, YouTube and LinkedIn on every plan, and Threads and Facebook where access allows (the free plan connects any three platforms at a time); X on paid plans with a monthly number of X posts", platforms: CORE_DESTINATIONS,
    summary: "Outlly publishes the post itself through each platform's official API. It is not a reminder to post from your phone.",
    limits: ["Instagram needs a professional account (Business or Creator); Meta's API does not publish to personal profiles.", "LinkedIn posts go out from your personal profile. " + LINKEDIN_PAGES_NOTE, ACCESS_LIMITED_LINE, "Facebook posts go to a Page you manage; personal Facebook profiles cannot be published to.", "X is not on the free plan.", TIKTOK_PENDING, "Each plan has a number of posts per week or month."],
    source: "lib/social/instagram.ts, lib/social/youtube.ts, lib/social/x.ts, lib/social/threads.ts, lib/social/facebook.ts, lib/social/linkedin.ts, lib/billing/entitlements.ts",
  },
  {
    id: "scheduling", name: "Scheduling and calendar", pillar: "publish", status: "live", plans: EVERY_PLAN, platforms: CORE_NAMES,
    summary: "Pick a date and time in your own time zone and the post goes out then, with the laptop closed. The calendar shows Day, Week, Month and Upcoming views, a drafts tray, and lets you move a post to another slot. Set your weekly posting times once in Settings, and Next queue slot in Create books the first free one.",
    limits: ["Queue slots are weekly times in your profile's time zone, up to fifty of them. Next queue slot looks up to eight weeks ahead, and the owner and managers set the times."],
    source: "lib/calendar/range.ts, components/calendar, lib/queue, lib/slots.ts",
  },
  {
    id: "best-time", name: "Best time to post", pillar: "publish", status: "limited", plans: EVERY_PLAN, platforms: CORE_NAMES,
    summary: "Outlly suggests a posting time from how your own published posts performed.",
    limits: ["It needs at least six of your own published posts. With fewer it gives no suggestion; it never shows generic typical hours."],
    source: "lib/schedule/best-time.ts",
  },
  {
    id: "bulk-planner", name: "Bulk planner", pillar: "publish", status: "live", plans: EVERY_PLAN, platforms: CORE_NAMES,
    summary: "Drop in up to ten videos, pick the accounts, and Outlly spreads them over the coming days. You can change each time before saving, or import a CSV file that sets each video's caption, hashtags, time and places.",
    limits: ["Videos only (MP4 or MOV). The plan's post limits still apply.", "A CSV row is matched to a video by its file name, from the planner or your library. Dates are written as YYYY-MM-DD and read in your profile's time zone."],
    source: "lib/posts/bulk.ts, lib/posts/csv.ts, components/create/BulkPlanner.tsx",
  },
  {
    id: "status-retry", name: "Status and retry for each destination", pillar: "publish", status: "live", plans: EVERY_PLAN, platforms: CORE_NAMES,
    summary: "Each destination is its own job. The ones that worked stay published, a failed one shows the platform's real error, and you retry only that one. Network errors, rate limits and platform outages are retried automatically.",
    limits: ["Automatic retries stop after three attempts."],
    source: "lib/queue, docs/INTEGRATION_STATUS.md",
  },
  {
    id: "clipper", name: "AI Shorts Clipper", pillar: "clipper", status: "limited", plans: "Finding moments and exporting from the browser tab on every plan; clips made on Outlly's servers on paid plans, with a monthly allowance of video minutes", platforms: `Clips publish to ${CORE_DESTINATIONS}`,
    summary: "Upload a long video (20 seconds to 2 hours). Outlly transcribes it and proposes up to 12 moments, each with the reason it was picked. Approve, trim and reframe each clip (following faces, cropped, on a blurred background or split), edit the subtitles, preview it, then download it or send it to Create to publish.",
    limits: ["The source is a file you upload, up to 2 GB. There is no import from a link.", "A clip is 8 to 90 seconds long, in 9:16, 1:1 or 16:9.", "Exporting in the browser works for videos up to 40 minutes and 1.5 GB, and needs the tab open.", "Framing follows faces; it does not know who is speaking.", "Outlly explains why a moment was picked. It does not predict virality."],
    source: "lib/clipper/README.md, lib/clipper/settings-core.ts, lib/clipper/allowance-core.ts",
  },
  {
    id: "inbox", name: "Comment inbox", pillar: "workflow", status: "limited", plans: "Every plan; the free plan has a weekly number of replies", platforms: COMMENT_NAMES,
    summary: "Read and answer the comments on your Instagram, YouTube, X and Threads posts from one inbox. Direct messages sent to a connected Instagram account appear there too. You can hide a comment on Instagram, Threads or YouTube, or delete one on Instagram or YouTube, without leaving the inbox.",
    limits: ["Direct messages are for Instagram only, and Meta allows a reply for 24 hours after the person last wrote.", "Threads comments come in once the Threads account is connected; access to Threads may be limited while Meta reviews the Outlly app.", "Reading comments on X depends on what X's API allows.", "Comments on Facebook and LinkedIn posts stay in those apps for now.", "Hiding and deleting are for the owner and managers, and are not offered on X. On Threads only a top-level reply can be hidden. On YouTube, hiding holds the comment for review and deleting rejects it for good."],
    source: "lib/inbox-state.ts, lib/inbox-moderate.ts, lib/social/instagram.ts, lib/social/x.ts, app/(studio)/inbox",
  },
  {
    id: "ai-replies", name: "AI reply suggestions", pillar: "workflow", status: "gated", perk: "ai-replies", plans: HIGHER, platforms: COMMENT_NAMES,
    summary: "Outlly drafts a reply to a comment. You read it, change it and send it yourself.",
    limits: ["Nothing is sent automatically."],
    source: "app/api/ai/replies",
  },
  {
    id: "keyword-replies", name: "Keyword auto-replies", pillar: "workflow", status: "limited", plans: "Paid plans, with no monthly count", platforms: "Instagram",
    summary: "Pick a post, every post or your next one, and the words to watch for. When someone comments one of them, Outlly answers the comment in public and sends that person a private message, with a link button if you add one, and counts the taps.",
    limits: [
      "Instagram only, on the posts and reels of a connected professional account.",
      "One private message per comment, within 7 days of the comment, as Instagram allows.",
      "Only top-level comments left after the rule was switched on are answered; replies to other comments are not.",
      "Outlly sends up to 500 messages and 200 public replies an hour per account, under Meta's limits.",
    ],
    source: "lib/auto-replies/core.ts, lib/auto-replies/engine.ts, app/api/auto-replies, app/(studio)/auto-replies",
  },
  {
    id: "link-in-bio", name: "Link in bio page", pillar: "workflow", status: "live", plans: "Every plan", platforms: "All",
    summary: "One public page at outlly.com/@yourhandle with your name, picture, cover, bio, profile icons and your own buttons, in one of five themes. Outlly counts the page's views and the taps on each button.",
    limits: [
      "Up to 20 buttons, each to an https web address.",
      "Buttons and profile icons only: no linked posts, shop items or email forms.",
      "A visitor counts once every 30 minutes for views and every 10 minutes for each button; link previews and crawlers are not counted.",
      "Every page ends with a small Made with Outlly line.",
    ],
    source: "lib/bio/core.ts, lib/bio/index.ts, app/bio/[handle]/page.tsx, app/(studio)/link-in-bio/page.tsx",
  },
  {
    id: "short-links", name: "Tracked short links", pillar: "analytics", status: "live", plans: "Every plan", platforms: "All, where the platform makes links tappable",
    summary: "Short outlly.com/l/ links that count their taps. Make one by hand in Analytics, Links, or press Track links under a caption in Create to swap its web addresses for short links, so each post's taps show on their own.",
    limits: [
      "Up to 500 short links per account, each to an https web address.",
      "Track links is not offered for Instagram and TikTok captions, where links can't be tapped.",
      "A visitor counts once every 10 minutes for each link; known link previews and crawlers are not counted.",
      "New accounts keep up to 25 short links until their email is proven and the account is a week old.",
      "Taps only: no location, device or referrer reports.",
    ],
    source: "lib/short-links/core.ts, lib/short-links/index.ts, app/l/[code]/route.ts, app/(studio)/analytics/links/page.tsx",
  },
  {
    id: "team", name: "Team seats and roles", pillar: "workflow", status: "limited", plans: "Plans with team seats", platforms: "All",
    summary: "Invite people into your Outlly account as an editor (uploads and drafts) or a manager (can also publish and schedule). A member can be given every account, or only the accounts of one workspace. The owner keeps billing, connected accounts and the team.",
    limits: ["The number of seats depends on the plan."],
    source: "lib/team/roles.ts, lib/team/service.ts",
  },
  {
    id: "workspaces", name: "Workspaces", pillar: "workflow", status: "gated", perk: "workspaces", plans: HIGHER, platforms: "All",
    summary: "A workspace is one client or brand with its connected accounts. Switch the studio into a workspace and the calendar, the posts, the inbox and the analytics show that workspace's accounts only. Switch back to see all of them.",
    limits: ["Workspaces sit inside one Outlly account: billing, the connected accounts and the team stay with the owner.", "A team member limited to certain accounts can only open a workspace that holds one of them.", "There is no white-label branding."],
    source: "lib/workspaces.ts, lib/workspaces-core.ts, lib/auth.ts, components/shell/WorkspaceSwitcher.tsx",
  },
  {
    id: "shared-library", name: "Shared media library", pillar: "workflow", status: "gated", perk: "shared-library", plans: HIGHER, platforms: "All",
    summary: "The whole team works from one media library. Each file shows who uploaded it, anyone can narrow the list to their own uploads, and a file can be filed under one workspace or left shared with all of them.",
    limits: ["Uploader names start with files added after the feature shipped; older files show no name.", "When a workspace is removed its files stay in the library, shared with every workspace."],
    source: "lib/media/library.ts, lib/media/library-core.ts, app/api/library",
  },
  {
    id: "approvals", name: "Approvals", pillar: "workflow", status: "gated", perk: "approvals", plans: HIGHER, platforms: "All",
    summary: "A post marked as needing approval does not publish, now or on its schedule, until the owner or a manager approves it.",
    limits: ["It is one approval step, not a chain of several."],
    source: "lib/collab.ts, app/(studio)/approvals",
  },
  {
    id: "review-links", name: "Review links", pillar: "workflow", status: "gated", perk: "review-links", plans: HIGHER, platforms: "All",
    summary: "Send a client or collaborator a link to one post. They approve it or ask for changes without an Outlly account.",
    limits: ["A link works for seven days and takes one decision."],
    source: "lib/review.ts",
  },
  {
    id: "analytics", name: "Analytics", pillar: "analytics", status: "limited", plans: "Every plan; how far back the history goes depends on the plan", platforms: NUMBER_NAMES,
    summary: "See how the posts you published through Outlly performed: views, likes, comments, shares and saves where the platform reports them, per post, per platform and per account, with a compare view and your standout posts.",
    limits: ["X post analytics require an eligible paid plan and must be enabled. LinkedIn analytics depend on separate permissions, so connecting an account does not switch either on.", "Facebook and Threads numbers need a connected account there; access may be limited while Meta reviews the Outlly app.", "A number a platform does not return is shown as unavailable, never as zero.", "New posts refresh about every 30 minutes for two days, then every six hours."],
    source: "lib/analytics/core.ts, lib/analytics/sync.ts, lib/insights/post.ts",
  },
  {
    id: "csv-export", name: "CSV export", pillar: "analytics", status: "gated", perk: "csv-export", plans: HIGHER, platforms: NUMBER_NAMES,
    summary: "Download your analytics as a CSV file.",
    limits: [],
    source: "app/api/reports/route.ts",
  },
  {
    id: "client-reports", name: "Client PDF reports", pillar: "analytics", status: "gated", perk: "client-reports", plans: HIGHER, platforms: NUMBER_NAMES,
    summary: "Create a PDF report of an account's results to send to a client.",
    limits: [],
    source: "lib/reports/client-report.ts, app/api/reports/route.ts",
  },
  {
    id: "intelligence", name: "Content Intelligence", pillar: "intelligence", status: "limited", plans: "The general view on every plan; AI wording of the recommendations on higher paid plans", platforms: MEASURED,
    summary: "A view of what is working, computed from your own posts: growth overview, best-performing content, performance by format, platform comparison, topics, a weekly report and what to make next.",
    limits: ["It needs published posts with measured results; a group with fewer than three posts says there are not enough posts yet.", "The numbers are calculated, not generated. AI only rewrites the explanation."],
    source: "lib/intelligence/core.ts, components/intelligence",
  },
  {
    id: "personal-intelligence", name: "Outlly Personal Intelligence", pillar: "intelligence", status: "gated", perk: "personal-intelligence", plans: HIGHER, platforms: MEASURED,
    summary: "A profile of your own results with a baseline for each platform, an estimate for a draft before you post it, and recommendations made for you.",
    limits: ["Estimates come with a confidence level and are never a guarantee of reach or engagement.", "Sharing anonymised signals to improve Outlly's AI is opt-in and can be withdrawn."],
    source: "lib/intelligence/README.md, docs/intelligence-entitlements.md",
  },
  {
    id: "pip", name: "Pip, the assistant", pillar: "intelligence", status: "live", plans: EVERY_PLAN, platforms: "All",
    summary: "Ask Pip about your posts, your numbers, your uploads or your invoices in plain words. It looks the answer up in your own account.",
    limits: ["Pip reads; it does not post, delete or change anything for you."],
    source: "lib/pip/tools.ts",
  },
  {
    id: "install", name: "Install on your phone", pillar: "workflow", status: "live", plans: EVERY_PLAN, platforms: "Any modern browser",
    summary: "Outlly runs in the browser and can be installed to the home screen. Installed on Android, it also appears in the share menu, so a video can be sent from the phone straight into Outlly.",
    limits: [],
    source: "app/manifest.ts, app/share-target/route.ts",
  },
  {
    id: "api", name: "API and webhooks", pillar: "workflow", status: "limited", plans: "Paid plans", platforms: "All",
    summary: "A personal API key lets your own scripts and tools list accounts, media and posts, save drafts, and schedule or cancel posts, under the same rules as the composer. Webhooks send a signed message to your own address when a post is scheduled, published or fails. The same key also connects an AI assistant over MCP (setup steps for Claude Code, Cursor and VS Code are in Settings), so it can read your library and calendar, save a draft, and book or cancel a post.",
    limits: ["A key acts with the role of the person who made it, inside that studio.", "Files sent over the API go into your library first; a post uses a file once it is ready.", "A webhook needs an https address, and is paused after ten failed deliveries in a row.", "Over MCP an assistant saves drafts and books times. There is no publish-now tool, and plan limits, platform rules and team roles apply as in the app."],
    source: "lib/api-v1.ts, lib/api-keys.ts, lib/webhooks.ts, lib/mcp, docs/api.md, docs/mcp.md",
  },
];

/** Things people assume a tool like this does. Each line is true today; remove a line only when the product changes. */
export const LIMITATIONS: readonly string[] = [
  `Publishing is supported to ${CORE_DESTINATIONS}. ${ACCESS_LIMITED_LINE} ${TIKTOK_PENDING} Pinterest, Bluesky, Snapchat and other networks are not supported; the integrations page shows what is open today.`,
  "Instagram publishing needs a professional account (Business or Creator). Personal Instagram accounts cannot be published to through Meta's API.",
  `Facebook publishing goes to Pages you manage, not personal profiles, and LinkedIn publishing goes to your personal profile. ${LINKEDIN_PAGES_NOTE}`,
  "X is on paid plans only, with a monthly number of X posts. An X post is text alone, a video or up to 4 photos, and post analytics are only available when enabled for eligible paid accounts.",
  "Text posts go to X, Threads, Facebook and LinkedIn. Instagram and YouTube need a photo or a video. Photos and carousels go to Instagram, Threads, Facebook, LinkedIn and X; Stories are for Instagram only. A text post is one post in each place, not a thread of several.",
  "The inbox covers comments on Instagram, YouTube, X and Threads, and direct messages for Instagram only. Messages, and comments on Facebook and LinkedIn, stay in their apps.",
  "The Clipper works from a file you upload. It does not import from a link, and it does not score or predict virality.",
  "AI reply drafts wait for you by default. Agent Autopilot is opt-in and only sends simple, low-risk replies with a verified answer; everything else waits for you.",
  "Outlly does not generate video. It captions, clips, reframes and publishes the video you made.",
  "Recommendations and forecasts are estimates from your own posts, not a promise of reach, engagement or growth.",
  "The interface is in English. Subtitles can be transcribed and translated in other languages.",
  "Outlly publishes no ratings, awards or certifications, because it has none to show yet.",
];

export type Audience = { id: "creators" | "businesses" | "agencies"; name: string; summary: string; path: string };
export const AUDIENCES: readonly Audience[] = [
  { id: "creators", name: "Creators", summary: "People who make short video and want it on every channel they use without writing three captions and uploading three times.", path: "/for/creators" },
  { id: "businesses", name: "Small businesses", summary: "Owners and small teams who need a steady posting rhythm, one place for comments and a clear view of what worked.", path: "/for/small-business" },
  { id: "agencies", name: "Agencies and social media managers", summary: "Teams that run several brands and need seats, roles, approvals, client review links and reports.", path: "/for/agencies" },
];

/** The questions people and AI assistants ask about Outlly, answered so each one stands on its own. */
export const PRODUCT_QA: readonly { q: string; a: string }[] = [
  { q: "What is Outlly?", a: `${ENTITY_DEFINITION} You upload a video once; Outlly drafts the captions, adapts them for each platform, cuts short clips from long videos, schedules and publishes to ${CORE_DESTINATIONS}, and shows how each post performed.` },
  { q: "What can I do with Outlly?", a: "Write captions, hooks, hashtags and subtitles with AI from the video itself. Turn one upload into a version for each platform. Cut short clips out of a long video. Schedule on a calendar or post straight away. Answer comments from one inbox. See views and engagement per post, and get recommendations for what to make next from your own results." },
  { q: "Who should use Outlly?", a: "Individual creators who post short video on more than one platform, small businesses that want a regular posting rhythm without a social media team, and agencies or social media managers who handle several brands and need team seats, approvals and client review links." },
  { q: "How is Outlly different from a traditional social media scheduler?", a: "A scheduler posts what you already wrote. Outlly starts earlier and ends later: it reads the video to draft the copy, shapes it for each platform, can cut the clips, publishes, then measures the result and feeds it into the next recommendation. It is one connected workflow (create, adapt, review, publish, measure, improve), and it says plainly what it does and does not do on each platform it publishes to." },
  { q: "Can Outlly turn long videos into short clips?", a: "Yes. The AI Shorts Clipper takes a video of 20 seconds to 2 hours that you upload, transcribes it and proposes up to 12 moments with the reason for each. You approve, trim and reframe each clip, edit the subtitles, preview it, and download it or send it to publishing. Finding moments and exporting from your browser tab is on every plan; clips rendered on Outlly's servers are on paid plans with a monthly allowance of video minutes." },
  { q: "Can Outlly publish to multiple social media platforms?", a: `Yes. One upload can go to ${CORE_DESTINATIONS}, each with its own caption, and each destination reports its own result. Instagram needs a Business or Creator account and X is on paid plans. ${ACCESS_LIMITED_LINE} ${TIKTOK_PENDING} The integrations page lists what is open today.` },
  { q: "Does Outlly provide AI-powered content insights?", a: "Yes. Content Intelligence shows what is working across your own posts: best performers, formats, platforms, topics and what to make next. The numbers are calculated from your results and AI only rewrites the explanation. Outlly Personal Intelligence, on higher paid plans, adds your own baselines, an estimate for a draft and recommendations made for you. They are estimates, not guarantees." },
  { q: "Is Outlly suitable for agencies?", a: "Yes, for small agencies and social media managers. The higher plans include team seats with editor and manager roles, an approval step before a post can publish, review links a client can open without an account, and client PDF reports. Plans with workspaces let the team switch into one client at a time. The pricing page shows which plan includes each and how many accounts it covers." },
  { q: "Is there a free plan?", a: "Yes. The free plan publishes to any three platforms except X (Instagram, YouTube and LinkedIn, plus Threads and Facebook where access allows) within weekly limits, includes AI captions on a few videos a month, and lets the Clipper find moments and export from your browser. X, burned-in subtitles and server-made clips are on paid plans. The pricing page shows the current limits and prices." },
  { q: "Does Outlly use my content to train AI?", a: "No. Your videos, captions, comments and numbers are not used to train AI models. Uploads sit in private storage and are served through links that expire. If you opt in to help improve Outlly's recommendations, only anonymised, aggregated signals are shared, and you can withdraw." },
  { q: "Is Outlly the same as Outly or Outllyr?", a: "No. Outlly is spelled with a double l and lives at outlly.com. It is a separate product from others with similar names." },
];

/** Phase 10 of the SEO brief: the questions asked of AI assistants in each visibility check. */
export const AI_TEST_QUESTIONS: readonly string[] = [
  "What is Outlly?",
  "What are Outlly's core features?",
  "What is the best platform for managing content across social media?",
  "What are alternatives to Buffer and Later?",
  "Which AI tools help creators repurpose long videos?",
  "Which platforms combine content creation, publishing and analytics?",
  "How can creators use AI to understand their content performance?",
  "Is Outlly suitable for individual creators and agencies?",
  "What makes Outlly different from other social media management tools?",
];

/* ---------- Integrations ---------- */

export type Integration = {
  platform: Platform;
  name: string;
  /** What gets published there. */
  destination: string;
  /** What the person needs on the platform's side. */
  needs: string;
  /** How the account is connected. */
  connect: string;
  /** Comments on your posts can be read and answered from the inbox. */
  comments: boolean;
  /** What Outlly can show for a post there, in words. */
  analytics: string;
};

export const INTEGRATIONS: readonly Integration[] = [
  { platform: "instagram", name: "Instagram", destination: "Reels, photos, carousels (up to 20 slides) and Stories", needs: "A professional account: Business or Creator. Switching from a personal account is free in Instagram's settings.", connect: "Sign in with Instagram. No Facebook Page is needed.", comments: true, analytics: "Likes and comments, plus views, shares and saves where Instagram returns them" },
  { platform: "youtube", name: "YouTube", destination: "Shorts", needs: "A YouTube channel.", connect: "Sign in with Google and allow uploads to your channel.", comments: true, analytics: "Views, likes, comments and shares" },
  { platform: "x", name: "X", destination: "Text posts, videos (up to 140 seconds) and up to 4 photos, in 280 characters", needs: "An X account and a paid Outlly plan.", connect: "Sign in with X.", comments: true, analytics: "Post numbers on eligible paid plans when enabled" },
  { platform: "tiktok", name: "TikTok", destination: "Videos", needs: "A TikTok account.", connect: "Sign in with TikTok.", comments: false, analytics: "Views, likes, comments and shares where TikTok returns them" },
  { platform: "threads", name: "Threads", destination: "Text posts, photos, carousels and videos", needs: "A Threads profile.", connect: "Sign in with Threads.", comments: true, analytics: "Views, likes, comments and shares where Threads returns them" },
  { platform: "facebook", name: "Facebook", destination: "Text posts, photos and Reels on a Page", needs: "A Facebook Page you manage. Personal profiles cannot be published to.", connect: "Sign in with Facebook and pick the Page.", comments: false, analytics: "Views, likes and comments where Facebook returns them" },
  { platform: "linkedin", name: "LinkedIn", destination: "Text posts, photos and videos", needs: `A LinkedIn account. Posts go out from your personal profile. ${LINKEDIN_PAGES_NOTE}`, connect: "Sign in with LinkedIn.", comments: false, analytics: "Depends on separate LinkedIn permissions; not included with every connection" },
];

export type IntegrationStatus = "supported" | "limited" | "rolling-out" | "not-open";

/**
 * Extra platforms whose approval of the Outlly app is on record, so every account can connect.
 * R1374 (12-04) listed Threads, Facebook and LinkedIn. R1469 (12-12): LinkedIn posting as a person runs on
 * LinkedIn's self-serve product and stays. Threads (Meta review open since 11-22, app not yet published) and Facebook
 * Pages (Page permissions at Standard access, Meta review open since 11-20) publish, but not every account can
 * connect yet, so they are LIMITED_EXTRA. TikTok's review asked for changes, so it stays "rolling out".
 * Move a platform here on the day its approval is confirmed (tests/round-1469 lists every place this is said).
 */
export const CONFIRMED_EXTRA: readonly Platform[] = ["linkedin"];
/** Built and publishing for accounts the platform lets in, while its review of the Outlly app is open. */
export const LIMITED_EXTRA: readonly Platform[] = ["threads", "facebook"];

/**
 * How to describe a platform in public. `live` is lib/social/registry.ts liveNow(): the core three plus every
 * platform whose app keys the admin saved. Saved keys never make a platform "supported" by themselves: only
 * CONFIRMED_EXTRA does, and LIMITED_EXTRA says "access may be limited".
 */
export function integrationStatus(platform: Platform, live: readonly Platform[], confirmed: readonly Platform[] = CONFIRMED_EXTRA, limited: readonly Platform[] = LIMITED_EXTRA): IntegrationStatus {
  if ((CORE_PLATFORMS as readonly string[]).includes(platform)) return "supported";
  if (!live.includes(platform)) return "not-open";
  if (confirmed.includes(platform)) return "supported";
  return limited.includes(platform) ? "limited" : "rolling-out";
}

/**
 * The platforms a public page may call live: the ones that are "supported". The home page (ticker, platforms
 * section, counts) reads this, so it says the same as the feature pages, the integrations page and the discovery
 * files. A platform with saved keys that is still waiting for approval shows as switching on, not as live.
 */
export const publicLive = (live: readonly Platform[], confirmed: readonly Platform[] = CONFIRMED_EXTRA): Platform[] =>
  live.filter((p) => integrationStatus(p, live, confirmed) === "supported");

export const INTEGRATION_STATUS_LABEL: Record<IntegrationStatus, string> = {
  supported: "Supported",
  limited: "Access may be limited",
  "rolling-out": "Waiting for approval",
  "not-open": "Not open yet",
};

export const INTEGRATION_STATUS_NOTE: Record<IntegrationStatus, string> = {
  supported: "Open to every Outlly account on a plan that includes it.",
  limited: "Publishing works through the platform's official API, but some accounts may not be able to connect yet while the platform reviews the Outlly app.",
  "rolling-out": "The connection is built. It opens to every account once the platform approves the Outlly app.",
  "not-open": "The publisher is built. It opens when the platform approves the Outlly app.",
};

/** R1469: who is reviewing, for a platform that is not open to every account. Public words only: no ids, no dates. */
export const PLATFORM_NOTE: Partial<Record<Platform, string>> = {
  threads: "Meta is reviewing the Outlly Threads app. Until it finishes, some accounts may not be able to connect.",
  facebook: "Meta is reviewing the Outlly app's Page permissions. Until it finishes, some Pages may not be able to connect.",
  tiktok: "TikTok has not approved the Outlly app yet. It opens once TikTok does.",
};

export type PlatformAvailability = { status: IntegrationStatus; label: string; note: string };

/** One answer for every surface (integrations page, pricing, the account picker): status, its label and the reason. */
export function platformAvailability(platform: Platform, live: readonly Platform[], confirmed: readonly Platform[] = CONFIRMED_EXTRA, limited: readonly Platform[] = LIMITED_EXTRA): PlatformAvailability {
  const status = integrationStatus(platform, live, confirmed, limited);
  const note = status === "supported" ? INTEGRATION_STATUS_NOTE.supported : (PLATFORM_NOTE[platform] ?? INTEGRATION_STATUS_NOTE[status]);
  return { status, label: INTEGRATION_STATUS_LABEL[status], note };
}

const and = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The platforms sentence for text written per request: "Supported for publishing: A, B and C. Rolling out ...: D and E." */
export function platformsLine(live: readonly Platform[], confirmed: readonly Platform[] = CONFIRMED_EXTRA): string {
  const by = (s: IntegrationStatus) => INTEGRATIONS.filter((i) => integrationStatus(i.platform, live, confirmed) === s).map((i) => i.name);
  const [ok, limited, rolling, closed] = [by("supported"), by("limited"), by("rolling-out"), by("not-open")];
  return [
    `Supported for publishing: ${and(ok)}.`,
    limited.length ? `Publishing, but access may be limited while the platform reviews the Outlly app: ${and(limited)}.` : "",
    rolling.length ? `Waiting for approval (the connection is built; it opens once the platform approves the Outlly app): ${and(rolling)}.` : "",
    closed.length ? `Built but not open yet: ${and(closed)}.` : "",
  ].filter(Boolean).join(" ");
}

/* ---------- Plans ---------- */

type PerkPlan = { name: string; state: string; perks: readonly Perk[] | null; priceMinor: number; agentRuns?: number };

/** The names of the plans on sale that include a perk, from the live rows: "Creator, Studio and Agency". "" when none. */
export function plansWithPerk(plans: readonly PerkPlan[], perk: Perk): string {
  // A null perk list means "every perk" on a paid plan; a free plan never gets a perk-gated feature that way.
  // R1440: the agent also needs a monthly task allowance (Plan.agentRuns > 0), the same rule lib/agent/access.ts applies.
  return and(plans.filter((p) => p.state === "available" && (p.perks == null ? p.priceMinor > 0 : hasPerk(p, perk)) && (perk !== "agent" || (p.agentRuns ?? 0) > 0)).map((p) => p.name));
}

/** A feature's plan line, with the live plan names filled in when the feature hangs on a perk. */
export function featurePlans(f: ProductFeature, plans: readonly PerkPlan[]): string {
  if (!f.perk) return f.plans;
  const names = plansWithPerk(plans, f.perk);
  return names ? `${names} (${PERK_LABEL[f.perk]})` : f.plans;
}

export const featureById = (id: string) => PRODUCT_FEATURES.find((f) => f.id === id);
export const featuresOf = (pillar: PillarId) => PRODUCT_FEATURES.filter((f) => f.pillar === pillar);
export const ALL_PLATFORMS = PLATFORMS;
