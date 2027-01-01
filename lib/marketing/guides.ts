import { CORE_DESTINATIONS, LINKEDIN_PAGES_NOTE } from "./product";

/*
 * R1355: how-to guides. People type "how to ..." into Google when they want to get something done, so each guide
 * is one such job, written as the steps someone takes in Outlly, with the questions they ask around it. Pure data,
 * no imports: the sitemap, the index page and the guide page all read it; the middleware only knows the /guides
 * prefix. Every claim here matches the product (lib/marketing/comparison.ts is the checked source for the limits:
 * Instagram needs a Business or Creator account, X runs through Outlly's own app on paid plans (R1367), the inbox has comments, and direct messages for Instagram only; lib/billing/plans.ts
 * for the free plan, components/shell/nav-items.ts for the "Connected accounts" label, components/create/deck-logic.ts for
 * YouTube visibility being fixed to public, lib/social/keys.ts for X connecting through Outlly's own OAuth app).
 *
 * Writing rules (tests/round-1355-guides-indexing.test.ts pins them): slug a-z and dashes; title 56 characters or
 * fewer (the layout appends " · Outlly", Google shows about 65); description 50-160; at least 150 words of body
 * text; 4 to 8 steps; 2 to 8 questions; related slugs must exist.
 *
 * R1635: `answer` is the question most people typed to reach the guide (Search Console, 16 months), in their words, as
 * the first heading, answered in its first two sentences: the platform's own way first, then Outlly's. Read from Instagram
 * Help ("How to create and manage scheduled posts and Reels"), Meta Business Help, YouTube Help (1270709, 10383400) and, for
 * X's phone app, Digital Trends and Gadgets 360 (26 and 27 November 2026). Check those pages again before changing a number.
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
  /** R1635: the most searched question, shown first. */
  answer?: GuideFaq;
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
/** R1367: the guides whose text was corrected on 12-04 (Instagram connects through Instagram's own login with no
 * Facebook Page; X runs through Outlly's own app on paid plans, always with a video, and reports no post numbers).
 * R1374, same day: Threads, Facebook Pages and LinkedIn are live, TikTok waits on TikTok's approval, and the free plan
 * connects any three platforms except X. The guides that named only Instagram, YouTube and X say so now. */
const REVISED = "2026-12-04";
/** R1469: Meta's review is still open, so the live-platforms answer says Threads and Facebook access may be limited. */
const REVISED_1469 = "2026-12-12";
/** R1599: Meta approved the Page permissions and the Threads app is published, so that answer names both as live. */
const REVISED_1599 = "2026-12-28";
/** R1635: the three scheduling guides answer the questions people typed into Google to reach them. */
const REVISED_1635 = "2027-01-01";
/** R1636: the week plan and the several-platforms guide link to the X guide; it is searched as often as the Reels one and had half its links. */
const LINKED_1636 = "2027-01-01";

export const GUIDES: Guide[] = [
  {
    slug: "schedule-instagram-reels",
    title: "How to schedule Instagram Reels",
    description: "Schedule Instagram Reels from your laptop: connect a Business or Creator account, upload the video, let AI draft the caption and pick a time.",
    searches: ["how to schedule reels on instagram", "schedule instagram reels from desktop", "post reels automatically", "instagram reel scheduler free"],
    answer: {
      q: "Can you schedule Reels on Instagram?",
      a: "Yes. In the Instagram app, any public account can schedule a Reel up to 30 days ahead: tap More options, turn on Schedule this reel, then pick the date and time. From a computer, use Meta Business Suite or a scheduler such as Outlly, which posts to Business and Creator accounts.",
    },
    intro: [
      "Instagram's own app only lets you schedule from the phone, one Reel at a time. Outlly schedules Reels from any browser: you upload the video once, the caption and hashtags are drafted for you, and the Reel goes out at the minute you choose, even if your laptop is closed.",
      "Scheduling through Outlly works for Instagram Business and Creator accounts, because that is what Meta's publishing API allows. A personal account can be switched to Creator in Instagram's settings in under a minute, for free.",
    ],
    needs: ["An Instagram Business or Creator account (personal accounts cannot be scheduled through Meta's API).", "The video file, vertical 9:16 (Instagram accepts Reels up to 15 minutes).", "A free Outlly account."],
    steps: [
      { name: "Connect Instagram", text: "In Outlly, open Connected accounts (in the Workspace part of the sidebar) and choose Instagram. Sign in on Instagram's own page and approve the connection. No Facebook Page is needed." },
      { name: "Upload the video", text: "Open Create and drop the video in. It is stored in your media library, so the same file can be reused for Shorts or X later without uploading again." },
      { name: "Choose Instagram Reels as a destination", text: "Tick the Instagram account. You can add YouTube Shorts, X, Threads, Facebook and LinkedIn in the same step if the video goes there too." },
      { name: "Review the caption", text: "Outlly's AI writes a caption, a hook for the first line and hashtags. Edit anything you like; the text is yours to change before it is saved." },
      { name: "Pick the time", text: "Choose Schedule, set the date and time in your own time zone, and save. The Reel appears on your Calendar." },
      { name: "Check it went out", text: "At the scheduled minute Outlly publishes the Reel and shows the result next to the post. If Instagram refuses it, the error is shown in plain words and only that destination is retried." },
    ],
    faq: [
      { q: "How do I schedule a Reel on Instagram?", a: "In the Instagram app, tap Create, choose Reel, add your video, then tap More options and turn on Schedule this reel. Pick a date and time, tap Done, go back and tap Schedule. Instagram allows up to 25 scheduled posts a day." },
      { q: "How to schedule Reels on Instagram from PC", a: "Use a website made for it, because the Schedule this reel switch is in the phone app. Open Meta Business Suite or Outlly in your browser, upload the video, choose Instagram and set the time. In Outlly the same upload can also go to YouTube Shorts, Threads and Facebook." },
      { q: "Can I schedule Reels on a personal Instagram account?", a: "In the Instagram app, yes, if the account is public. Through Outlly or any other tool that uses Meta's publishing API, no: that API only accepts Business and Creator accounts. Switching a personal account to Creator is free and takes a minute in Instagram's settings." },
      { q: "Does Outlly post the Reel for me, or send a reminder?", a: "It posts it. There is no reminder to tap on the phone; the Reel is published at the time you set." },
      { q: "Is there a free plan?", a: "Yes. The free plan limits how many posts go out a week, how much storage you use and how many AI captions you get; the pricing section on the home page shows the current numbers, and paid plans lift them." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "ai-captions-hooks-hashtags", "connect-instagram-business-account"],
    updated: REVISED_1635,
  },
  {
    slug: "post-to-instagram-youtube-x-at-once",
    title: "How to post one video to several platforms at once",
    description: "Upload a video once and publish it to Instagram, YouTube, X, Threads, Facebook and LinkedIn together, each with its own caption or title, from one screen.",
    searches: ["how to post to multiple social media at once", "post the same video on instagram and youtube", "cross post reels to youtube shorts", "publish to all platforms at once free"],
    intro: [
      "Uploading the same clip six times, into six apps, with six captions typed by hand is the part of posting that eats the evening. Outlly takes the upload once and makes one post per destination out of it.",
      "Each destination gets text that fits it: a caption with hashtags for Instagram, a title and description for YouTube, a shorter post for X, and posts written for Threads, Facebook and LinkedIn. They publish together or on their own schedules, and each reports its own result.",
    ],
    needs: ["Connected accounts for the places you post: an Instagram Business or Creator account, a YouTube channel, an X account, a Threads profile, a Facebook Page or a LinkedIn profile.", "One vertical video.", "An Outlly account. The free plan covers any three platforms except X; the X post needs a paid plan."],
    steps: [
      { name: "Upload once", text: "Open Create and drop in the video. Outlly keeps the source file in your media library and links every post made from it back to that file." },
      { name: "Tick every destination", text: "Select Instagram, YouTube, X, Threads, Facebook and LinkedIn, or the ones you use. Each becomes its own post that you can still edit separately." },
      { name: "Let AI draft each version", text: "A caption with hashtags for Reels, a title and description for Shorts, a tight post for X, and a version each for Threads, Facebook and LinkedIn. The drafts are written per platform, not copied from one box." },
      { name: "Adjust what needs adjusting", text: "Change a hook, drop a hashtag, shorten the X post. Edits on one destination never touch the others." },
      { name: "Publish now or schedule", text: "Send everything now, or give each destination its own time. All of them land on the Calendar." },
      { name: "Watch each result", text: "Every destination is a separate job carrying the platform's own answer. If YouTube accepts and X refuses, only X is retried; Instagram and YouTube stay published." },
    ],
    faq: [
      { q: "Does every platform get the same caption?", a: "No. Each gets its own text drafted for that platform. You can make them identical if you prefer, but the default is one version per destination." },
      { q: "What if one platform fails?", a: "Only that destination shows an error and is retried. The others are not touched, and nothing is posted twice." },
      { q: "Which platforms are live?", a: `${CORE_DESTINATIONS} today. ${LINKEDIN_PAGES_NOTE} TikTok is built and switches on once TikTok approves the Outlly app; the integrations page shows what is open.` },
    ],
    related: ["schedule-instagram-reels", "schedule-youtube-shorts", "schedule-x-posts"],
    needsX: true,
    updated: LINKED_1636,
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
      { q: "Does the AI write a different caption for each platform?", a: "Yes. Instagram, YouTube, X, Threads, Facebook and LinkedIn each get their own version, written for that platform's length and habits." },
      { q: "Can I edit what the AI writes?", a: "Everything is editable before it is saved. The draft is a starting point, not the final word." },
      { q: "Is the AI caption free?", a: "The free plan includes a small monthly allowance of AI captions; the pricing section on the home page shows the current number, and paid plans raise it." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "repurpose-one-video-for-every-platform", "schedule-instagram-reels"],
    updated: REVISED,
  },
  {
    slug: "schedule-youtube-shorts",
    title: "How to schedule YouTube Shorts",
    description: "Schedule YouTube Shorts with a title and description written for you, publish at a set time, and see views and engagement next to the post.",
    searches: ["how to schedule youtube shorts", "youtube shorts scheduler", "post shorts automatically", "schedule shorts from desktop"],
    answer: {
      q: "Can you schedule YouTube Shorts?",
      a: "Yes. In YouTube Studio or the YouTube app, upload the Short, choose Schedule instead of publishing it straight away, and set the date, time and time zone. Outlly can schedule it too, along with the same video for Instagram and your other platforms.",
    },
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
      { q: "How many Shorts can I schedule on YouTube?", a: "YouTube does not publish a number. It limits how many videos a channel can upload in 24 hours, from the website, the phone app and other tools together, and if you reach that limit you can upload again 24 hours later. In Outlly, your plan also sets how many posts go out." },
      { q: "Will the video be posted as a Short or a normal video?", a: "YouTube decides by the file: vertical and under three minutes becomes a Short. Outlly keeps the title and description Shorts-friendly." },
      { q: "Can I schedule the same clip to Instagram at the same time?", a: "Yes. Tick both destinations; each gets its own text and its own result." },
      { q: "Does scheduling cost extra?", a: "No. Scheduling is part of every plan, including the free one." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "track-reels-shorts-analytics", "schedule-instagram-reels"],
    updated: REVISED_1635,
  },
  {
    slug: "schedule-x-posts",
    title: "How to schedule posts on X (Twitter)",
    description: "Schedule posts on X from Outlly: connect X, write a text post or upload a video or photos, let AI help with the words, set a time and see each result.",
    searches: ["how to schedule tweets", "schedule posts on x", "post to x automatically", "x scheduler with video"],
    answer: {
      q: "Can you schedule posts on X (Twitter)?",
      a: "Yes, for free, on x.com and in X's iPhone and Android apps. Write the post, tap the calendar icon, pick a date and time, then tap Schedule. Outlly schedules X posts too, next to your Reels and Shorts, on its paid plans.",
    },
    intro: [
      "X's own scheduler keeps X separate from everything else you post. Outlly puts the X post beside the Reel, the Short and the other posts made from the same video, so one upload covers them all.",
      "Posting to X goes through X's official API and Outlly's own X app, so there is nothing to set up beyond signing in on X. X is part of the paid plans, each with a monthly number of X posts, and a post to X from Outlly is text alone, a video of up to 140 seconds or up to 4 photos.",
    ],
    needs: ["An X account.", "Your words, a video of up to 140 seconds, or up to 4 photos. A text post to X is up to 280 characters as X counts them; with a file, the text is drafted from it, or you write your own.", "An Outlly account on a paid plan. Posting to X is not part of the free plan."],
    steps: [
      { name: "Connect X", text: "Open Connected accounts (Workspace, in the sidebar), choose X, sign in on X and approve the connection. X has no account picker: it connects whichever account is signed in on X in this browser, so sign out of X first if you need a different one." },
      { name: "Create the post", text: "Open Create. Upload a video and let Outlly draft a short post, or write a text post yourself with no file." },
      { name: "Keep it short", text: "The AI draft for X is written to X's length, without the Instagram hashtags. Edit it as you like." },
      { name: "Set the time", text: "Choose Schedule and pick when it should go out. It lands on the Calendar with your other posts." },
      { name: "See the result", text: "At the time you set, Outlly posts to X and shows the outcome. If X refuses the request, the error says why in plain words and the X post can be retried on its own." },
    ],
    faq: [
      { q: "How do I schedule a post on X?", a: "On x.com, start a post, click the calendar icon under the text, choose the date and time, confirm, then click Schedule. In Outlly, open Create, write the post or upload a video, choose X as the destination and pick the time." },
      { q: "How do I schedule a post on X on mobile?", a: "Tap the calendar icon when you write a post in the X app. X added it to the iPhone app in September 2026 and to the Android app in November 2026, so update the app if you do not see it. Outlly also works in your phone's browser." },
      { q: "How to edit scheduled posts on X", a: "On x.com, open the post box, click Drafts, then the Scheduled tab, and choose the post to change its text or time. In the X app, scheduled posts are in Drafts. A post you scheduled in Outlly is changed in Outlly: open it from the Calendar before it goes out." },
      { q: "Why does X sometimes refuse a post?", a: "X applies its own rules to every post sent through its API: the length and format of the video, how often an account posts, and whether the connection is still valid. When X refuses, Outlly shows the reason in plain words, and the Reel and the Short from the same upload are not affected." },
      { q: "Can Outlly read replies on X?", a: "The inbox can show comments on your X posts, but reading them depends on what X's API allows, and X's rate limits apply to Outlly as they do to any other client. X also shares no post numbers with Outlly, so X posts show no analytics." },
      { q: "Can I post the same video to Reels and Shorts too?", a: "Yes, and to Threads, Facebook and LinkedIn as well. One upload makes one post per destination, each with its own text." },
      { q: "Is X on the free plan?", a: "No. The free plan covers any three platforms except X. Posting to X is on the paid plans, each with a monthly limit on X posts." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "reply-to-comments-one-inbox", "plan-a-week-of-content"],
    needsX: true,
    updated: REVISED_1635,
  },
  {
    slug: "reply-to-comments-one-inbox",
    title: "How to reply to comments from one inbox",
    description: "Read and answer comments on your Instagram, YouTube, X and Threads posts from one inbox, with suggested replies you can edit before sending.",
    searches: ["how to manage comments on instagram and youtube", "reply to comments from one place", "social media inbox for creators", "ai reply to instagram comments"],
    intro: [
      "Comments arrive in four apps and get answered in none, because opening each one is a chore. Outlly's Inbox lists the comments on your Instagram, YouTube, X and Threads posts together, newest first, and lets you reply inline.",
      "For each comment Outlly can suggest a reply in your voice. You read it, change it or write your own, and send. Nothing is posted without you pressing send.",
    ],
    needs: ["Connected Instagram, YouTube, X or Threads accounts (whether X comments appear depends on what X's API allows).", "Posts published through Outlly, so the comments can be matched to them.", "A free Outlly account."],
    steps: [
      { name: "Open Inbox", text: "The Inbox shows comments across your connected platforms with the post each one belongs to." },
      { name: "Pick a comment", text: "Open it to see the thread and the post it was left on, without leaving Outlly." },
      { name: "Use or edit the suggested reply", text: "Outlly drafts a reply that fits the comment and your tone. Edit it or write your own." },
      { name: "Send inline", text: "The reply is posted to the platform as you, under the original comment." },
      { name: "Keep the queue short", text: "Use the filters (Needs reply, Unread, All, Archived) and archive what is done. Archiving only clears it from your Outlly inbox; the comment stays on the platform." },
    ],
    faq: [
      { q: "Does the Inbox include direct messages?", a: "For Instagram, yes. Messages sent to your connected Instagram account appear in the Messages tab, and Meta allows a reply for 24 hours after the person last wrote. Messages on the other platforms stay in each platform's app." },
      { q: "Are replies sent automatically?", a: "Suggested replies are not: Outlly drafts one and you send it. On paid plans you can also set keyword auto-replies, which answer an Instagram comment that uses a word you chose, in public and with a private message." },
      { q: "Why are my X comments missing?", a: "Reading comments on X depends on what X's API allows, and X's rate limits apply. When X does not return them, the inbox still shows your Instagram, YouTube and Threads comments." },
      { q: "What about Facebook and LinkedIn comments?", a: "They are not in the inbox yet. Outlly publishes to your Facebook Page and your LinkedIn profile, and the comments on those posts stay in Facebook and LinkedIn." },
    ],
    related: ["track-reels-shorts-analytics", "schedule-x-posts", "post-to-instagram-youtube-x-at-once"],
    updated: REVISED,
  },
  {
    slug: "track-reels-shorts-analytics",
    title: "How to track Reels and Shorts analytics in one place",
    description: "See views and engagement for your Reels, Shorts, Facebook Reels and Threads posts side by side, per post, and learn which hooks and times worked.",
    searches: ["how to see analytics for all social media in one place", "instagram reels analytics tool", "youtube shorts analytics by post", "which reels performed best"],
    intro: [
      "Instagram Insights, YouTube Studio and the Facebook and Threads dashboards each tell part of the story, in separate places, with their own definitions. Outlly puts the numbers each platform exposes next to the post they belong to, so one screen answers which video did well and where.",
      "Where a platform shares nothing for a metric, Outlly says so instead of showing a zero. The comparisons you make are between real numbers.",
    ],
    needs: ["Posts published through Outlly to Instagram, YouTube, Facebook or Threads.", "A little patience: platforms report views with a delay of hours.", "A free Outlly account."],
    steps: [
      { name: "Open Analytics", text: "The Analytics page lists the posts you published through Outlly to Instagram, YouTube, Facebook and Threads, with views and engagement per post." },
      { name: "Compare destinations for one video", text: "A video posted as a Reel and as a Short shows a row for each, so you can see where it travelled furthest." },
      { name: "Sort by what matters", text: "Order by newest, most viewed, most liked or most engaged to find the posts that worked and the hooks they used." },
      { name: "Read the recommendations", text: "Outlly's Intelligence Engine looks at what performed and suggests what to make next and when to post it, on the Intelligence page." },
      { name: "Act on it in Create", text: "A recommendation opens pre-filled in Create, so the next post starts from what already worked." },
    ],
    faq: [
      { q: "Why is a metric missing for one platform?", a: "That platform's API does not share it. Outlly labels the gap rather than filling it with zero, so averages stay honest. X shares no post numbers with Outlly at all, and LinkedIn numbers are not read yet, so X and LinkedIn posts show no analytics." },
      { q: "How often do the numbers update?", a: "Outlly refreshes them on a schedule through each platform's API; platforms themselves report with a delay." },
      { q: "Can I see analytics for posts I did not publish through Outlly?", a: "No. Post analytics cover the posts you published through Outlly, so every number belongs to a post you can open in Outlly." },
    ],
    related: ["ai-captions-hooks-hashtags", "plan-a-week-of-content", "schedule-youtube-shorts"],
    updated: REVISED,
  },
  {
    slug: "plan-a-week-of-content",
    title: "How to plan a week of content with a calendar",
    description: "Batch one afternoon into a week of scheduled posts for Reels, Shorts, X, Threads, Facebook and LinkedIn: upload, draft and place each on the calendar.",
    searches: ["how to plan social media content for a week", "content calendar for creators", "how to batch instagram posts", "social media scheduling calendar free"],
    intro: [
      "Posting every day is easier when none of it happens on the day. A week of content made in one sitting means seven scheduled posts and six evenings off.",
      "Outlly's Calendar shows every scheduled and published post across Instagram, YouTube, X, Threads, Facebook and LinkedIn on one grid, so you can see the gaps, move things and keep a rhythm without a spreadsheet.",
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
    related: ["schedule-instagram-reels", "schedule-youtube-shorts", "schedule-x-posts"],
    updated: LINKED_1636,
  },
  {
    slug: "repurpose-one-video-for-every-platform",
    title: "How to repurpose one video for every platform",
    description: "Turn one video into a Reel, a Short, an X post and posts for Threads, Facebook and LinkedIn, each with its own text, from a single upload.",
    searches: ["how to repurpose video content", "repurpose reels to youtube shorts", "one video multiple platforms", "content repurposing tool for creators"],
    intro: [
      "Repurposing usually means exporting the same clip again for every app and rewriting the text each time. The video rarely needs to change; the words around it do.",
      "Outlly keeps one source file and makes one post per platform from it, each with text drafted for where it is going. The video is uploaded once and linked to every post made from it.",
    ],
    needs: ["One vertical video.", "Connected accounts for the platforms you post to: Instagram, YouTube, X, Threads, Facebook or LinkedIn.", "An Outlly account. The free plan covers any three platforms except X; the X post needs a paid plan."],
    steps: [
      { name: "Upload the source once", text: "Open Create and add the video. It lives in your media library from now on." },
      { name: "Select every platform", text: "Tick Instagram, YouTube, X, Threads, Facebook and LinkedIn, or the ones you use. One post per platform is made from the one file." },
      { name: "Get a version of the text for each", text: "A caption and hashtags for the Reel, a title and description for the Short, a short post for X, and posts written for Threads, Facebook and LinkedIn. Each is written for its platform." },
      { name: "Tune each one", text: "Change the hook on Instagram, tighten the YouTube title, cut the X post further. Edits stay with their destination." },
      { name: "Schedule them apart or together", text: "Post them all at once, or stagger them across the week from the Calendar." },
      { name: "Reuse the file later", text: "The source stays in your library, so a second cut or a repost months later starts from the same upload." },
    ],
    faq: [
      { q: "Do I have to re-edit the video for each platform?", a: "No. The same vertical file works for Reels, Shorts, X, Threads, Facebook and LinkedIn; only the text changes per platform." },
      { q: "Can I repost an old video?", a: "Yes. It is in your media library; make a new post from it with fresh text." },
      { q: "Does the AI know the platform it is writing for?", a: "Yes. Each draft is written to that platform's length and habits, not copied from one box." },
    ],
    related: ["post-to-instagram-youtube-x-at-once", "ai-captions-hooks-hashtags", "plan-a-week-of-content"],
    needsX: true,
    updated: REVISED,
  },
  {
    slug: "connect-instagram-business-account",
    title: "How to connect an Instagram Business or Creator account",
    description: "Switch a personal Instagram account to Creator or Business, then connect it to Outlly by signing in with Instagram. No Facebook Page is needed.",
    searches: ["how to switch instagram to creator account", "connect instagram business account to scheduler", "instagram api business account required", "schedule instagram reels without a facebook page"],
    intro: [
      "Every scheduling tool, Outlly included, can only publish to an Instagram Business or Creator account. That is Meta's rule for its publishing API, not a plan limit, and the switch is free.",
      "Once the account is professional, connecting it to Outlly is a sign-in on Instagram's own page. There is no Facebook Page to create or link. This guide walks through both parts.",
    ],
    needs: ["An Instagram account you own.", "The Instagram app, to change the account type.", "A free Outlly account."],
    steps: [
      { name: "Switch to a professional account", text: "In the Instagram app: Settings, Account type and tools, Switch to professional account. Choose Creator (most individuals) or Business (brands)." },
      { name: "Skip the Facebook Page", text: "Instagram may offer to connect a Facebook Page during the switch. You can skip that step: Outlly connects through Instagram's own login and does not need a Page." },
      { name: "Open Connected accounts in Outlly", text: "Open Connected accounts (Workspace, in the sidebar) and choose Instagram. Outlly sends you to Instagram's sign-in." },
      { name: "Approve the permissions", text: "Allow publishing and reading insights so Outlly can post Reels and show their views. Tokens are stored encrypted." },
      { name: "Check the account", text: "Instagram connects the account you signed in with. It appears under Connected accounts, ready to receive Reels from Create." },
    ],
    faq: [
      { q: "Will switching to Creator change how my profile looks?", a: "You get a category label and insights; you can hide the category and the contact buttons. Followers and posts are unchanged." },
      { q: "Can I go back to a personal account?", a: "Yes, from the same settings. Scheduling through any tool stops working until you switch again." },
      { q: "Do I need a Facebook Page?", a: "No. Outlly connects through Instagram's own login, so a professional Instagram account is enough. Tools that connect through Facebook login need a Page linked to the account; Outlly does not use that route." },
    ],
    related: ["schedule-instagram-reels", "post-to-instagram-youtube-x-at-once", "ai-captions-hooks-hashtags"],
    updated: REVISED,
  },
];

export const GUIDE_SLUGS = GUIDES.map((g) => g.slug);
/** "3 December 2026" from the ISO date, for the page masthead. */
export const guideUpdated = (g: Guide) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(g.updated));
export const guideBySlug = (slug: string) => GUIDES.find((g) => g.slug === slug);

/** Every question on the page, the first heading included: the page's FAQPage data. */
export const guideQuestions = (g: Guide): GuideFaq[] => [...(g.answer ? [g.answer] : []), ...g.faq];

/** Words a visitor reads on the page (title and lists included): the indexing test wants at least 150. */
export const guideWordCount = (g: Guide) =>
  [g.title, ...g.intro, ...g.needs, ...g.steps.flatMap((s) => [s.name, s.text]), ...guideQuestions(g).flatMap((f) => [f.q, f.a])].join(" ").split(/\s+/).filter(Boolean).length;
