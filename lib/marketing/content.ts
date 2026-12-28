/**
 * Landing-page copy, kept out of the components so claims are easy to audit in one place.
 * Rule for this file: nothing aspirational stated as shipped. The supported destinations are Instagram Reels,
 * YouTube Shorts, X, Threads, Facebook Pages and LinkedIn (R1469; R1599: Meta approved the Page permissions on 12-27
 * and the Threads app was published on 12-28). TikTok is built and waits on TikTok's approval of the Outlly app, so it is
 * only ever described as waiting.
 */
import type { Platform } from "@/lib/domain";
import type { IconName } from "@/components/brand/Icon3D";
import { CORE_DESTINATIONS, LINKEDIN_PAGES_NOTE, PRODUCT_QA, TAGLINE, TIKTOK_PENDING } from "./product";

export const HERO = {
  // R1367: the positioning line (lib/marketing/product.ts TAGLINE), so the first words a visitor and a crawler read
  // are what Outlly is. The headline under it is unchanged.
  eyebrow: TAGLINE,
  h1: "Your content deserves to be everywhere.",
  sub: "Upload once. Let AI tailor your content for every platform. Publish and track everything from one creative workspace.",
  primary: { label: "Start creating free", href: "/signup" },
  secondary: { label: "See how it works", href: "#how" },
} as const;

export interface Step {
  n: string;
  title: string;
  body: string;
  icon: IconName;
}

export const STEPS: Step[] = [
  {
    n: "01",
    title: "Drop your video",
    // R1352: no plan numbers here. The landing page adds the live Free limits (stepsFor in lib/marketing/plan-copy.ts).
    body: "Drag in a file and it lands in your library straight away. We read duration, aspect ratio and resolution so nothing surprises you later.",
    icon: "upload",
  },
  {
    n: "02",
    title: "Make it platform-ready",
    body: "AI drafts a caption, a hook, hashtags and a title per destination, inside each platform's limits. Every word stays editable.",
    icon: "write-captions",
  },
  {
    n: "03",
    title: "Send it everywhere",
    body: "Publish across every supported platform now or pick a time. Each destination reports its own progress, and anything that fails can be retried on its own.",
    icon: "publish",
  },
];

export interface Feature {
  title: string;
  body: string;
  icon: IconName;
}

export const FEATURES: Feature[] = [
  {
    title: "One upload, every place you post",
    body: "Instagram Reels, YouTube Shorts, X and LinkedIn share a single source file, and so do Threads and Facebook. No re-exporting, no re-uploading, no extra copy of the same video on your desktop.",
    icon: "content-queue",
  },
  {
    title: "AI captions and hooks",
    body: "Generate caption drafts, opening hooks, hashtag sets and titles that respect each platform's character limit and tone, so every audience gets a version written for it.",
    icon: "ai-assistant",
  },
  {
    title: "Per-platform customization",
    body: "Edit any destination independently. A punchier hook on X, a fuller description on YouTube, hashtags only where they help.",
    icon: "auto-format",
  },
  {
    title: "Scheduling and a calendar",
    body: "Plan and manage your publishing: queue a post for later and see everything you have lined up on one calendar, per platform and per day.",
    icon: "schedule",
  },
  {
    title: "Live per-destination status",
    body: "Queued, uploading, processing, published or failed, shown per platform with the platform's own error, not a generic one.",
    icon: "sync",
  },
  {
    title: "Retry without starting over",
    body: "When one destination fails, the others stay published. Reconnect or retry just the broken one.",
    icon: "try-another",
  },
  {
    title: "A content library that remembers",
    body: "Every upload, draft and published post stays searchable, with the captions you actually shipped attached to it.",
    icon: "gallery",
  },
  {
    title: "Analytics where the platform allows",
    body: "Understand how each post performs: views and engagement are pulled in wherever the platform's API exposes them, and we say so plainly when it does not. Outlly Intelligence turns them into decisions.",
    icon: "analytics",
  },
];

/**
 * R1261: the Content Growth Engine section. Every bullet maps to something live (components/intelligence/*,
 * lib/intelligence/*, lib/formats.ts); `soon` marks what is not built yet, `note` qualifies what is partial.
 */
export interface GrowthBullet {
  label: string;
  note?: string;
  soon?: boolean;
}

export interface GrowthBlock {
  id: "intelligence" | "memory" | "adapt" | "planner";
  name: string;
  title: string;
  body: string;
  icon: IconName;
  bullets: GrowthBullet[];
}

export const GROWTH = {
  eyebrow: "Content Growth Engine",
  title: "More than publishing. A smarter way to grow.",
  body: "Outlly helps you understand what works, discover what to create next and continuously improve your content strategy.",
  loop: [
    { label: "Create", hint: "One video, AI captions per platform" },
    { label: "Publish", hint: "Every supported platform, now or scheduled" },
    { label: "Learn", hint: "Performance wherever platforms share it" },
    { label: "Improve", hint: "Recommendations you can create from" },
  ],
  loopNote: "Each recommendation opens in Content Studio, so the next loop starts from what the last one taught.",
} as const;

/**
 * R1341: the Intelligence Engine section (IntelligenceEngine.tsx), the kiln. Every claim here is one the engine
 * makes about itself: `parts` are UPGRADE_COPY.points (lib/intelligence/entitlements-core.ts) reworded for a visitor,
 * `plans` is the perk `personal-intelligence` (Creator and Agency) plus the growth loop on every plan (R1334), and
 * `sharing` is the R1335 consent (off by default, CONSENT_CATEGORIES only, NEVER_INCLUDED). Keep them in step.
 */
export const ENGINE = {
  eyebrow: "Outlly Intelligence Engine",
  /** Two lines. The last word of the second line is set in the pixel face, the same word the field spells. */
  title: ["It learns what works for you.", "Then tells you what to make next."],
  /** The word the heat field spells in its pixels. Short and upper case: it is read in 10 px cells. */
  spell: "NEXT",
  body: "A model of your own channel, built only from your published posts and their measured results. Every number shows the sample it rests on, and every forecast is checked against the real result a week later.",
  learns: {
    title: "What it learns from",
    body: "Your published posts and the results the platforms report. Never anyone else's content, never your drafts.",
  },
  parts: [
    { n: "01", name: "Baselines", line: "What a post of each format usually does for you, per platform, with the sample it rests on." },
    { n: "02", name: "Forecasts", line: "A range for a draft before it goes out, judged against the real number a week later." },
    { n: "03", name: "Made for you", line: "Recommendations from your own lifts, with both sides of the evidence." },
    { n: "04", name: "Clip ranking", line: "Clips ranked by what has worked for you, not only by general rules." },
  ],
  accuracy: "A weekly accuracy line shows when the model knows you and when it is still guessing.",
  plans: "The personal layer is part of Creator and Agency. The growth loop (overview, recommendations, topics and history) is on every plan.",
  sharing: "Helping the shared model is opt-in and off by default. It uses de-identified performance signals, never your videos, captions or drafts.",
  primary: { label: "Start creating" },
  secondary: { label: "See the growth loop", href: "#growth" },
  /** What a screen reader gets instead of the canvas. */
  alt: "A field of glowing pixels, warm where the pointer moves, spelling the word NEXT.",
} as const;

export const GROWTH_BLOCKS: GrowthBlock[] = [
  {
    id: "intelligence",
    name: "Outlly Intelligence",
    title: "Understand what works.",
    body: "Outlly learns from your content history and available performance data to identify patterns, uncover opportunities and recommend what to create next.",
    icon: "growth",
    bullets: [
      { label: "Best-performing content" },
      { label: "Format and topic insights", note: "topics fill in as your tagged posts grow" },
      { label: "Platform-specific performance", note: "where the platform shares numbers" },
      { label: "Evidence-backed recommendations" },
    ],
  },
  {
    id: "memory",
    name: "Content Memory",
    title: "Your content has a memory.",
    body: "Your original uploads, the version made for each platform, the posts you published and their available performance stay connected, so Outlly builds a deeper understanding of your brand.",
    icon: "gallery",
    bullets: [
      { label: "Original content" },
      { label: "Platform-specific versions" },
      { label: "Performance linked to each post", note: "where the platform shares it" },
      { label: "Brand profile that sets the goal Outlly judges by" },
    ],
  },
  {
    id: "adapt",
    name: "Smart Content Adaptation",
    title: "One idea. Multiple ways to connect.",
    body: "Adapt one video into platform-ready posts with AI captions for each destination. Photo and carousel posts go to Instagram, LinkedIn and X, and to Threads and Facebook.",
    icon: "auto-format",
    bullets: [
      { label: "Video adaptations" },
      { label: "Image posts", note: "Every platform but YouTube" },
      { label: "Carousel content", note: "Every platform but YouTube" },
      { label: "Text posts", note: "X and LinkedIn, plus Threads and Facebook" },
      { label: "Platform-specific variations" },
    ],
  },
  {
    id: "planner",
    name: "Growth Planner",
    title: "Know what to create next.",
    body: "Turn your content insights into a weekly report, new content ideas and recommendations aligned with your goal. Accept, save or edit each one, then create from it.",
    icon: "generate-ideas",
    bullets: [
      { label: "Recommended content ideas" },
      { label: "Suggested formats" },
      { label: "Weekly intelligence report with a pick to make next" },
      { label: "Performance-informed recommendations" },
    ],
  },
];

export const DIFFERENTIATION = {
  eyebrow: "Why it feels different",
  title: "Built around one video, not around a dashboard.",
  body: "Social media suites are built for teams managing many brands across a dozen networks. Outlly is built for the creator with one video and several places to put it. That is a different shape of problem, so it gets a different shape of tool. Not a better one for everybody.",
  points: [
    { title: "Less repetitive work", body: "The same video, caption and schedule are entered once, not once per platform.", icon: "auto-format" as IconName },
    { title: "AI that assists, not decides", body: "Drafts arrive filled in and editable. Nothing publishes with words you have not read.", icon: "generate-ideas" as IconName },
    { title: "One media library", body: "Your source files live in one place, linked to every post made from them.", icon: "gallery" as IconName },
    { title: "Transparent status", body: "Per-destination state and the real platform error, instead of a single green tick.", icon: "connected" as IconName },
    { title: "A workspace, not a console", body: "Big previews, plain language, and a flow that reads left to right.", icon: "collaboration" as IconName },
  ],
  honest: "If you manage ten brands across Pinterest, Bluesky and a dozen other networks with an approval chain, a full social suite will serve you better today.",
} as const;

export interface PlatformPitch {
  id: Platform;
  name: string;
  format: string;
  blurb: string;
  needs: string;
  /** Short, checkable facts shown as chips. */
  specs: string[];
}

export const PLATFORM_PITCH: PlatformPitch[] = [
  {
    id: "instagram",
    name: "Instagram",
    format: "Reels",
    blurb: "Vertical video with a caption and hashtag set tuned for discovery.",
    needs: "Needs a professional (Business or Creator) Instagram account. You sign in with Instagram; no Facebook Page is needed.",
    specs: ["9:16 vertical", "2,200-char caption", "Up to 30 hashtags"],
  },
  {
    id: "youtube",
    name: "YouTube",
    format: "Shorts",
    blurb: "Title, description and tags drafted separately from the social caption.",
    needs: "Needs a YouTube channel and Google OAuth consent for uploads.",
    specs: ["9:16 vertical", "Up to 3 minutes", "100-char title"],
  },
  {
    id: "x",
    name: "X",
    format: "Posts",
    blurb: "A short hook that reads well on its own, with the video attached.",
    needs: "Needs an X account and a paid Outlly plan.",
    specs: ["Video attached", "280-char post", "Up to 2:20"],
  },
  {
    id: "tiktok",
    name: "TikTok",
    format: "Videos",
    blurb: "Uploaded straight to your profile with the caption and privacy setting you pick.",
    needs: "Needs a TikTok account. Access depends on TikTok's approval of the Outlly app.",
    specs: ["9:16 vertical", "Up to 10 minutes", "2,200-char caption"],
  },
  {
    id: "threads",
    name: "Threads",
    format: "Posts",
    blurb: "A conversational post with the video attached, written to start replies.",
    needs: "Needs a Threads profile. You sign in on Threads itself.",
    specs: ["Video attached", "500-char post", "Up to 5 minutes"],
  },
  {
    id: "facebook",
    name: "Facebook",
    format: "Reels",
    blurb: "Published as a Reel on the Facebook Page you manage, with its own description.",
    needs: "Needs a Facebook Page you manage. You sign in with Facebook and pick the Page.",
    specs: ["9:16 vertical", "Up to 90 seconds", "Pages only"],
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    format: "Video posts",
    blurb: "A native video post that leads with the lesson, for your professional network.",
    needs: `Needs a LinkedIn account. Posts go out from your personal profile. ${LINKEDIN_PAGES_NOTE}`,
    specs: ["Video attached", "3,000-char post", "Up to 10 minutes"],
  },
];

/** Shown under the live list for any platform whose developer app is not switched on yet. */
export const COMING_LATER = "The publishers are built. Each one switches on as soon as its developer app is approved, and we would rather say so here than in a footnote.";

export interface Faq {
  q: string;
  a: string;
}

/**
 * R1352: the size answer names no numbers, so the shipped text (and the help-centre row seeded from it) can never go
 * stale. Every reader gets the live plan's numbers instead: sizeAnswer() in lib/marketing/plan-copy.ts replaces this
 * exact text wherever it is shown. An admin who rewrites the help-centre row keeps their own words.
 */
export const SIZE_FAQ_Q = "Is there a limit on how big my video can be?";
// R1353: "a storage total" was not true of every plan (Free on the auto policy counts monthly uploads, not storage).
export const SIZE_FAQ_A = "Yes. Every plan has a size limit for one file and a limit on how much you can upload, and the pricing section shows each plan's limits. Paid plans raise them.";

/**
 * R1367: three answers that had gone stale are rewritten against the code. Publishing never needed the visitor to
 * own a developer app; Instagram connects through Instagram's own login (lib/social/instagram.ts), so no Facebook
 * Page is involved; X runs through Outlly's own app on paid plans (lib/billing/entitlements.ts), not through "the
 * developer app you connect". The help-centre rows seeded from the old text are moved to these by lib/support/faq.ts.
 */
/** R1374: the R1367 wording of PUBLISH_FAQ_A, kept so lib/support/faq.ts can move saved help-centre rows on. */
export const PUBLISH_FAQ_A_1367 = "It publishes for you, through each platform's official API. You connect an account once by signing in on the platform's own page; after that a post goes out at the time you picked, with your laptop closed. Instagram Reels, YouTube Shorts and X are supported today. Other platforms open as each one approves the Outlly app, and the integrations page shows what is open.";
/** R1469: the R1374 wording of PUBLISH_FAQ_A, kept so lib/support/faq.ts can move saved help-centre rows on. */
export const PUBLISH_FAQ_A_1374 = "It publishes for you, through each platform's official API. You connect an account once by signing in on the platform's own page; after that a post goes out at the time you picked, with your laptop closed. Instagram Reels, YouTube Shorts, X, Threads, Facebook Pages and LinkedIn are supported today. TikTok is built and switches on once TikTok approves the Outlly app, and the integrations page shows what is open.";
/** R1599: the R1469 wording of PUBLISH_FAQ_A, kept so lib/support/faq.ts can move saved help-centre rows on. */
export const PUBLISH_FAQ_A_1469 = "It publishes for you, through each platform's official API. You connect an account once by signing in on the platform's own page; after that a post goes out at the time you picked, with your laptop closed. Instagram Reels, YouTube Shorts, X and LinkedIn are supported today. Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app. TikTok is built and switches on once TikTok approves the Outlly app, and the integrations page shows what is open.";
export const PUBLISH_FAQ_A = `It publishes for you, through each platform's official API. You connect an account once by signing in on the platform's own page; after that a post goes out at the time you picked, with your laptop closed. ${CORE_DESTINATIONS} are supported today. ${TIKTOK_PENDING.replace(/\.$/, "")}, and the integrations page shows what is open.`;
export const INSTAGRAM_FAQ_A = "A professional Instagram account: Business or Creator. Switching is free in Instagram's settings. You connect it by signing in with Instagram, and no Facebook Page is needed. Meta's API does not publish to personal profiles, so a personal account cannot be a destination.";
/** R1425: the wording before text posts, kept so lib/support/faq.ts can move saved help-centre rows on. */
export const X_FAQ_A_1374 = "X is on paid plans, with a monthly number of X posts that the pricing page shows for each plan. You connect by signing in with X. A post to X carries a video of up to 140 seconds or up to 4 photos, and X gives Outlly no post numbers, so X posts show no analytics.";
export const X_FAQ_A = "X is on paid plans, with a monthly number of X posts that the pricing page shows for each plan. You connect by signing in with X. A post to X is text alone, a video of up to 140 seconds or up to 4 photos, and X gives Outlly no post numbers, so X posts show no analytics.";

export const FAQS: Faq[] = [
  // R1367: the definition first, word for word the one in lib/marketing/product.ts, so the home page says what Outlly is in text a crawler can quote.
  { q: PRODUCT_QA[0].q, a: PRODUCT_QA[0].a },
  {
    q: "Can Outlly really publish for me, or does it just remind me to post?",
    a: PUBLISH_FAQ_A,
  },
  {
    q: "What do I need on the Instagram side?",
    a: INSTAGRAM_FAQ_A,
  },
  {
    q: "What about X?",
    a: X_FAQ_A,
  },
  {
    q: "Where do my uploads live?",
    a: "In private object storage tied to your account. Files are served through signed, expiring links, are never listed publicly, and are deleted when you delete the media. We do not use your footage to train anything.",
  },
  { q: SIZE_FAQ_Q, a: SIZE_FAQ_A },
  {
    q: "What happens when one platform fails?",
    a: "Each destination is its own job. The ones that succeeded stay published, the failed one keeps its real error (expired token, rejected media, rate limit) and you can retry only that destination once the cause is fixed.",
  },
  {
    q: "Which analytics can I actually see?",
    a: "Whatever the platform's API returns for a post we published: typically views and basic engagement. Coverage differs per platform and changes when the platforms change their APIs, so numbers are labelled with where they came from and a destination with no data says so rather than showing a zero.",
  },
  {
    q: "Is there an export or a way out?",
    a: "Your source files stay downloadable from the library until you delete them, and posts keep the captions you shipped. A posted video's original moves to Trash a week after it is live everywhere, unless you switch on Keep original videos after posting. Nothing you upload is locked to Outlly.",
  },
];

/**
 * What each plan holds (R1352): no static plan list any more. The pricing cards read the plan rows, and Pip reads them
 * through pricingBrief() in lib/marketing/plan-copy.ts, so neither can disagree with what Admin > Pricing set.
 */
export const PRICING_NOTE = "Outlly is free to use right now. Paid plans are not on sale yet and we have not set their prices. When we do, you will see them here before anything changes for you.";
/** The pricing section's line once a paid plan is on sale (components/marketing/Pricing.tsx), and Pip's too. */
export const PRICING_PAID_NOTE = "Start on Free and upgrade when you need more. Your first payment comes with a 30-day money-back guarantee you claim yourself from Billing, and nothing renews unless you switch auto-renew on in Billing. Invoices land in your inbox the moment you pay.";

export const FINAL_CTA = {
  title: "One video. Every channel. One afternoon back.",
  body: "Start with a single upload and see the whole flow (library, AI drafts, schedule, statuses) before you connect a thing.",
} as const;

export const SOCIALS = [
  { label: "Outlly on X", href: "#", handle: "X" },
  { label: "Outlly on Instagram", href: "#", handle: "Instagram" },
  { label: "Outlly on YouTube", href: "#", handle: "YouTube" },
] as const;

/* Why Outlly (R1180, was 1161): the five strengths straight after the hero, kept short on purpose. Every line is
   checked against what the product does today: nothing is promised that is not built. */
export type UspId = "captions" | "publish" | "calendar" | "analytics" | "pip";
export interface Usp {
  id: UspId;
  title: string;
  body: string;
}
export const USP = {
  eyebrow: "Why creators choose Outlly",
  title: "Your entire creator workflow. One powerful platform.",
  body: "Create, publish, manage and grow your content from one place. No switching between multiple tools.",
  cards: [
    { id: "captions", title: "AI Captions & Subtitles", body: "Turn videos into accurate captions, translate regional languages and create synchronized subtitles faster." },
    { id: "publish", title: "Multi-Platform Publishing", body: "Customize, schedule and publish content across your connected social platforms from one workspace." },
    { id: "calendar", title: "Smart Content Calendar", body: "Plan your content, organize drafts and manage your publishing schedule without losing track." },
    { id: "analytics", title: "Unified Analytics", body: "Track views, reach, engagement and account performance across your connected platforms." },
    { id: "pip", title: "Pip AI Assistant", body: "Get personalized insights, content recommendations and actionable suggestions to improve your workflow." },
  ] as const satisfies readonly Usp[],
  cta: {
    title: "Everything your creator workflow needs. In one place.",
    body: "Spend less time managing tools and more time creating.",
    label: "Explore Outlly",
  },
} as const;
