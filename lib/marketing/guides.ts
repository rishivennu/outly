/*
 * R1355: how-to guides. People type "how to ..." into Google when they want to get something done, so each guide
 * is one such job, written as the steps someone takes in Outlly, with the questions they ask around it. Pure data,
 * no imports: the sitemap, the index page and the guide page all read it; the middleware only knows the /guides
 * prefix. Every claim here matches the product (lib/marketing/comparison.ts is the checked source for the limits:
 * Instagram needs a Business or Creator account, X depends on its API tier, the inbox is comments only; lib/billing/plans.ts
 * for the free plan, components/shell/nav-items.ts for the "Connected accounts" label, components/create/deck-logic.ts for
 * YouTube visibility being fixed to public, lib/social/keys.ts for X connecting through Outlly's own OAuth app).
 *
 * Writing rules (tests/round-1355-guides-indexing.test.ts pins them): slug a-z and dashes; title 56 characters or
 * fewer (the layout appends " · Outlly", Google shows about 65); description 50-160; at least 150 words of body
 * text; 4 to 8 steps; 2 to 4 questions; related slugs must exist.
 */

export type GuideStep = { name: string; text: string };
export type GuideFaq = { q: string; a: string };
export type Guide = {
  slug: string;
  /** The search someone types, as the page title. */
  title: string;
  description: string;
  /** Other ways people phrase the same search. Shown under the heading and sent as metadata keywords. */
  searches: string[];
  intro: string[];
  needs: string[];
  steps: GuideStep[];
  faq: GuideFaq[];
  related: string[];
  /** Set on guides that post to X: X is on paid plans, so the closing line must not say the free plan is enough. */
  needsX?: true;
  /** ISO date (YYYY-MM-DD): the sitemap's lastModified; guideUpdated() formats it for the page. */
  updated: string;
};

const UPDATED = "2026-12-03";

export const GUIDES: Guide[] = [
  {
    slug: "schedule-instagram-reels",
    title: "How to schedule Instagram Reels",
    description: "Schedule Instagram Reels from your laptop: connect a Business or Creator account, upload the video, let AI draft the caption and pick a time.",
    searches: ["how to schedule reels on instagram", "schedule instagram reels from desktop", "post reels automatically", "instagram reel scheduler free"],
    intro: [
      "Instagram's own app only lets you schedule from the phone, one Reel at a time. Outlly schedules Reels from any browser: you upload the video once, the caption and hashtags are drafted for you, and the Reel goes out at the minute you choose, even if your laptop is closed.",
      "Scheduling works for Instagram Business and Creator accounts, because that is what Meta's publishing API allows. A personal account can be switched to Creator in Instagram's settings in under a minute, for free.",
    ],
    needs: ["An Instagram Business or Creator account (personal accounts cannot be scheduled through Meta's API).", "The video file, vertical 9:16 (Instagram accepts Reels up to 15 minutes).", "A free Outlly account."],
    steps: [
      { name: "Connect Instagram", text: "In Outlly, open Connected accounts (in the Workspace part of the sidebar) and choose Instagram. Sign in with the Facebook login Meta uses for professional accounts and pick the Instagram account to connect." },
      { name: "Upload the video", text: "Open Create and drop the video in. It is stored in your media library, so the same file can be reused for Shorts or X later without uploading again." },
      { name: "Choose Instagram Reels as a destination", text: "Tick the Instagram account. You can add YouTube Shorts and X in the same step if you want the video everywhere at once." },
      { name: "Review the caption", text: "Outlly's AI writes a caption, a hook for the first line and hashtags. Edit anything you like; the text is yours to change before it is saved." },
      { name: "Pick the time", text: "Choose Schedule, set the date and time in your own time zone, and save. The Reel appears on your Calendar." },
      { name: "Check it went out", text: "At the scheduled minute Outlly publishes the Reel and shows the result next to the post. If Instagram refuses it, the error is shown in plain words and only that destination is retried." },
    ],
    faq: [
      { q: "Can I schedule Reels on a personal Instagram account?", a: "No. Meta's publishing API only accepts Business and Creator accounts. Switching a personal account to Creator is free and takes a minute in Instagram's settings." },
      { q: "Does Outlly post the Reel for me, or send a reminder?", a: "It posts it. There is no reminder to tap on the phone; the Reel is published at the time you set." },
      { q: "Is there a free plan?", a: "Yes. The free plan limits how many posts go out a week, how much storage you use and how many AI captions you get; the pricing section on the home page shows the current numbers, and paid plans lift them." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "ai-captions-hooks-hashtags", "connect-instagram-business-account"],
    updated: UPDATED,
  },
  {
    slug: "post-to-instagram-youtube-x-at-once",
    title: "How to post one video to Reels, Shorts and X at once",
    description: "Upload a video once and publish it to Instagram Reels, YouTube Shorts and X together, each with its own caption or title, from one screen.",
    searches: ["how to post to multiple social media at once", "post the same video on instagram and youtube", "cross post reels to youtube shorts", "publish to all platforms at once free"],
    intro: [
      "Uploading the same clip three times, into three apps, with three captions typed by hand is the part of posting that eats the evening. Outlly takes the upload once and makes one post per destination out of it.",
      "Each destination gets text that fits it: a caption with hashtags for Instagram, a title and description for YouTube, a shorter post for X. They publish together or on their own schedules, and each reports its own result.",
    ],
    needs: ["Connected accounts: an Instagram Business or Creator account, a YouTube channel, an X account (what X allows depends on the API tier behind the connection).", "One vertical video.", "An Outlly account. The free plan covers the Reel and the Short; the X post needs a paid plan."],
    steps: [
      { name: "Upload once", text: "Open Create and drop in the video. Outlly keeps the source file in your media library and links every post made from it back to that file." },
      { name: "Tick every destination", text: "Select Instagram, YouTube and X. Each becomes its own post that you can still edit separately." },
      { name: "Let AI draft each version", text: "A caption with hashtags for Reels, a title and description for Shorts, a tight post for X. The drafts are written per platform, not copied from one box." },
      { name: "Adjust what needs adjusting", text: "Change a hook, drop a hashtag, shorten the X post. Edits on one destination never touch the others." },
      { name: "Publish now or schedule", text: "Send everything now, or give each destination its own time. All of them land on the Calendar." },
      { name: "Watch the three results", text: "Every destination is a separate job carrying the platform's own answer. If YouTube accepts and X refuses, only X is retried; Instagram and YouTube stay published." },
    ],
    faq: [
      { q: "Do all three platforms get the same caption?", a: "No. Each gets its own text drafted for that platform. You can make them identical if you prefer, but the default is one version per destination." },
      { q: "What if one platform fails?", a: "Only that destination shows an error and is retried. The others are not touched, and nothing is posted twice." },
      { q: "Which platforms are live?", a: "Instagram Reels, YouTube Shorts and X today. The Platforms section on the home page lists what is coming next." },
    ],
    related: ["repurpose-one-video-for-every-platform", "schedule-instagram-reels", "schedule-youtube-shorts"],
    needsX: true,
    updated: UPDATED,
  },
  {
    slug: "ai-captions-hooks-hashtags",
    title: "How to write captions, hooks and hashtags with AI",
    description: "Get an Instagram caption, an opening hook and hashtags written for your video by AI, then edit them before posting. Different text for each platform.",
    searches: ["how to write instagram captions with ai", "ai caption generator for reels", "how to write a hook for a reel", "hashtag generator for instagram reels"],
    intro: [
      "A good first line decides whether anyone reads the rest; good hashtags decide who finds it. Writing both for every post, for every platform, is the work most creators put off until the video is already late.",
      "Outlly's AI reads what the video is about and writes a caption, a hook for the first line, hashtags and, for YouTube, a title and description. You get a draft to edit, not a wall of options to pick through.",
    ],
    needs: ["A free Outlly account.", "The video, or just the idea: the Try it box on the home page takes a sentence and shows what comes out.", "A minute to read the draft before you post."],
    steps: [
      { name: "Start a post", text: "Open Create and upload the video, or paste the idea the video is about. Pick the destinations you want text for." },
      { name: "Read the draft", text: "For each destination Outlly writes the caption, the hook and the hashtags. YouTube gets a title and a description drafted separately from the social caption." },
      { name: "Change the voice", text: "Edit any line directly. Over time Outlly's Intelligence Engine learns from the posts you keep and the ones you change, so drafts drift toward how you actually write." },
      { name: "Trim the hashtags", text: "Keep the ones that describe the video and the audience; delete the generic ones. Fewer, specific hashtags do more than thirty broad ones." },
      { name: "Post or schedule", text: "Publish now or set a time. The text stays attached to the post, so you can see later which hooks earned the most views in Analytics." },
    ],
    faq: [
      { q: "Does the AI write a different caption for each platform?", a: "Yes. Instagram, YouTube and X each get their own version, written for that platform's length and habits." },
      { q: "Can I edit what the AI writes?", a: "Everything is editable before it is saved. The draft is a starting point, not the final word." },
      { q: "Is the AI caption free?", a: "The free plan includes a small monthly allowance of AI captions; the pricing section on the home page shows the current number, and paid plans raise it." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "repurpose-one-video-for-every-platform", "schedule-instagram-reels"],
    updated: UPDATED,
  },
  {
    slug: "schedule-youtube-shorts",
    title: "How to schedule YouTube Shorts",
    description: "Schedule YouTube Shorts with a title and description written for you, publish at a set time, and see views and engagement next to the post.",
    searches: ["how to schedule youtube shorts", "youtube shorts scheduler", "post shorts automatically", "schedule shorts from desktop"],
    intro: [
      "YouTube lets you schedule a Short in Studio, but each one is its own upload with its own title typed from scratch. If the same clip is also going to Instagram and X, Outlly saves the second and third upload and writes the YouTube text for you.",
      "Shorts need a title and a description, not a caption, so Outlly drafts those separately from the Instagram caption rather than pasting the same text with hashtags into YouTube.",
    ],
    needs: ["A YouTube channel, connected through Google sign-in in Outlly's Settings.", "A vertical video under 3 minutes (YouTube's Shorts limit).", "A free Outlly account."],
    steps: [
      { name: "Connect YouTube", text: "Open Connected accounts (Workspace, in the sidebar) and choose YouTube. Sign in with the Google account that owns the channel and allow Outlly to upload on its behalf." },
      { name: "Upload the video", text: "Open Create and drop the video in. Vertical video under three minutes is published as a Short." },
      { name: "Choose YouTube as a destination", text: "Tick the channel. Add Instagram or X in the same step if the clip goes there too." },
      { name: "Review title and description", text: "Outlly writes a title and a description made for YouTube search. Edit them if you like. The Short is published as public; there is no private or unlisted option." },
      { name: "Schedule", text: "Pick the date and time and save. The Short sits on your Calendar until then, and Outlly uploads it at that minute." },
      { name: "Follow the numbers", text: "Views and engagement that YouTube's API exposes appear next to the post in Analytics; where the platform shares nothing, the gap is labelled rather than shown as zero." },
    ],
    faq: [
      { q: "Will the video be posted as a Short or a normal video?", a: "YouTube decides by the file: vertical and under three minutes becomes a Short. Outlly keeps the title and description Shorts-friendly." },
      { q: "Can I schedule the same clip to Instagram at the same time?", a: "Yes. Tick both destinations; each gets its own text and its own result." },
      { q: "Does scheduling cost extra?", a: "No. Scheduling is part of every plan, including the free one." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "track-reels-shorts-analytics", "schedule-instagram-reels"],
    updated: UPDATED,
  },
  {
    slug: "schedule-x-posts",
    title: "How to schedule posts on X (Twitter)",
    description: "Schedule posts and video on X from Outlly: connect X, write the post or let AI draft it from the video, set a time, and track it beside your Reels and Shorts.",
    searches: ["how to schedule tweets", "schedule posts on x", "post to x automatically", "x scheduler with video"],
    intro: [
      "X's own scheduler works on the web but keeps X separate from everything else you post. Outlly puts the X post beside the Reel and the Short made from the same video, so one upload covers all three.",
      "Posting to X goes through X's API, which is tiered. What can be posted, and how often, depends on the access tier of the X app behind the connection, which is X's rule rather than Outlly's.",
    ],
    needs: ["An X account. X's API is tiered: video upload and posting sit on paid tiers, so what works depends on the access level of the X app behind the connection.", "The text, or a video Outlly can write the post from.", "An Outlly account on a paid plan. Posting to X is not part of the free plan."],
    steps: [
      { name: "Connect X", text: "Open Connected accounts (Workspace, in the sidebar), choose X, sign in on X and approve the connection. X has no account picker: it connects whichever account is signed in on X in this browser, so sign out of X first if you need a different one." },
      { name: "Create the post", text: "Open Create. Upload a video and let Outlly draft a short post, or write the text yourself." },
      { name: "Keep it short", text: "The AI draft for X is written to X's length, without the Instagram hashtags. Edit it as you like." },
      { name: "Set the time", text: "Choose Schedule and pick when it should go out. It lands on the Calendar with your other posts." },
      { name: "See the result", text: "At the time you set, Outlly posts to X and shows the outcome. If X's tier refuses the request, the error says so and only the X post is retried." },
    ],
    faq: [
      { q: "Why does X sometimes refuse a post?", a: "X only allows posting through its API, and the API is tiered. If the access tier behind the connection does not permit video upload or posting, X refuses and Outlly shows the reason in plain words." },
      { q: "Can Outlly read replies on X?", a: "Only when the X API tier behind the connection allows it. Reading comments sits on paid X tiers, and X's rate limits apply to Outlly as they do to any other client." },
      { q: "Can I post the same video to Reels and Shorts too?", a: "Yes. One upload, three destinations, each with its own text." },
      { q: "Is X on the free plan?", a: "No. The free plan covers Reels and Shorts. Posting to X is on the paid plans, each with a monthly limit on X posts." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "reply-to-comments-one-inbox", "plan-a-week-of-content"],
    needsX: true,
    updated: UPDATED,
  },
  {
    slug: "reply-to-comments-one-inbox",
    title: "How to reply to comments from one inbox",
    description: "Read and answer comments on your Instagram Reels, YouTube Shorts and X posts from one inbox, with suggested replies you can edit before sending.",
    searches: ["how to manage comments on instagram and youtube", "reply to comments from one place", "social media inbox for creators", "ai reply to instagram comments"],
    intro: [
      "Comments arrive in three apps and get answered in none, because opening each one is a chore. Outlly's Inbox lists the comments on your Reels, Shorts and X posts together, newest first, and lets you reply inline.",
      "For each comment Outlly can suggest a reply in your voice. You read it, change it or write your own, and send. Nothing is posted without you pressing send.",
    ],
    needs: ["Connected Instagram, YouTube or X accounts (X comments need a paid X API tier).", "Posts published through Outlly, so the comments can be matched to them.", "A free Outlly account."],
    steps: [
      { name: "Open Inbox", text: "The Inbox shows comments across your connected platforms with the post each one belongs to." },
      { name: "Pick a comment", text: "Open it to see the thread and the post it was left on, without leaving Outlly." },
      { name: "Use or edit the suggested reply", text: "Outlly drafts a reply that fits the comment and your tone. Edit it or write your own." },
      { name: "Send inline", text: "The reply is posted to the platform as you, under the original comment." },
      { name: "Keep the queue short", text: "Use the filters (Needs reply, Unread, All, Archived) and archive what is done. Archiving only clears it from your Outlly inbox; the comment stays on the platform." },
    ],
    faq: [
      { q: "Does the Inbox include direct messages?", a: "No. The Inbox is for comments on your Reels, Shorts and X posts. Direct messages stay in each platform's app." },
      { q: "Are replies sent automatically?", a: "No. Outlly suggests a reply; you send it. Nothing goes out on its own." },
      { q: "Why are my X comments missing?", a: "Reading comments on X needs an X API tier that allows it. Whether they appear depends on the access level of the X app behind the connection." },
    ],
    related: ["track-reels-shorts-analytics", "schedule-x-posts", "post-to-instagram-youtube-x-at-once"],
    updated: UPDATED,
  },
  {
    slug: "track-reels-shorts-analytics",
    title: "How to track Reels and Shorts analytics in one place",
    description: "See views and engagement for your Instagram Reels, YouTube Shorts and X posts side by side, per post, and learn which hooks and times worked.",
    searches: ["how to see analytics for all social media in one place", "instagram reels analytics tool", "youtube shorts analytics by post", "which reels performed best"],
    intro: [
      "Instagram Insights, YouTube Studio and X Analytics each tell part of the story, in three places, with three definitions. Outlly puts the numbers each platform exposes next to the post they belong to, so one screen answers which video did well and where.",
      "Where a platform shares nothing for a metric, Outlly says so instead of showing a zero. The comparisons you make are between real numbers.",
    ],
    needs: ["Posts published through Outlly, or on connected accounts.", "A little patience: platforms report views with a delay of hours.", "A free Outlly account."],
    steps: [
      { name: "Open Analytics", text: "The Analytics page lists your posts across Instagram, YouTube and X with views and engagement per post." },
      { name: "Compare destinations for one video", text: "A video posted to three places shows three rows, so you can see where it travelled furthest." },
      { name: "Sort by what matters", text: "Order by newest, most viewed, most liked or most engaged to find the posts that worked and the hooks they used." },
      { name: "Read the recommendations", text: "Outlly's Intelligence Engine looks at what performed and suggests what to make next and when to post it, on the Intelligence page." },
      { name: "Act on it in Create", text: "A recommendation opens pre-filled in Create, so the next post starts from what already worked." },
    ],
    faq: [
      { q: "Why is a metric missing for one platform?", a: "That platform's API does not share it. Outlly labels the gap rather than filling it with zero, so averages stay honest." },
      { q: "How often do the numbers update?", a: "Outlly refreshes them on a schedule through each platform's API; platforms themselves report with a delay." },
      { q: "Can I see analytics for posts I did not publish through Outlly?", a: "Where the platform's API returns them for a connected account, yes." },
    ],
    related: ["ai-captions-hooks-hashtags", "plan-a-week-of-content", "schedule-youtube-shorts"],
    updated: UPDATED,
  },
  {
    slug: "plan-a-week-of-content",
    title: "How to plan a week of content with a calendar",
    description: "Batch one afternoon into a week of scheduled Reels, Shorts and X posts: upload, draft, place each post on the calendar and let them go out on time.",
    searches: ["how to plan social media content for a week", "content calendar for creators", "how to batch instagram posts", "social media scheduling calendar free"],
    intro: [
      "Posting every day is easier when none of it happens on the day. A week of content made in one sitting means seven scheduled posts and six evenings off.",
      "Outlly's Calendar shows every scheduled and published post across Instagram, YouTube and X on one grid, so you can see the gaps, move things and keep a rhythm without a spreadsheet.",
    ],
    needs: ["A few videos, or one long one to cut into clips.", "Connected accounts for the platforms you post to.", "An hour."],
    steps: [
      { name: "Upload the batch", text: "Open Create and upload the week's videos. Each one goes into your media library." },
      { name: "Draft each post", text: "For every video, choose destinations and let Outlly write the captions, titles and hashtags. Edit what you want." },
      { name: "Place them on the Calendar", text: "Give each post a day and time. Spread platforms across the week or stack them on the same day; the Calendar shows the result at a glance." },
      { name: "Check for gaps", text: "An empty day stands out on the grid. Fill it, or move a post from a crowded day." },
      { name: "Let the week run", text: "Outlly publishes each post at its time and reports every result. Only a failed destination asks for your attention." },
      { name: "Review on Sunday", text: "Analytics shows which posts did well; the Intelligence Engine suggests what to make next week." },
    ],
    faq: [
      { q: "Can I move a scheduled post?", a: "Yes. Open it from the Calendar and change the time; nothing is re-uploaded." },
      { q: "What happens if my laptop is off?", a: "Nothing changes. Outlly publishes from its servers at the scheduled minute." },
      { q: "Is there a limit on scheduled posts?", a: "The free plan limits how many posts go out a week and how much storage you use; the pricing section on the home page shows the current numbers, and paid plans lift them." },
    ],
    related: ["schedule-instagram-reels", "schedule-youtube-shorts", "track-reels-shorts-analytics"],
    updated: UPDATED,
  },
  {
    slug: "repurpose-one-video-for-every-platform",
    title: "How to repurpose one video for every platform",
    description: "Turn one video into a Reel, a Short and an X post with text written for each platform, from a single upload, without re-editing or re-uploading.",
    searches: ["how to repurpose video content", "repurpose reels to youtube shorts", "one video multiple platforms", "content repurposing tool for creators"],
    intro: [
      "Repurposing usually means exporting the same clip three times and rewriting the text three times. The video rarely needs to change; the words around it do.",
      "Outlly keeps one source file and makes one post per platform from it, each with text drafted for where it is going. The video is uploaded once and linked to every post made from it.",
    ],
    needs: ["One vertical video.", "Connected Instagram, YouTube and X accounts.", "An Outlly account. The free plan covers the Reel and the Short; the X post needs a paid plan."],
    steps: [
      { name: "Upload the source once", text: "Open Create and add the video. It lives in your media library from now on." },
      { name: "Select every platform", text: "Tick Instagram, YouTube and X. Three posts are made from the one file." },
      { name: "Get three versions of the text", text: "A caption and hashtags for the Reel, a title and description for the Short, a short post for X. Each is written for its platform." },
      { name: "Tune each one", text: "Change the hook on Instagram, tighten the YouTube title, cut the X post further. Edits stay with their destination." },
      { name: "Schedule them apart or together", text: "Post all three at once, or stagger them across the week from the Calendar." },
      { name: "Reuse the file later", text: "The source stays in your library, so a second cut or a repost months later starts from the same upload." },
    ],
    faq: [
      { q: "Do I have to re-edit the video for each platform?", a: "No. The same vertical file works for Reels, Shorts and X; only the text changes per platform." },
      { q: "Can I repost an old video?", a: "Yes. It is in your media library; make a new post from it with fresh text." },
      { q: "Does the AI know the platform it is writing for?", a: "Yes. Each draft is written to that platform's length and habits, not copied from one box." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "ai-captions-hooks-hashtags", "plan-a-week-of-content"],
    needsX: true,
    updated: UPDATED,
  },
  {
    slug: "connect-instagram-business-account",
    title: "How to connect an Instagram Business or Creator account",
    description: "Switch a personal Instagram account to Creator or Business, link it to a Facebook Page if asked, and connect it to Outlly to schedule Reels.",
    searches: ["how to switch instagram to creator account", "connect instagram business account to scheduler", "instagram api business account required", "link instagram to facebook page for scheduling"],
    intro: [
      "Every scheduling tool, Outlly included, can only publish to an Instagram Business or Creator account. That is Meta's rule for its publishing API, not a plan limit, and the switch is free.",
      "Once the account is professional, connecting it to Outlly is a sign-in with the Facebook login Meta uses for professional accounts. This guide walks through both parts.",
    ],
    needs: ["An Instagram account you own.", "A Facebook account, if Meta asks you to link a Page during the switch.", "A free Outlly account."],
    steps: [
      { name: "Switch to a professional account", text: "In the Instagram app: Settings, Account type and tools, Switch to professional account. Choose Creator (most individuals) or Business (brands)." },
      { name: "Link a Facebook Page if asked", text: "Meta may ask you to connect a Facebook Page. Create a new one if you have none; it can stay empty." },
      { name: "Open Connected accounts in Outlly", text: "Open Connected accounts (Workspace, in the sidebar) and choose Instagram. Outlly sends you to Meta's sign-in." },
      { name: "Approve the permissions", text: "Allow publishing and reading insights so Outlly can post Reels and show their views. Tokens are stored encrypted." },
      { name: "Pick the account", text: "Choose the Instagram account to connect. It appears under Connected accounts, ready to receive Reels from Create." },
    ],
    faq: [
      { q: "Will switching to Creator change how my profile looks?", a: "You get a category label and insights; you can hide the category and the contact buttons. Followers and posts are unchanged." },
      { q: "Can I go back to a personal account?", a: "Yes, from the same settings. Scheduling through any tool stops working until you switch again." },
      { q: "Why does it need Facebook?", a: "Meta's API identifies professional Instagram accounts through Facebook login. Outlly never posts to Facebook unless you connect it as a destination." },
    ],
    related: ["schedule-instagram-reels", "post-to-instagram-youtube-x-at-once", "ai-captions-hooks-hashtags"],
    updated: UPDATED,
  },
];

export const GUIDE_SLUGS = GUIDES.map((g) => g.slug);
/** "3 December 2026" from the ISO date, for the page masthead. */
export const guideUpdated = (g: Guide) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(g.updated));
export const guideBySlug = (slug: string) => GUIDES.find((g) => g.slug === slug);

/** Words a visitor reads on the page (title and lists included): the indexing test wants at least 150. */
export const guideWordCount = (g: Guide) =>
  [g.title, ...g.intro, ...g.needs, ...g.steps.flatMap((s) => [s.name, s.text]), ...g.faq.flatMap((f) => [f.q, f.a])].join(" ").split(/\s+/).filter(Boolean).length;
