import { CORE_DESTINATIONS, LINKEDIN_PAGES_NOTE, PUBLISH_NAMES, featureById, type PillarId } from "./product";

/*
 * R1368: the public feature pages (/features/<slug>) and solution pages (/for/<slug>). One distinct search each,
 * written from the checked facts in ./product.ts (a page may say more than a feature summary there, never
 * something it contradicts). Pure data: the page files, the sitemap and /llms.txt read it, nothing here touches the
 * database. tests/round-1368-feature-pages.test.ts pins the writing rules: title 56 characters or fewer (the layout
 * appends " · Outlly"), description 110 to 160, a two or three sentence answer under the h1, enough body text,
 * 3 to 5 questions not asked on any other page, real related paths, and no plan names, prices or plan numbers
 * (those live on the pricing page, read from the live plan rows).
 */

export type PagePoint = { title: string; text: string; href?: string };
export type PageSection = { heading: string; paragraphs?: readonly string[]; points?: readonly PagePoint[] };
export type PageStep = { name: string; text: string };
export type PageQA = { q: string; a: string };

export type ProductPage = {
  kind: "feature" | "solution";
  slug: string;
  /** The <title> without the brand. */
  title: string;
  h1: string;
  /** Short name for breadcrumbs and cards. */
  name: string;
  description: string;
  keywords: readonly string[];
  /** Two or three sentences directly under the h1 that answer the search on their own. */
  answer: string;
  intro: readonly string[];
  sections: readonly PageSection[];
  /** "How it works": only on pages that describe a process (they also get HowTo data). */
  steps?: readonly PageStep[];
  plans: string;
  goodToKnow: readonly string[];
  faq: readonly PageQA[];
  /** Site-relative paths shown as cards: product pages, guides, comparisons, /pricing, /integrations, /about. */
  related: readonly string[];
  /** PRODUCT_FEATURES ids the page describes. */
  features: readonly string[];
  pillar?: PillarId;
  /** ISO date (YYYY-MM-DD). */
  updated: string;
};

const UPDATED = "2026-12-04";
const limitsOf = (id: string) => featureById(id)?.limits ?? [];

export const FEATURES_HUB = {
  path: "/features",
  title: "Outlly features: the full list, by part",
  h1: "Everything Outlly does, in one list",
  description: "Every Outlly feature in one list: AI captions and subtitles, the Shorts clipper, scheduling, publishing, analytics, insights and team tools, with plans.",
  lead: "Each part of Outlly below links to its own page. The table after it lists every feature with what it does, which plans include it and which platforms it works with, followed by the things Outlly does not do.",
} as const;

/** Labels for the site pages a product page may link to that are not product pages, guides or comparisons. */
export const SITE_PAGES: Record<string, { title: string; description: string }> = {
  "/features": { title: "All features", description: "Every Outlly feature in one list, with plans and platforms." },
  "/pricing": { title: "Plans and pricing", description: "What each plan includes and its current limits, from the free plan up." },
  "/integrations": { title: "Integrations", description: "The platforms Outlly publishes to today, what each one needs and how to connect it." },
  "/about": { title: "About Outlly", description: "What Outlly is, who makes it and how it is built." },
};

const CREATION: ProductPage[] = [
  {
    kind: "feature",
    slug: "ai-content-creation",
    pillar: "create",
    title: "AI content creation tools for creators",
    h1: "AI content creation that starts from your video",
    name: "AI content creation",
    description: "How Outlly's AI reads your video to draft captions, hooks, hashtags, subtitles and translations, and how that links to clips, replies and insights.",
    keywords: ["ai content creation tools", "ai tools for content creators", "ai video caption writer", "ai subtitles for short video"],
    answer: "Outlly's AI content creation layer reads still frames and the transcript of a video you upload, works out what it is about, and drafts the caption, a first-line hook, hashtags and timed subtitles. Every draft is a suggestion you edit before anything is saved or posted. The same understanding feeds the clipper, reply suggestions, Content Intelligence and Pip, the assistant.",
    intro: [
      "Most AI writing tools start from an empty prompt box. Outlly starts from the video itself. When you drop a file into Create, still frames are taken from it, the speech is transcribed, and the model looks at both before it writes a word. The draft describes what is actually in your video, not a line that could sit under anything.",
      "This page walks through each part of that AI layer: what it does, what it does not do, and where the deeper pages are.",
    ],
    sections: [
      {
        heading: "What Outlly reads from your video",
        paragraphs: [
          "Outlly works from still frames taken across the video and from its transcript. From those it writes a short note on what it saw and the point the video makes, then drafts the copy from that note. Because it reads frames and the transcript rather than every second of footage, a very brief visual moment can be missed. You see the draft before anything happens, so you can add what it left out.",
          "The transcript is turned into timed lines, which become your subtitles in Caption Studio. The clipper uses the same kind of transcript to find moments in a long video.",
        ],
      },
      {
        heading: "The parts of the AI layer",
        points: [
          { title: "Captions, hooks and hashtags", href: "/features/ai-caption-generator", text: "A caption, a first line meant to make someone stop, and hashtags, drafted for each destination you picked. Instagram, YouTube, X, Threads, Facebook and LinkedIn each get copy shaped to their own fields." },
          { title: "Photo captions with alt text", text: "For an Instagram photo or carousel, Outlly drafts the caption and hashtags and writes alt text for each photo, so people using a screen reader know what the image shows." },
          { title: "Subtitles in Caption Studio", text: "Speech becomes timed subtitle lines. Pick the Bold pop, Boxed or Clean style, change the size and position, and fix any line by hand. On paid plans the subtitles can be burned into the video in your browser tab, which gives you an MP4." },
          { title: "Subtitle translation", text: "Translate the subtitle lines into another language, such as Hindi, Telugu, Tamil, Kannada, Malayalam, Bengali, Marathi or English. Each line keeps its timing. The audio itself is not dubbed." },
          { title: "Voice memory", text: "On higher paid plans, Outlly keeps a short style note from up to eight of your recent published captions and uses it in the next draft. No model is trained on your content, and you can switch it off." },
          { title: "Reply suggestions", href: "/features/social-media-management", text: "On higher paid plans, the comment inbox can draft a reply for you to read, change and send yourself. Nothing is sent automatically." },
          { title: "Pip, the assistant", text: "Ask Pip in plain words about your posts, your numbers, your uploads or your invoices, and it looks the answer up in your own account. Pip reads; it does not post, delete or change anything." },
        ],
      },
      {
        heading: "How the pieces connect",
        paragraphs: [
          "These are not separate tools that happen to share a login. A video you upload to Create gets its copy and subtitles there. A long video can go to the clipper first, which uses the transcript to find moments worth posting; each clip you keep arrives in Create with its subtitles, ready for a caption. After a post is published, its numbers feed Content Intelligence, which shows which formats and topics worked for you, so the next draft starts from evidence instead of a guess.",
          "That loop is why Outlly calls itself a content growth engine rather than a caption tool: create, adapt, publish, measure, then improve the next piece.",
        ],
      },
      {
        heading: "What the AI does not do",
        paragraphs: [
          "Outlly does not generate video, and it does not dub audio. It writes the text that goes with the video you made, cuts and reframes your own footage, and adds subtitles. Its drafts wait for you by default. Agent Autopilot is opt-in and only sends simple, low-risk replies. It makes no promise about reach, and your videos, captions, comments and numbers are not used to train AI models.",
        ],
      },
    ],
    plans: "AI captions, subtitles and translation are on every plan, within each plan's monthly number of AI requests and of videos that get AI captions. Burning subtitles into the video is on paid plans. Voice memory and reply suggestions are on higher paid plans. The pricing page shows the current numbers.",
    goodToKnow: [
      "Burned-in subtitles are not on the free plan; transcription and editing are.",
      "The Outlly interface is in English. Subtitles can be transcribed and translated in other languages.",
      "Translation changes the subtitle text only; the voice in the video stays as it is.",
    ],
    faq: [
      { q: "Does Outlly write captions from the video or from a prompt?", a: "From the video. Outlly reads still frames and the transcript of the file you upload and drafts from what it finds there. You can rewrite the draft completely before saving it." },
      { q: "Can Outlly add subtitles to my video?", a: "Yes. Caption Studio transcribes the speech into timed subtitle lines you can style and edit. Transcription is on every plan within its limits; burning the subtitles into the video file is on paid plans and runs in your browser tab." },
      { q: "Does Outlly generate videos with AI?", a: "No. Outlly works with the video you made: it writes the copy, transcribes and translates subtitles, cuts clips from long videos and reframes them. It does not create new footage." },
      { q: "Which languages can Outlly's subtitles use?", a: "Subtitles can be transcribed and translated in several languages, including English, Hindi, Telugu, Tamil, Kannada, Malayalam, Bengali and Marathi. The Outlly interface itself is in English." },
    ],
    related: ["/features/ai-caption-generator", "/features/ai-shorts-clipper", "/features/content-intelligence", "/guides/ai-captions-hooks-hashtags"],
    features: ["ai-captions", "photo-captions", "caption-studio", "subtitle-translation", "voice-memory", "ai-replies", "pip"],
    updated: UPDATED,
  },
  {
    kind: "feature",
    slug: "ai-caption-generator",
    pillar: "adapt",
    title: "AI caption generator for Reels, Shorts, X and more",
    h1: "AI captions, hooks and hashtags for each platform",
    name: "AI caption generator",
    description: "Outlly drafts captions from your video: an Instagram caption with hashtags, a YouTube title and description and an X post, each within its platform limits.",
    keywords: ["ai caption generator", "ai social media caption generator", "instagram caption generator", "youtube shorts title generator", "hashtag generator for reels"],
    answer: "Outlly's AI caption generator drafts the copy for a video from the video itself: an Instagram caption with hashtags, a YouTube title and description, and an X post, each within that platform's limits. It also writes a first-line hook. You edit every word before it is saved, and nothing is posted until you choose to post it.",
    intro: [
      "A caption tool that only takes a prompt gives you text that could sit under any video. Outlly looks at still frames of your clip and reads its transcript first, so the caption describes what the viewer will actually see and hear. Then it shapes that one idea for each place it goes, because a Reel caption, a YouTube description, an X post and a LinkedIn post are read in different places by people in different moods.",
    ],
    sections: [
      {
        heading: "One video, a version for each platform",
        paragraphs: [
          "Tick the destinations in Create and each one gets its own copy box. Outlly checks each box against that platform's limits, so a caption that is too long is caught while you are still writing, not when the platform rejects the post.",
        ],
        points: [
          { title: "Instagram", text: "A caption of up to 2,200 characters with up to 30 hashtags. Instagram shows only the start of a caption in the feed, so the hook goes in the first line." },
          { title: "YouTube Shorts", text: "A title and a description. The title carries the words a viewer would search for; the description has room for context." },
          { title: "X", text: "A post of up to 280 characters that goes out with the video, which can be up to 140 seconds long. A photo post to X can carry up to 4 photos instead, and X is on paid plans." },
        ],
      },
      {
        heading: "Hooks, hashtags and your own voice",
        points: [
          { title: "Hooks", text: "Outlly drafts an opening line meant to make someone stop and watch. It is a suggestion: keep it, sharpen it or replace it." },
          { title: "Hashtags", text: "Hashtags are drafted from what the video is about, and on Instagram they stay within the 30 the platform allows." },
          { title: "Voice memory", text: "On higher paid plans, Outlly keeps a style note from up to eight of your most recent published captions and drafts the next one in that style. It is a note in the prompt, not a model trained on you, and you can switch it off." },
        ],
      },
      {
        heading: "Photos and carousels",
        paragraphs: [
          "For a photo or a carousel of up to 20 slides, the same generator drafts the caption and hashtags, sized to the shortest limit among the places it goes, and adds alt text for each image. Photos and carousels go to Instagram, Threads, Facebook, LinkedIn and X; Stories go to Instagram only.",
        ],
      },
      {
        heading: "You approve the words",
        paragraphs: [
          "The draft is a starting point. Every field can be edited, and the post is saved only when you save it. If you schedule it, the copy you approved is the copy that goes out; Outlly does not rewrite it later. In a team, a post can also wait for an approval before it is allowed to publish.",
          "You can try the generator without an account: the box near the top of the home page turns one line about your video into three drafts, one each for Instagram, YouTube and X.",
        ],
      },
      {
        heading: "On-screen subtitles are a separate job",
        paragraphs: [
          "This page is about the written copy that goes with a post. Subtitles on the video itself come from Caption Studio, which turns speech into timed lines you can style, translate and burn in, and the AI Shorts Clipper adds them to each clip. Both are covered on the AI content creation and AI Shorts Clipper pages.",
        ],
      },
    ],
    steps: [
      { name: "Upload the video", text: "Open Create and drop in an MP4 or MOV file. It is kept in your media library so it can be reused." },
      { name: "Pick the destinations", text: "Tick Instagram, YouTube, X, Threads, Facebook or LinkedIn. Each destination you pick gets its own copy box." },
      { name: "Let Outlly draft", text: "Outlly reads frames and the transcript, then drafts the caption, the hook and the hashtags for each box." },
      { name: "Edit within the limits", text: "Change anything you like. Outlly checks each box against its platform's limits before you save." },
      { name: "Post or schedule", text: "Publish now or pick a time. The copy you approved is the copy that goes out." },
    ],
    plans: "AI captions are on every plan, within each plan's monthly number of AI requests and of videos that get AI captions. Posting to X is on paid plans, and voice memory is on higher paid plans. The pricing page lists the current numbers.",
    goodToKnow: [
      "The generator reads frames and the transcript, not every second of footage, so check the draft against the video.",
      "Captions are drafted from a video or photos. A text post is your own words, and AI can tighten or rewrite them; text posts go to X, Threads, Facebook and LinkedIn.",
      "Each draft counts toward your plan's monthly AI requests.",
    ],
    faq: [
      { q: "How long can an Instagram caption be in Outlly?", a: "Up to 2,200 characters with up to 30 hashtags, the limits Instagram sets. Outlly checks the caption against them in Create, before you save or schedule the post." },
      { q: "Can Outlly write YouTube Shorts titles and descriptions?", a: "Yes. For YouTube Shorts it drafts a title and a description from the video, separate from the Instagram caption and the X post, and you can edit both before saving." },
      { q: "Can I use AI captions on the free plan?", a: "Yes. The free plan includes AI captions on a small number of videos a month, within its monthly AI requests. Paid plans raise both numbers, and the pricing page shows them." },
      { q: "Will the AI captions sound like me?", a: "They can get closer over time. On higher paid plans, voice memory uses up to eight of your recent published captions as a style note for the next draft. Without it, the draft follows the video and the platform, and you adjust the tone yourself." },
    ],
    related: ["/guides/ai-captions-hooks-hashtags", "/features/ai-content-creation", "/features/multi-platform-publishing", "/guides/repurpose-one-video-for-every-platform"],
    features: ["ai-captions", "platform-versions", "voice-memory", "photo-captions"],
    updated: UPDATED,
  },
];

const PUBLISHING: ProductPage[] = [
  {
    kind: "feature",
    slug: "social-media-scheduler",
    pillar: "publish",
    title: "Social media scheduler for Reels, Shorts, X and more",
    h1: "Schedule Reels, Shorts, X, Threads, Facebook and LinkedIn posts on one calendar",
    name: "Social media scheduler",
    description: "Schedule posts to Instagram, YouTube, X, Threads, Facebook and LinkedIn in your own time zone, move them on a calendar, and get a time from your results.",
    keywords: ["social media scheduler", "schedule instagram reels", "schedule youtube shorts", "schedule x posts with video", "content calendar for creators"],
    answer: "Outlly's scheduler publishes a post at the date and time you pick, in your own time zone, even with your laptop closed. Scheduled posts sit on a calendar with Day, Week, Month and Upcoming views where you can move them, and unscheduled drafts wait in a tray. Once you have six published posts of your own, Outlly can also suggest a time to post.",
    intro: [
      "Scheduling is where many tools start and stop. In Outlly it sits in the middle of the workflow: the video is uploaded once, the copy is drafted and adapted for each destination, and then the post is placed on the calendar. When the time comes, Outlly publishes it through each platform's official API and records the result for each destination separately.",
    ],
    sections: [
      {
        heading: "Pick a time in your own time zone",
        paragraphs: [
          "When you choose Schedule in Create, you set the date and time as they read on your own clock. Outlly stores that moment in UTC, so a post planned for seven in the evening goes out at seven in the evening for you, wherever the server runs. A scheduled post does not depend on your browser: it goes out with the tab closed, and if the server restarts, posts that were waiting are picked up again.",
        ],
      },
      {
        heading: "The calendar",
        points: [
          { title: "Day, Week, Month and Upcoming", text: "Four views of the same plan: Day and Week for the detail, Month for the shape of the whole month, and Upcoming for a plain list of what goes out next." },
          { title: "Moving a post", text: "Drag a post to another slot and a Move dialog opens to confirm the new time, so nothing is moved by accident." },
          { title: "Drafts tray", text: "Posts you have not given a time yet wait in the drafts tray on the calendar page, ready to be scheduled when you decide." },
        ],
      },
      {
        heading: "A posting time from your own posts",
        paragraphs: [
          "Outlly looks at how your own published posts performed and suggests a time in Create's launch panel and in your profile review. It needs at least six published posts. With fewer it gives no suggestion at all, and it never fills the gap with generic typical hours, because the habits of other accounts say little about your audience.",
        ],
      },
      {
        heading: "The bulk planner",
        paragraphs: [
          "For a batch, the bulk planner takes up to ten MP4 or MOV videos and up to ten connected accounts and spreads the posts over the coming days. Each post gets copy shaped for its platform, and you can change every time before saving. Your plan's post limits apply to each post the planner creates, the same as posts you schedule one by one.",
        ],
      },
      {
        heading: "What the scheduler does not do",
        paragraphs: [
          `It schedules text posts to X, Threads, Facebook and LinkedIn; Instagram and YouTube need a photo or a video, so a post there carries one. It schedules only to the destinations Outlly supports: Instagram on a Business or Creator account, YouTube Shorts, X, Threads, a Facebook Page and a LinkedIn profile. Photos and carousels go to all of them except YouTube. X is on paid plans, with a monthly number of X posts.`,
        ],
      },
    ],
    steps: [
      { name: "Upload and review the copy", text: "Drop the video into Create and check the drafted copy for each destination." },
      { name: "Choose Schedule", text: "Pick the date and time in your own time zone, or take the suggested time when Outlly has one for you." },
      { name: "Check the calendar", text: "The post appears on the calendar. Drag it to another slot if plans change; a dialog confirms the move." },
      { name: "Let it publish", text: "At the scheduled minute Outlly publishes to each destination and shows the result for each one." },
    ],
    plans: "Scheduling, the calendar, the suggested time and the bulk planner are on every plan. Each plan has a number of posts per week or month, and X posts are on paid plans with their own monthly number. The pricing page shows the current numbers.",
    goodToKnow: [
      "A suggested time needs at least six of your own published posts.",
      "The bulk planner takes videos only (MP4 or MOV), up to ten at a time.",
      "Instagram scheduling needs a Business or Creator account.",
    ],
    faq: [
      { q: "Do I need to keep my computer on for scheduled posts?", a: "No. Scheduled posts are published by Outlly's servers at the time you set, so your laptop can be closed and the tab shut." },
      { q: "Which time zone does Outlly use when I schedule?", a: "Your own. You pick the date and time as they read on your clock, and Outlly stores that moment so the post does not drift if you or the server are elsewhere." },
      { q: "How does Outlly suggest a time to post?", a: "From your own published posts. Once you have at least six, Outlly suggests a time based on how they performed. Below that it suggests nothing rather than guessing with generic hours." },
      { q: "Can I schedule several videos at once?", a: "Yes. The bulk planner takes up to ten videos and up to ten accounts and spreads the posts over the coming days. You can change each time before saving." },
    ],
    related: ["/guides/schedule-instagram-reels", "/guides/schedule-youtube-shorts", "/guides/schedule-x-posts", "/features/multi-platform-publishing"],
    features: ["scheduling", "best-time", "bulk-planner"],
    updated: "2027-01-01", // R1636: links to the X guide
  },
  {
    kind: "feature",
    slug: "multi-platform-publishing",
    pillar: "publish",
    title: "Post one video to several social platforms at once",
    h1: "Publish one video to Instagram, YouTube, X, Threads, Facebook and LinkedIn",
    name: "Multi-platform publishing",
    description: "Upload once and publish to Instagram, YouTube, X, Threads, Facebook and LinkedIn through official APIs, with copy for each and a status per destination.",
    keywords: ["post to multiple platforms at once", "multi platform publishing", "cross post reels and shorts", "publish video to instagram youtube and x"],
    answer: `Outlly publishes one uploaded video to ${CORE_DESTINATIONS} at the same time, each with its own caption. Every destination posts through that platform's official API and has its own status, and if one fails you retry only that one.`,
    intro: [
      `Posting the same video to several platforms usually means an upload, a caption and an app for each. In Outlly you upload once, tick the destinations, review a version of the copy for each, and publish or schedule. ${PUBLISH_NAMES} are the supported destinations today. TikTok is built and switches on once TikTok approves the Outlly app, and the integrations page shows what is open.`,
    ],
    sections: [
      {
        heading: "What each platform needs",
        points: [
          { title: "Instagram", text: "A professional account, Business or Creator. Meta's API does not publish to personal profiles, and switching is free in Instagram's settings. You connect by signing in with Instagram." },
          { title: "YouTube", text: "A YouTube channel. You sign in with Google and allow uploads to your channel, and the videos go out as Shorts." },
          { title: "X", text: "An X account and a paid Outlly plan. The connection goes through Outlly's own X app, so you do not need a developer account. A post is text alone, a video of up to 140 seconds or up to 4 photos, with text of up to 280 characters." },
        ],
      },
      {
        heading: "Formats",
        paragraphs: [
          "Video in MP4 or MOV goes to Reels, Shorts, X, Threads, Facebook Reels and LinkedIn. A single photo or a carousel of 2 to 20 slides, made from JPEG, PNG or WebP images, goes to Instagram, Threads, Facebook, LinkedIn and X. Outlly sends up to 4 photos in one X post, and Facebook, LinkedIn and X can't mix a video into a post with several photos. Stories are for Instagram only. Text posts go to X, Threads, Facebook and LinkedIn. Instagram and YouTube need a photo or a video. File size and storage depend on your plan.",
        ],
      },
      {
        heading: "Real publishing through official APIs",
        paragraphs: [
          "Outlly uploads the file and creates the post itself, using the publishing API each platform offers. A post is marked published only when the platform confirms it. The tokens that connect your accounts are encrypted at rest and used only by the publishing jobs; they are never sent to your browser.",
        ],
      },
      {
        heading: "A status and a retry for each destination",
        paragraphs: [
          "Each destination is its own job. Say Instagram and YouTube succeed and X refuses the video: the post shows as partly published, the two that worked stay up, X shows the platform's own error, and you retry X alone. Network errors, rate limits and platform outages are retried automatically, up to three attempts, and duplicate guards stop a retry from posting the same video twice.",
          "A post moves through plain states you can see: draft, scheduled, publishing, published, partly published or failed.",
        ],
      },
      {
        heading: "Where publishing fits",
        paragraphs: [
          "Publishing is one stage of a longer loop. Before it, the caption generator writes the copy for each platform and the clipper can cut a long video into shorts. After it, analytics collects the numbers for each post, and Content Intelligence turns them into what to make next.",
        ],
      },
    ],
    steps: [
      { name: "Connect your accounts", text: "Open Connected accounts and sign in to Instagram, YouTube and, on a paid plan, X." },
      { name: "Upload once", text: "Drop the video, or Instagram photos, into Create." },
      { name: "Tick the destinations", text: "Choose where it goes. Each destination gets its own copy, checked against that platform's limits." },
      { name: "Publish or schedule", text: "Post straight away or pick a time on the calendar." },
      { name: "Check each result", text: "Each destination shows its own status. Retry only the one that failed." },
    ],
    plans: "Publishing to Instagram, YouTube, Threads, Facebook and LinkedIn is on every plan, within its post limits; the free plan connects any three of them at a time. X is on paid plans, with a monthly number of X posts. The pricing page shows the current numbers.",
    goodToKnow: [
      "Automatic retries stop after three attempts; after that you start the retry yourself.",
      "Personal Instagram accounts cannot be published to through Meta's API.",
      "X is not on the free plan.",
      LINKEDIN_PAGES_NOTE,
    ],
    faq: [
      { q: "Can I post the same video to Reels, Shorts, X, Threads, Facebook and LinkedIn in one go?", a: "Yes. Upload it once in Create, tick the destinations you want and publish or schedule. Each destination gets its own copy and reports its own result." },
      { q: "How do I submit my video to multiple sites?", a: "Upload it once in Outlly, tick the sites you want and press publish, or pick a time. Outlly sends the same file to Instagram, YouTube, X, Threads, Facebook and LinkedIn, so you do not upload it again on each site. X needs a paid plan." },
      { q: "What happens if one platform rejects my post?", a: "The others stay published. The destination that failed shows the platform's own error in plain words, and you retry just that one once the problem is fixed." },
      { q: "Can I publish photos and carousels with Outlly?", a: "Yes. A single photo or a carousel of 2 to 20 slides goes to Instagram, Threads, Facebook, LinkedIn and X, all from one post. Outlly sends up to 4 photos in one X post, and Facebook, LinkedIn and X can't mix a video into a post with several photos. Stories are for Instagram only, and YouTube takes video." },
      { q: "Do I need an X developer account to post to X?", a: "No. X connects through Outlly's own app when you sign in with X. Posting to X is on paid plans, with a monthly number of X posts." },
    ],
    related: ["/integrations", "/guides/post-to-instagram-youtube-x-at-once", "/guides/schedule-x-posts", "/features/social-media-scheduler"],
    features: ["publishing", "platform-versions", "formats", "text-posts", "status-retry"],
    updated: "2027-01-01", // R1635: one more question
  },
  {
    kind: "feature",
    slug: "ai-shorts-clipper",
    pillar: "clipper",
    title: "AI Shorts Clipper: long videos into short clips",
    h1: "Turn long videos into short clips with AI",
    name: "AI Shorts Clipper",
    description: "Upload a long video and Outlly finds up to 12 moments with a reason for each. Trim, reframe to vertical, edit subtitles, then download or publish the clip.",
    keywords: ["turn long videos into shorts", "ai video clipper", "podcast to shorts", "long video to short clips ai", "reframe video to vertical"],
    answer: "The AI Shorts Clipper takes a video you upload, from 20 seconds to 2 hours long, transcribes it and proposes up to 12 moments, each with the reason it was picked. You approve, trim and reframe each clip, edit its subtitles and preview it. Then you download it or send it to Create to publish to Instagram Reels, YouTube Shorts or X.",
    intro: [
      "A podcast, a talk or a stream usually holds a few moments that work on their own as a short. Finding them by scrubbing through an hour of footage is the slow part. The clipper does that first pass, explains each pick, and leaves every decision to you.",
    ],
    sections: [
      {
        heading: "How the moments are found",
        paragraphs: [
          "Outlly transcribes the video, then looks for stretches that work as a short: a strong opening line, a point that makes sense without the rest of the video, a length that suits a short, enough said in that time, and a personal angle. An AI model ranks the candidates when it is available; otherwise rule-based detection does the ranking, and the clipper tells you which of the two picked the moments. Each moment comes with the reason it was chosen, so you can judge it in seconds.",
        ],
      },
      {
        heading: "Shaping each clip",
        points: [
          { title: "Trim", text: "Move the start and the end. A clip runs from 8 to 90 seconds." },
          { title: "Reframe", text: "Choose 9:16, 1:1 or 16:9. The framing can follow faces automatically, crop to a fixed area, sit on a blurred background, or split the frame in two. Face following tracks faces; it does not know who is speaking." },
          { title: "Subtitles", text: "Each clip carries subtitles from the transcript. Fix any line and pick a caption style before you export." },
          { title: "Preview", text: "Play the clip in the editor before you export it, so what you download is what you saw." },
        ],
      },
      {
        heading: "Two ways to get the finished clips",
        points: [
          { title: "In your browser tab, on every plan", text: "The clip is made on your own computer. This works for source videos up to 40 minutes long, and the tab needs to stay open until the export finishes." },
          { title: "On Outlly's servers, on paid plans", text: "Ready-to-post clips are made on Outlly's servers, so you can close the tab. Paid plans include a monthly allowance of source video minutes for this, and the pricing page shows each allowance." },
        ],
        paragraphs: [
          "If the servers that make clips are paused, the clipper says so on the page instead of leaving a job waiting without a word.",
        ],
      },
      {
        heading: "From clip to post",
        paragraphs: [
          "Download the clip as a file, or send it to Create. There it gets copy drafted for each destination and can be published or scheduled to any supported destination like any other video. Once it is live, its numbers show up in analytics with the rest of your posts, on the platforms that report them.",
        ],
      },
      {
        heading: "What the clipper does not do",
        paragraphs: [
          "It works from a file you upload, up to 2 GB, and does not import from a link. It does not score how far a clip will travel; it explains why each moment was picked. It does not create new footage. And it runs up to two clipping jobs at a time for each account.",
        ],
      },
    ],
    steps: [
      { name: "Upload the long video", text: "Drop in a file from 20 seconds to 2 hours long, up to 2 GB." },
      { name: "Let Outlly find the moments", text: "It transcribes the video and proposes up to 12 moments, each with its reason." },
      { name: "Approve and trim", text: "Keep the moments you like and set the start and end of each, from 8 to 90 seconds." },
      { name: "Reframe and edit the subtitles", text: "Pick the shape and the framing, then fix any subtitle line." },
      { name: "Preview and export", text: "Play the clip, then export it in your browser or, on a paid plan, on Outlly's servers." },
      { name: "Download or publish", text: "Save the file, or send the clip to Create to post it." },
    ],
    plans: "Finding moments, editing and exporting from your browser tab are on every plan. Clips made on Outlly's servers are on paid plans, with a monthly allowance of source video minutes. The pricing page shows each plan's allowance.",
    goodToKnow: limitsOf("clipper"),
    faq: [
      { q: "How long can the source video be?", a: "From 20 seconds to 2 hours, as a file of up to 2 GB. Exporting in your browser tab works for videos up to 40 minutes; for a longer video, clips made on Outlly's servers on a paid plan are the way to export." },
      { q: "Can I paste a YouTube link instead of uploading a file?", a: "No. The clipper works from a file you upload. Download your own video first, then upload it to Outlly." },
      { q: "Does the clipper add subtitles to each clip?", a: "Yes. Each clip carries subtitles from the transcript, and you can edit any line and choose a style before exporting." },
      { q: "Does Outlly predict which clip will go viral?", a: "No. It explains why each moment was picked, such as a strong opening or a point that stands on its own, and it makes no prediction about views." },
    ],
    related: ["/features/ai-content-creation", "/features/multi-platform-publishing", "/compare/outlly-vs-opusclip", "/guides/repurpose-one-video-for-every-platform"],
    features: ["clipper"],
    updated: UPDATED,
  },
];

const MEASURING: ProductPage[] = [
  {
    kind: "feature",
    slug: "social-media-analytics",
    pillar: "analytics",
    title: "Social media analytics for Reels, Shorts and more",
    h1: "Analytics for the posts you publish with Outlly",
    name: "Social media analytics",
    description: "See views, likes, comments, shares and saves for the Reels, Shorts, Facebook and Threads posts you publish through Outlly, per post, with exports.",
    keywords: ["social media analytics for creators", "reels analytics", "youtube shorts analytics", "instagram and youtube analytics in one place"],
    answer: "Outlly's analytics show how the posts you published through Outlly performed: views, likes, comments, shares and saves where the platform reports them, per post, per platform and per account. A new post's numbers refresh about every 30 minutes for two days, then every six hours. X gives Outlly no post numbers, so X posts show no analytics.",
    intro: [
      "Analytics in Outlly are tied to the posts you made with it. Because Outlly published the post, it knows which video, which caption and which time went with each number. That link is what makes the comparisons here, and the recommendations in Content Intelligence, possible.",
    ],
    sections: [
      {
        heading: "What is measured on each platform",
        points: [
          { title: "Instagram", text: "Likes and comments, plus views, shares and saves where Instagram returns them for your account." },
          { title: "YouTube", text: "Views, likes, comments and shares for each Short." },
          { title: "X", text: "Nothing. X gives Outlly no post numbers, so X posts appear without analytics. Their comments can still be read and answered in the inbox." },
        ],
        paragraphs: [
          "When a platform does not return a number, Outlly shows it as unavailable, never as zero, so a missing figure is never mistaken for a post that did badly.",
        ],
      },
      {
        heading: "How often the numbers refresh",
        paragraphs: [
          "A new post is checked about every 30 minutes for its first two days, when most of the movement happens, and every six hours after that. Posts from roughly the last 45 days are kept current this way. When you want the latest figures straight away, the Refresh Data button asks the platforms again.",
        ],
      },
      {
        heading: "History, comparisons and standouts",
        points: [
          { title: "History", text: "How far back your analytics go depends on your plan, and higher plans keep a longer history. The pricing page lists the history for each plan." },
          { title: "Compare", text: "The compare view puts results side by side, so you can see which post or platform did more with the same kind of video." },
          { title: "Standouts", text: "Standouts picks out the posts that did well for you, so you can look at what they share." },
          { title: "Per account", text: "Open one connected account to see its own posts and totals, apart from the rest." },
        ],
      },
      {
        heading: "Exports and client reports",
        paragraphs: [
          "On higher paid plans you can download your analytics as a CSV file to work with in a spreadsheet, and create a PDF report of an account's results to send to a client. Both cover the platforms that report numbers to Outlly: Instagram, YouTube, Facebook and Threads.",
        ],
      },
      {
        heading: "What these analytics do not cover",
        paragraphs: [
          "The post analytics cover the posts you published through Outlly. They report what happened; they do not forecast what will happen next. For estimates built from your own history, and for patterns across formats and topics, see Content Intelligence.",
        ],
      },
    ],
    plans: "Analytics are on every plan, and how far back the history goes depends on the plan. CSV export and client PDF reports are on higher paid plans.",
    goodToKnow: limitsOf("analytics"),
    faq: [
      { q: "Does Outlly show analytics for X posts?", a: "No. X gives Outlly no post numbers through its API, so X posts show no views or likes in Outlly. Instagram, YouTube, Facebook and Threads posts are measured; LinkedIn returns no post numbers to Outlly yet." },
      { q: "How fresh are the numbers in Outlly's analytics?", a: "A new post is refreshed about every 30 minutes for two days, then every six hours. The Refresh Data button fetches the latest figures whenever you ask." },
      { q: "Can I export my analytics?", a: "Yes, on higher paid plans: a CSV file of your analytics, and a PDF report of an account's results to send to a client." },
      { q: "Why does a number say unavailable instead of zero?", a: "Because the platform did not return it. Outlly shows a missing number as unavailable so it is never confused with a post that got no views or likes." },
    ],
    related: ["/guides/track-reels-shorts-analytics", "/features/content-intelligence", "/compare/outlly-vs-metricool", "/pricing"],
    features: ["analytics", "short-links", "csv-export", "client-reports"],
    updated: UPDATED,
  },
  {
    kind: "feature",
    slug: "content-intelligence",
    pillar: "intelligence",
    title: "AI content performance insights from your own posts",
    h1: "Content Intelligence: learn from your own results",
    name: "Content Intelligence",
    description: "Content Intelligence shows which posts, formats, platforms and topics worked for you, with numbers calculated from your posts and AI that only explains them.",
    keywords: ["ai content performance insights", "content intelligence", "what content to post next", "learn from previous posts", "personal content insights"],
    answer: "Content Intelligence is Outlly's view of what is working, calculated from your own published posts: growth, your strongest content, performance by format and platform, topics, a weekly report and what to make next. The numbers are calculated, not generated; AI only rewrites the explanation in plain words. Outlly Personal Intelligence, on higher paid plans, adds your own baselines, an estimate for a draft before you post it, and recommendations made for you.",
    intro: [
      "General advice about posting tells you what worked for someone else. Content Intelligence looks only at your posts and their measured results on Instagram, YouTube, Facebook and Threads, so every observation is about your own audience. When there is not enough evidence, it says so instead of inventing a pattern.",
    ],
    sections: [
      {
        heading: "What every account gets",
        points: [
          { title: "Growth overview", text: "How your results are moving over time across the accounts you connected." },
          { title: "Your strongest content", text: "The posts that did most for you, gathered in one place so you can see what they have in common." },
          { title: "Formats and platforms", text: "How your Reels, Shorts, photos and carousels compare, and how the same kind of post does on Instagram against YouTube." },
          { title: "Topics", text: "Which subjects your audience responds to, grouped from your own posts." },
          { title: "Weekly report and what to make next", text: "A weekly summary, and suggestions for your next posts worked out from the same numbers." },
        ],
      },
      {
        heading: "What higher paid plans add",
        points: [
          { title: "Your baselines", text: "What normal looks like for you on each platform, so a post is judged against your own usual results rather than someone else's." },
          { title: "An estimate for a draft", text: "Before you post, an estimate of how a draft may do against your baseline, with a confidence level." },
          { title: "Made for you", text: "Recommendations specific to your account and its history." },
          { title: "AI wording", text: "The recommendations explained in plain sentences. The figures underneath stay the calculated ones." },
        ],
      },
      {
        heading: "What it needs before it can say anything",
        paragraphs: [
          "Content Intelligence works from published posts with measured results. A group with fewer than three posts shows a not-enough-posts message rather than a conclusion drawn from one or two. X and LinkedIn posts come back with no numbers, so the insights come from Instagram, YouTube, Facebook and Threads. A new account sees more with every post it publishes.",
        ],
      },
      {
        heading: "Calculated numbers, AI explanations",
        paragraphs: [
          "Every figure is computed from your posts by fixed rules. AI is used only to put a result into words, so the same posts give the same numbers whether AI wording is on or off. Estimates come with a confidence level, and none of them promises reach, engagement or growth.",
        ],
      },
      {
        heading: "Consent and your data",
        paragraphs: [
          "Your insights are built from your own account. Separately, you can opt in to the Help improve Outlly AI setting, which shares pseudonymous, aggregated signals about content and performance to improve Outlly's recommendations; it uses counts and flags, never your captions. It stays off unless you switch it on, and you can withdraw at any time.",
        ],
      },
    ],
    plans: "The general Content Intelligence view is on every plan. AI wording of the recommendations and Outlly Personal Intelligence are on higher paid plans.",
    goodToKnow: [...limitsOf("intelligence"), ...limitsOf("personal-intelligence")],
    faq: [
      { q: "How many posts does Content Intelligence need?", a: "It needs published posts with measured results. Any group with fewer than three posts says there are not enough posts yet instead of drawing a conclusion." },
      { q: "Are the Content Intelligence numbers written by AI?", a: "No. They are calculated from your posts by fixed rules. AI only rewrites the explanation in plain words, and that wording is on higher paid plans." },
      { q: "Can Outlly estimate how a post will perform?", a: "On higher paid plans, Outlly Personal Intelligence gives an estimate for a draft against your own baseline, with a confidence level. It is an estimate from your history, not a promise of reach or engagement." },
      { q: "Is my data shared to improve Outlly's AI?", a: "Only if you opt in. The Help improve Outlly AI setting shares pseudonymous, aggregated signals, and you can withdraw at any time." },
    ],
    related: ["/features/social-media-analytics", "/features/ai-content-creation", "/guides/track-reels-shorts-analytics", "/pricing"],
    features: ["intelligence", "personal-intelligence"],
    updated: UPDATED,
  },
  {
    kind: "feature",
    slug: "social-media-management",
    pillar: "workflow",
    title: "Social media management for creators and teams",
    h1: "Manage content, comments and approvals in one place",
    name: "Social media management",
    description: "Outlly brings the calendar, a comment inbox, a media library, team roles, approvals and client review links into one workflow from draft to measured post.",
    keywords: ["social media management platform", "social media management for small teams", "content approval workflow", "comment inbox for instagram and youtube"],
    answer: "Outlly's management tools keep one piece of content in one place from draft to measured result: a media library for every upload, a comment inbox, team seats with editor and manager roles, an approval step and review links for clients. They sit on the same workflow as creation and publishing: Create, Analyse, Adapt, Review, Approve, Publish, Measure, Improve.",
    intro: [
      "Managing social media for a creator or a small team is mostly about not losing track: which file is the final one, who has seen the caption, which comment still needs an answer. Outlly keeps those next to the post itself, instead of across a drive, a chat thread and three apps.",
    ],
    sections: [
      {
        heading: "Comment inbox",
        paragraphs: [
          "Comments on your Instagram, YouTube, X and Threads posts arrive in one inbox, where you read and answer them. On higher paid plans Outlly can draft a reply for you to change and send. Drafts wait for you unless you turn on Agent Autopilot, which only sends simple, low-risk replies. The free plan has a weekly number of replies.",
        ],
      },
      {
        heading: "Media library",
        paragraphs: [
          "Every finished upload is stored once in private storage and listed in the media library. Search it by file name, filter to videos or photos, see how many posts used a file, and start a new post from it without uploading it a second time. Your source files stay downloadable until you delete them, and posted videos keep their originals too if you switch on Keep original videos after posting, so the library also works as the record of what you made.",
          "On plans with the shared media library, the whole team works from the same library. Each file shows who uploaded it, anyone can narrow the list to their own uploads, and a file can be filed under one workspace or left shared with all of them.",
        ],
      },
      {
        heading: "Workspaces for each client or brand",
        paragraphs: [
          "A workspace is one client or brand with its connected accounts. On plans with workspaces, a switcher at the top of the studio moves the whole studio into one of them: the calendar, the posts, the inbox and the analytics then show that workspace's accounts only, and switching back shows all of them again.",
          "Workspaces sit inside one Outlly account. Billing, the connected accounts and the team stay with the owner, and a team member who is limited to certain accounts can only open a workspace that holds one of them.",
        ],
      },
      {
        heading: "Team roles, approvals and review links",
        points: [
          { title: "Roles", text: "On plans with team seats, invite people as an editor, who uploads and drafts, or a manager, who can also publish and schedule. The owner keeps billing, the connected accounts and the team." },
          { title: "Approvals", text: "Mark a post as needing approval and it will not publish, now or on its schedule, until the owner or a manager approves it. It is a single approval step." },
          { title: "Review links", text: "Send a client or a collaborator a link to one post. They approve it or ask for changes without an Outlly account." },
        ],
      },
      {
        heading: "The journey, stage by stage",
        points: [
          { title: "Create", href: "/features/ai-content-creation", text: "Upload a video and let AI draft the caption, the hook, the hashtags and the subtitles." },
          { title: "Analyse", href: "/features/ai-shorts-clipper", text: "Outlly reads the frames and the transcript; for a long video, the clipper finds the moments worth posting." },
          { title: "Adapt", href: "/features/ai-caption-generator", text: "Each destination gets its own copy within its own limits." },
          { title: "Review", href: "/for/agencies", text: "A teammate or a client reads the post, in Outlly or through a review link." },
          { title: "Approve", href: "/pricing", text: "The owner or a manager approves it, on the plans that include approvals." },
          { title: "Publish", href: "/features/multi-platform-publishing", text: "Post now or on a schedule to each supported destination, with a status for each." },
          { title: "Measure", href: "/features/social-media-analytics", text: "Views and engagement are collected for each post where the platform reports them." },
          { title: "Improve", href: "/features/content-intelligence", text: "Content Intelligence turns those results into what to make next." },
        ],
      },
      {
        heading: "On your phone",
        paragraphs: [
          "Outlly runs in the browser and can be installed to your phone's home screen. Installed on Android, it also appears in the share menu, so a video can go from your gallery straight into Outlly.",
        ],
      },
      {
        heading: "Where it stops",
        paragraphs: [
          "Outlly suits creators and small teams. Approval is one step rather than a chain of reviewers, and the team works inside the owner's Outlly account. A workspace groups one brand's accounts inside that account. It is not a separate account with its own billing, team or branding.",
        ],
      },
    ],
    plans: "The inbox and the media library are on every plan, and the free plan has a weekly number of replies. Keyword auto-replies on Instagram comments are on every paid plan. Team seats, workspaces and the shared media library are on the plans that include them, as the pricing page shows. Approvals, review links and reply suggestions are on higher paid plans.",
    goodToKnow: [
      "Reading comments on X depends on what X's API allows.",
      "A review link works for seven days and takes one decision.",
      "Media files are served through signed links that expire and are never listed publicly.",
    ],
    faq: [
      { q: "Can a client approve a post without an Outlly account?", a: "Yes, on higher paid plans. Send a review link for the post; the client opens it and approves it or asks for changes. The link lasts seven days and takes one decision." },
      { q: "What can an editor do compared with a manager?", a: "An editor uploads and drafts but cannot approve or publish. A manager can do the same and also publish and schedule. The owner keeps billing, the connected accounts and the team." },
      { q: "Does Outlly reply to comments automatically?", a: "Only when you set it up. On paid plans, keyword auto-replies answer an Instagram comment that uses a word you chose, in public and with a private message. Reply suggestions, on higher paid plans, are drafts you read, change and send yourself." },
      { q: "Can I reuse a video for another post?", a: "Yes. Every finished upload stays in your media library and can be used again without uploading it a second time." },
      { q: "Can I keep each client's accounts apart?", a: "Yes, on plans with workspaces. Group a client's connected accounts into a workspace and switch the studio into it. The calendar, the posts, the inbox and the analytics then show that client's accounts only." },
    ],
    related: ["/for/agencies", "/guides/reply-to-comments-one-inbox", "/features/social-media-scheduler", "/compare/outlly-vs-hootsuite"],
    features: ["inbox", "ai-replies", "keyword-replies", "link-in-bio", "media-library", "shared-library", "team", "workspaces", "approvals", "review-links", "install", "api"],
    updated: UPDATED,
  },
];

export const FEATURE_PAGES: readonly ProductPage[] = [...CREATION, ...PUBLISHING, ...MEASURING];

export const SOLUTION_PAGES: readonly ProductPage[] = [
  {
    kind: "solution",
    slug: "creators",
    title: "Outlly for creators: caption, clip, post and learn",
    h1: "Outlly for creators who post short video",
    name: "For creators",
    description: "How creators use Outlly to caption videos with AI, cut clips from long recordings, post to several platforms at once, and learn from their own results.",
    keywords: ["content tools for creators", "creator tools for reels and shorts", "tools for youtube shorts creators", "instagram creator tools"],
    answer: `Outlly is built for creators who post short video on more than one platform. It drafts the caption from the video, cuts clips from long recordings, publishes to ${CORE_DESTINATIONS} from one upload, and shows what worked so the next video starts from evidence. The free plan connects any three platforms except X; X and server-made clips are on paid plans.`,
    intro: [
      "A creator's week is mostly the same few jobs repeated: write the words, get the video out on each platform, keep a rhythm, and work out what to make next. Outlly is one place for all of them, so the time goes into the video rather than the admin around it.",
    ],
    sections: [
      {
        heading: "The jobs a creator has, and what does each one",
        points: [
          { title: "Write captions without a blank page", href: "/features/ai-caption-generator", text: "Outlly reads your video and drafts the caption, the hook and the hashtags for Instagram, a title and description for YouTube, and an X post. You edit them, and voice memory on higher paid plans brings the drafts closer to how you write." },
          { title: "Get more posts out of one recording", href: "/features/ai-shorts-clipper", text: "Drop in a podcast, a stream or a talk, and the clipper proposes the moments worth posting with a reason for each. Trim, reframe to vertical, fix the subtitles and send the clip to publishing." },
          { title: "Post on a rhythm from one place", href: "/features/social-media-scheduler", text: "Upload once, publish to each platform with its own copy, or place the posts on a calendar. Once you have enough posts, Outlly suggests a time from your own results." },
          { title: "Know what to make next", href: "/features/content-intelligence", text: "Analytics show views and engagement for each post on Instagram, YouTube, Facebook and Threads, and Content Intelligence turns them into formats, topics and ideas that worked for you." },
        ],
      },
      {
        heading: "Which plan features matter to a creator",
        paragraphs: [
          "Most of the workflow is on the free plan within its limits: AI captions on a few videos a month, publishing to any three platforms except X, the calendar, analytics, and the clipper with export from your browser tab. Paid plans add X, subtitles burned into the video, clips made on Outlly's servers and higher limits across the board. Higher paid plans add voice memory, reply suggestions and Outlly Personal Intelligence. The pricing page has the numbers for each plan.",
        ],
      },
      {
        heading: "Working from your phone",
        paragraphs: [
          "Outlly runs in the browser and can be installed to the home screen. On Android it then shows up in the share menu, so a video you just filmed can go into Outlly without hunting for the file on a laptop.",
        ],
      },
      {
        heading: "What Outlly does not do for creators",
        paragraphs: [
          `It does not make the video for you, and it does not promise followers or reach; its estimates are built from your own history. It publishes to ${PUBLISH_NAMES} today, with TikTok waiting on TikTok's approval, and Instagram needs a Business or Creator account, which is free to switch to. The clipper needs the video file itself, not a link.`,
        ],
      },
    ],
    plans: "The free plan covers publishing to any three platforms except X, AI captions on a few videos a month and the clipper with browser export. Paid plans add X, burned-in subtitles and server-made clips; higher paid plans add voice memory and Personal Intelligence.",
    goodToKnow: [
      "Suggested posting times and Content Intelligence need a few published posts before they have anything to say.",
      "Instagram connects only as a Business or Creator account.",
      "Clips exported in the browser need the tab open until they finish.",
    ],
    faq: [
      { q: "Is Outlly useful for a creator who is just starting?", a: "Yes. The free plan covers captions, publishing to any three platforms except X and the clipper with browser export. Some parts, such as the suggested posting time and Content Intelligence, need a few published posts before they can say anything about you." },
      { q: "Can I use Outlly from my phone?", a: "Yes. Outlly runs in the browser and can be installed to the home screen. Installed on Android, it appears in the share menu, so a video can be sent from the phone straight into Outlly." },
      { q: "Do I need a paid plan to post to X?", a: "Yes. X is on paid plans, with a monthly number of X posts. The free plan publishes to any three of Instagram, YouTube, Threads, Facebook and LinkedIn." },
    ],
    related: ["/features/ai-shorts-clipper", "/features/ai-caption-generator", "/guides/repurpose-one-video-for-every-platform", "/pricing"],
    features: ["ai-captions", "clipper", "publishing", "scheduling", "intelligence", "install"],
    updated: UPDATED,
  },
  {
    kind: "solution",
    slug: "agencies",
    title: "Outlly for agencies and social media managers",
    h1: "Outlly for small agencies and social media managers",
    name: "For agencies",
    description: "Team seats, editor and manager roles, an approval step, client review links and PDF reports: how small agencies run client content in Outlly.",
    keywords: ["social media management for agencies", "agency social media tool", "client approval for social posts", "social media manager tools"],
    answer: "Outlly suits small agencies and freelance social media managers who run a handful of brands on Instagram, YouTube, X, Threads, Facebook and LinkedIn. Higher paid plans add team seats with editor and manager roles, an approval step before a post can publish, review links a client opens without an account, and client PDF reports. It is built for small teams with one approval step, and it does not offer white-label branding.",
    intro: [
      "Running social media for clients multiplies every job by the number of clients: more captions, more calendars, more sign-offs, more reports. Outlly keeps each client's posts, approvals and results in one place, so the team spends less time chasing files and more time on the work itself.",
    ],
    sections: [
      {
        heading: "The jobs an agency has, and what does each one",
        points: [
          { title: "Produce content for several brands", href: "/features/ai-caption-generator", text: "Each brand is a connected account. One upload can go to several of them, with copy drafted and shaped for each platform, and the bulk planner spreads up to ten videos across up to ten accounts." },
          { title: "Keep each client apart", href: "/features/social-media-management", text: "Group a client's connected accounts into a workspace. On plans with workspaces, switching into one shows that client's calendar, posts, inbox and analytics only, and with the shared media library a file can be filed under that client." },
          { title: "Get the client's sign-off", href: "/features/social-media-management", text: "Editors draft, a manager or the owner approves, and a review link lets the client approve or ask for changes without an Outlly account. A post marked for approval cannot publish until it is approved." },
          { title: "Keep every calendar full", href: "/features/social-media-scheduler", text: "Schedule in your own time zone on a calendar with Day, Week, Month and Upcoming views, and move posts when the client changes their mind." },
          { title: "Report the results", href: "/features/social-media-analytics", text: "Analytics per account for Instagram, YouTube, Facebook and Threads, a CSV export, and a PDF report of an account's results to send to the client." },
        ],
      },
      {
        heading: "Which plan features matter to an agency",
        paragraphs: [
          "Team seats, approvals, review links and client PDF reports are on higher paid plans, and the number of seats and connected accounts depends on the plan. Reply suggestions in the comment inbox are there too, which helps when one person answers for several brands. Workspaces and the shared media library are on the plans that list them. The pricing page shows which plan includes each feature and how many accounts it covers.",
        ],
      },
      {
        heading: "Roles inside the team",
        paragraphs: [
          "An editor uploads and drafts, and can send a review link, but cannot approve or publish. A manager can also publish and schedule. The owner keeps billing, the connected client accounts and the team list, so control of a client's account never passes to someone by accident.",
        ],
      },
      {
        heading: "Where Outlly is not the right fit",
        paragraphs: [
          `Outlly suits small teams. Approval is one step, not a chain of reviewers. A workspace groups one client's accounts inside your Outlly account. It is not a separate account with its own billing or team, and there is no white-label branding. Publishing covers ${PUBLISH_NAMES}, with TikTok waiting on TikTok's approval, so a client who needs another network today needs another tool for that one. LinkedIn posts go to a personal profile. ${LINKEDIN_PAGES_NOTE} X and LinkedIn return no post numbers, so client reports cover Instagram, YouTube, Facebook and Threads.`,
        ],
      },
    ],
    plans: "Team seats, approvals, review links, client PDF reports and CSV export are on higher paid plans. Workspaces and the shared media library are on the plans that list them. The number of seats and connected accounts depends on the plan, as the pricing page shows.",
    goodToKnow: [
      "Approval is a single step by the owner or a manager.",
      "Client reports and exports cover Instagram, YouTube, Facebook and Threads; X and LinkedIn return no numbers.",
      "Outlly does not offer white-label branding.",
    ],
    faq: [
      { q: "How many people can work in one Outlly account?", a: "It depends on the plan. Team seats are on the plans that include them, and higher paid plans include more. The pricing page lists the seats for each plan." },
      { q: "Does Outlly offer white-label reports or review pages?", a: "No. Client PDF reports and review links are on higher paid plans, but Outlly does not offer white-label branding." },
      { q: "Can an editor publish without an approval?", a: "No. Editors upload and draft but cannot publish or approve. When a post is marked as needing approval, it waits for the owner or a manager." },
      { q: "Does Outlly suit a large agency with several layers of sign-off?", a: "It is built for small teams. Approval is a single step by the owner or a manager and seats are limited by plan, so a large team with multi-level sign-off may outgrow it." },
    ],
    related: ["/features/social-media-management", "/features/social-media-analytics", "/compare/outlly-vs-hootsuite", "/pricing"],
    features: ["team", "workspaces", "shared-library", "approvals", "review-links", "client-reports", "csv-export", "bulk-planner", "api"],
    updated: UPDATED,
  },
  {
    kind: "solution",
    slug: "small-business",
    title: "Outlly for small businesses: steady social content",
    h1: "Social media content for small businesses",
    name: "For small businesses",
    description: "How small businesses use Outlly to keep a steady posting rhythm on several platforms, answer comments in one inbox and see which posts worked.",
    keywords: ["social media tool for small business", "content management for small businesses", "schedule instagram posts for business", "small business social media planner"],
    answer: `Outlly helps a small business post regularly without a social media team. You upload a video or Instagram photos once, AI drafts the copy for each platform, the calendar keeps a steady rhythm, comments arrive in one inbox, and analytics show which posts drew a response. It publishes to ${PUBLISH_NAMES}.`,
    intro: [
      "For most small businesses, social media is one job among twenty, done in the gaps of the day. The hard part is rarely knowing what to post; it is keeping it going. Outlly is meant to make a week of posts one short sitting rather than a daily chore.",
    ],
    sections: [
      {
        heading: "The jobs a small business has, and what does each one",
        points: [
          { title: "Post regularly with little time", href: "/features/social-media-scheduler", text: "Plan a batch in one sitting: the bulk planner spreads up to ten videos over the coming days, and every post goes out at its time with the laptop closed." },
          { title: "Show products in photos and video", href: "/features/multi-platform-publishing", text: "Post a Reel, a Short or an X video, or on Instagram a single photo, a carousel of up to 20 slides or a Story. AI drafts the caption and, for photos, the alt text." },
          { title: "Answer customers in the comments", href: "/features/social-media-management", text: "Comments from Instagram, YouTube, X and Threads arrive in one inbox, so a question about opening hours or a product is not missed in another app." },
          { title: "See which posts worked", href: "/features/social-media-analytics", text: "Views, likes, comments, shares and saves for each post on Instagram, YouTube, Facebook and Threads, side by side, so you can do more of what brought a response." },
        ],
      },
      {
        heading: "Which plan features matter to a business",
        paragraphs: [
          "A business that posts a few times a week on Instagram, YouTube and Facebook can start on the free plan. Paid plans add X, more posts and AI captions, burned-in subtitles and a longer analytics history. On plans with team seats, a member of staff can upload and draft as an editor while the owner keeps billing and the accounts.",
        ],
      },
      {
        heading: "What Outlly does not do for a business",
        paragraphs: [
          `It does not run ads or boost posts; it publishes and measures organic posts. Text posts go to X, Threads, Facebook and LinkedIn. Instagram and YouTube need a photo or a video. Instagram has to be a professional account, Business or Creator. ${LINKEDIN_PAGES_NOTE} The interface is in English, and Outlly does not make the video or the product photos for you.`,
        ],
      },
    ],
    plans: "The free plan covers any three platforms except X, the calendar, the inbox and analytics within its limits. Paid plans add X and higher limits; team seats come with the plans that include them.",
    goodToKnow: [
      "Instagram and YouTube need a photo or a video. Text posts go to X, Threads, Facebook and LinkedIn.",
      "Outlly publishes organic posts; it does not manage ads.",
      "The free plan has a weekly number of comment replies.",
    ],
    faq: [
      { q: "Can I post product photos to Instagram with Outlly?", a: "Yes. Outlly posts a single photo, a carousel of 2 to 20 slides or a Story to Instagram from JPEG, PNG or WebP images, and AI drafts the caption, the hashtags and the alt text." },
      { q: "Does my business need a Business account on Instagram?", a: "It needs a professional account, which can be Business or Creator. Meta's publishing API does not post to personal profiles, and switching is free in Instagram's settings." },
      { q: "Can a staff member help without seeing billing?", a: "Yes, on plans with team seats. Invite them as an editor to upload and draft, or as a manager to also publish and schedule. Billing and the connected accounts stay with the owner." },
    ],
    related: ["/features/social-media-scheduler", "/features/multi-platform-publishing", "/guides/plan-a-week-of-content", "/compare/outlly-vs-buffer"],
    features: ["formats", "text-posts", "scheduling", "bulk-planner", "inbox", "analytics", "team"],
    updated: UPDATED,
  },
];

export const PRODUCT_PAGES: readonly ProductPage[] = [...FEATURE_PAGES, ...SOLUTION_PAGES];

export const productPagePath = (p: Pick<ProductPage, "kind" | "slug">) => (p.kind === "feature" ? `/features/${p.slug}` : `/for/${p.slug}`);
export const featurePage = (slug: string) => FEATURE_PAGES.find((p) => p.slug === slug);
export const solutionPage = (slug: string) => SOLUTION_PAGES.find((p) => p.slug === slug);
export const productPageByPath = (path: string) => PRODUCT_PAGES.find((p) => productPagePath(p) === path);

/** The newest `updated` date of the product pages (the hub's lastModified). */
export const productPagesUpdated = () => PRODUCT_PAGES.map((p) => p.updated).sort().at(-1) ?? UPDATED;

/** "4 December 2026" for the page masthead. */
export const productPageDate = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

/** Words a visitor reads in the body: answer, intro, sections, steps, plans, limits and questions. */
export const productPageWords = (p: ProductPage) =>
  [
    p.answer,
    ...p.intro,
    ...p.sections.flatMap((s) => [s.heading, ...(s.paragraphs ?? []), ...(s.points ?? []).flatMap((x) => [x.title, x.text])]),
    ...(p.steps ?? []).flatMap((s) => [s.name, s.text]),
    p.plans,
    ...p.goodToKnow,
    ...p.faq.flatMap((f) => [f.q, f.a]),
  ]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
