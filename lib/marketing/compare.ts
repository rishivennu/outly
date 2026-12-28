import { LINKEDIN_PAGES_NOTE } from "./product";
import { CELL_LABEL, CLIP_ROWS, CLIP_ROW_GROUPS, COMPETITORS, PAGE_ONLY_COMPETITORS, ROWS, ROW_GROUPS, type Cell, type Competitor, type Row } from "./comparison";

/*
 * R1358: the /compare pages ("Outlly vs Buffer" and so on). People who are choosing a tool search for
 * "buffer alternative" or "later vs ...", and Outlly had no page that answered them.
 *
 * Two kinds of text live here, kept apart on purpose:
 *  - The ROWS. Every yes, no, partly and note on a page is read straight from lib/marketing/comparison.ts, the same
 *    checked data as the table on the landing page, so the two can never disagree. The counts in the summary
 *    ("the same on 9 of 14 rows") are worked out from the rows too, never typed.
 *  - The WORDS around them (lead, short answer, who should pick which, questions). Hand-written, and held to the
 *    rows: nothing here says a competitor lacks something unless its row says "no" from that company's own page.
 *    A row that reads "Unverified" is described as not confirmed, never as missing.
 *
 * The pages say plainly where the other tool is the better choice. That is the point of them: a visitor who needs
 * TikTok, Pinterest or a team inbox should leave knowing Outlly is not for them. No prices are quoted (they change, and
 * Outlly's own limits are set in the admin); plan limits appear only where the competitor's page states them.
 *
 * Outlly's own plans are described as they are today, without numbers: the free plan covers any three platforms except X, X is
 * on paid plans with a monthly limit on X posts, team seats are on the higher plans. Every page says the X part
 * out loud (tests/round-1358). Nothing here says "start" or "sign up": sign-up is open today (waitlist mode went
 * off on 2026-12-04), but an admin can switch waitlist mode back on, and the page adds its own early-access line then.
 *
 * R1369: Publer is read on the same rows; OpusClip, a clipping tool, on CLIP_ROWS (its own rows, no price row). Neither
 * has a column in the landing table.
 *
 * R1374: Outlly publishes to Instagram, YouTube, X, Threads, Facebook and LinkedIn. TikTok is built and waits on
 * TikTok's approval of the Outlly app, so the pages say so wherever they say Outlly does not reach TikTok. The
 * networks a competitor has and Outlly lacks are now TikTok, Pinterest and the rest of that row.
 * R1469: Meta's review of the Outlly app is still open, so the paragraph about Outlly on each page says Threads and
 * Facebook access may be limited, and that LinkedIn company Pages need LinkedIn's separate approval.
 * R1599: Meta approved the Page permissions on 12-27 and the Threads app was published on 12-28, so only the LinkedIn
 * line is left.
 *
 * When comparison.ts is re-checked, read the words below against the new rows. tests/round-1358 fails if a page
 * names a network the competitor's row does not list, or if the hand-written verdicts disagree with the cells.
 */

export type CompareFaq = { q: string; a: string };
export type ComparePage = {
  /** URL part: /compare/<slug>. */
  slug: string;
  /** Competitor id in COMPETITORS. */
  id: string;
  /** The page heading. */
  h1: string;
  /** The whole <title>, at most 65 characters, with the brand in it already (no " · Outlly" suffix added). */
  title: string;
  /** Meta description, 50 to 160 characters. */
  description: string;
  /** The searches this page answers. */
  searches: string[];
  /** One or two sentences under the heading: the answer, both ways. */
  lead: string;
  /** "The short answer", after the generated sentence that counts the rows. */
  answer: string[];
  /** When the competitor is the better choice. Written first on the page. */
  pickThem: string[];
  pickOutlly: string[];
  faq: CompareFaq[];
};

const OUTLLY_ACCESS = LINKEDIN_PAGES_NOTE;

export const COMPARE_PAGES: ComparePage[] = [
  {
    slug: "outlly-vs-buffer",
    id: "buffer",
    h1: "Outlly vs Buffer",
    title: "Buffer alternative for short video: Outlly vs Buffer",
    description: "Outlly and Buffer compared row by row: publishing to Reels, Shorts, X, Threads, Facebook and LinkedIn, AI captions, analytics, inbox and free plans.",
    searches: ["buffer alternative", "buffer alternative for reels", "outlly vs buffer", "buffer for youtube shorts"],
    lead: "Buffer reaches more networks and has fuller analytics. Outlly does one job: one upload becomes posts on Instagram, YouTube, X, Threads, Facebook and LinkedIn, each with its own caption and its own result.",
    answer: [
      "Buffer is the wider tool. Besides the Facebook, LinkedIn and Threads publishing both tools have, it reaches networks Outlly does not (TikTok, Pinterest, Bluesky, Mastodon and Google Business Profile), its analytics keep up to two years of history on paid plans, its community inbox is on every plan, and its AI Assistant is described as unlimited, where Outlly's AI drafting has a monthly allowance.",
      `Outlly is the narrower one, on purpose. It is built for short video going out to Instagram, YouTube, X, Threads, Facebook and LinkedIn. You upload once, the caption, hook and hashtags are written for each destination, the Shorts title and description are drafted separately, and each destination reports its own result, so a failed X post can be retried without touching the Reel that already went out. Your source files stay in a media library, linked to the posts made from them. X is on Outlly's paid plans; the free plan covers any three platforms except X. ${OUTLLY_ACCESS}`,
    ],
    pickThem: [
      "You also post to TikTok, Pinterest, Bluesky or Mastodon. Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app.",
      "You want long analytics history. Outlly shows views and engagement per post where the platform shares them, and labels the gaps instead of filling them with zeros.",
      "You want a fuller community inbox. Outlly's inbox covers comments on your Instagram, YouTube, X and Threads posts, and direct messages for Instagram only.",
      "You want Reels, Shorts and X without moving up a plan for one of them. Buffer treats all three as channels like any other and charges per channel. In Outlly, X is on paid plans.",
    ],
    pickOutlly: [
      "You make short video and post it to some mix of Reels, Shorts, X, Threads, Facebook and LinkedIn.",
      "You want a tool built only for that job: the caption, hook and hashtags are written per destination from one upload, with a separate title and description for Shorts. Buffer's AI Assistant tailors a post to each platform as well.",
      "You want to see what happened on each destination and retry only the one that failed. Buffer's public pages do not say how it handles this.",
      "You want your source files kept in a media library and linked to the posts made from them. Buffer imports from Drive, Dropbox, OneDrive and Canva, and its pricing page lists no media library of its own.",
    ],
    faq: [
      { q: "Is Outlly a Buffer alternative?", a: "For a creator who posts short video to Instagram, YouTube, X, Threads, Facebook or LinkedIn, yes. For anyone who also needs TikTok, Pinterest, Bluesky or Mastodon, no: Buffer publishes to those and Outlly does not today. Outlly's TikTok publishing switches on once TikTok approves the Outlly app." },
      { q: "Does Buffer publish Reels and YouTube Shorts?", a: "Yes. Buffer's own pages list YouTube Shorts among the channels it publishes to, and automatic publishing for Instagram business and creator accounts. Outlly publishes both as well." },
      { q: "Which one has a free plan?", a: "Both. Buffer's free plan covers up to 3 channels with 10 scheduled posts per channel. Outlly's free plan covers any three platforms except X, with limits on posts, storage and AI captions; X is on its paid plans." },
    ],
  },
  {
    slug: "outlly-vs-metricool",
    id: "metricool",
    h1: "Outlly vs Metricool",
    title: "Metricool alternative for short video: Outlly vs Metricool",
    description: "Outlly and Metricool compared row by row: publishing to Reels, Shorts, X, Threads, Facebook and LinkedIn, AI captions, analytics, inbox and free plans.",
    searches: ["metricool alternative", "metricool alternative for reels", "outlly vs metricool", "metricool x add-on"],
    lead: "Metricool is the stronger tool for analytics and reports, and it reaches more networks. Outlly is built around one upload becoming a Reel, a Short, an X post and posts on Threads, Facebook and LinkedIn. Neither free plan includes X: Metricool sells it as an add-on, Outlly puts it in its paid plans.",
    answer: [
      "Metricool is built around measuring. Analytics and automated reports are the centre of the product and are on its free plan too, its AI assistant is listed from the free plan up, its planner has a post library and an image and video bank, and besides LinkedIn, Facebook and Threads, which both tools publish to, it reaches TikTok, Pinterest, Bluesky and Google Business Profile.",
      `Neither free plan includes X. Metricool sells X as a paid add-on; X is on Outlly's paid plans, with a monthly limit on X posts, and what X allows still depends on the X API tier behind the connection. Outlly's analytics are thinner: views and engagement per post, where the platform shares them. Its AI drafting has a monthly allowance on every plan. ${OUTLLY_ACCESS}`,
    ],
    pickThem: [
      "Analytics and reports are the main thing you need. They are the core of Metricool. Outlly's are per post, and partial.",
      "You also post to TikTok, Pinterest, Bluesky or Google Business Profile. Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app.",
      "You manage several brands and want reports for each. Metricool is a multi-brand planner with reporting at its centre.",
      "You want a full inbox product. Metricool lists one. Outlly's inbox covers comments on your Instagram, YouTube, X and Threads posts, and direct messages for Instagram only.",
    ],
    pickOutlly: [
      "X is one of your destinations and you would rather have it inside a plan than buy it as an add-on. Outlly's paid plans include X, with a monthly limit on X posts.",
      "You want a tool built only for that job: the caption, hook and hashtags are written per destination from one upload, with a separate title and description for Shorts. Metricool's planner also publishes one video optimised for Shorts, Reels and TikTok.",
      "You want to see what happened on each destination and retry only the one that failed. Metricool's public pages do not say how it handles this.",
    ],
    faq: [
      { q: "Is Outlly a Metricool alternative?", a: "For publishing short video to Instagram, YouTube, X, Threads, Facebook and LinkedIn, yes. For analytics, reports and networks such as TikTok and Pinterest, Metricool does more." },
      { q: "Can Metricool post to X?", a: "Yes, as a paid add-on. Metricool's pricing page says its free plan covers social networks except LinkedIn and Twitter, and lists access to the X add-on with its paid plans. Outlly's free plan leaves X out too; its paid plans include X, with a monthly limit on X posts." },
      { q: "Does Metricool have a free plan?", a: "Yes: one brand, every network except LinkedIn and X, and a limited number of scheduled posts. Outlly's free plan covers any three platforms except X, with limits on posts, storage and AI captions." },
    ],
  },
  {
    slug: "outlly-vs-later",
    id: "later",
    h1: "Outlly vs Later",
    title: "Later alternative for short video: Outlly vs Later",
    description: "Outlly and Later compared row by row: publishing to Reels, Shorts, X, Threads, Facebook and LinkedIn, AI captions, analytics, inbox and free plans.",
    searches: ["later alternative", "later alternative with x", "outlly vs later", "does later post to x"],
    lead: "Later is a visual planner built around Instagram, with TikTok, Pinterest and a Link in Bio page. It does not publish to X. Outlly publishes Reels, Shorts and X posts from one upload, and Threads, Facebook and LinkedIn posts too. Its free plan covers any three platforms except X, and X is on its paid plans.",
    answer: [
      "The clearest difference is X. Later's pricing page lists Instagram, Facebook, TikTok, Threads, YouTube, Pinterest, LinkedIn and Snapchat, and X is not among them. If X is one of your destinations, Later cannot be your only tool. X is on Outlly's paid plans.",
      `Later is the better fit for Instagram-first planning: a drag-and-drop calendar, an unlimited media library and a Link in Bio page with linked posts and email forms, plus TikTok, Pinterest and Snapchat, which Outlly does not reach. Its pricing page lists paid plans only. Outlly's free plan covers any three platforms except X. Both meter AI captions: Later in monthly credits, Outlly in a monthly allowance on every plan. ${OUTLLY_ACCESS}`,
    ],
    pickThem: [
      "You also post to TikTok, Pinterest or Snapchat. Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app.",
      "You want a Link in Bio page with linked posts and email sign-up forms. Outlly's link page has buttons and profile icons, with no linked posts or forms.",
      "You want Facebook or TikTok conversations in your inbox. Later lists Instagram, Facebook and TikTok conversations on its Growth and Scale plans. Outlly's inbox covers comments on your Instagram, YouTube, X and Threads posts, and direct messages for Instagram only.",
      "You do not post to X.",
    ],
    pickOutlly: [
      "X is one of your destinations. Later does not publish to it. Outlly does, on its paid plans.",
      "You post Reels and Shorts and want a free plan to do it on. Later's pricing page lists paid plans only.",
      "You want the caption, hook and hashtags written per destination from one upload, with a separate title and description for Shorts. Later's pricing page does not confirm whether the text can differ per profile.",
      "You want to see what happened on each destination and retry only the one that failed. Later's pricing page does not say how it handles this.",
    ],
    faq: [
      { q: "Is Outlly a Later alternative?", a: "If you post short video to X as well as Reels, Shorts, Threads, Facebook or LinkedIn, yes: of the two it is the one that reaches X, on its paid plans. If your work is Instagram-first with TikTok and Pinterest, or you want linked posts and email forms on your Link in Bio page, Later covers more of it." },
      { q: "Does Later post to X (Twitter)?", a: "Not according to its pricing page, which lists Instagram, Facebook, TikTok, Threads, YouTube, Pinterest, LinkedIn and Snapchat. Outlly publishes to X alongside Reels and Shorts, on its paid plans." },
      { q: "Does Later have a free plan?", a: "Its pricing page lists paid Starter, Growth and Scale plans only. Outlly's free plan covers any three platforms except X, with limits on posts, storage and AI captions." },
    ],
  },
  {
    slug: "outlly-vs-hootsuite",
    id: "hootsuite",
    h1: "Outlly vs Hootsuite",
    title: "Hootsuite alternative for short video: Outlly vs Hootsuite",
    description: "Outlly and Hootsuite compared row by row: publishing to Reels, Shorts, X, Threads, Facebook and LinkedIn, AI captions, analytics, inbox and free plans.",
    searches: ["hootsuite alternative", "hootsuite alternative for creators", "outlly vs hootsuite", "hootsuite free plan"],
    lead: "Hootsuite is a per-seat suite for organisations, with a message inbox, reports and approvals. Outlly is a smaller tool for creators posting short video to Instagram, YouTube, X, Threads, Facebook and LinkedIn. Its free plan covers any three platforms except X.",
    answer: [
      "Hootsuite does a great deal more than Outlly. Besides Facebook, LinkedIn and Threads, which both tools publish to, it reaches TikTok, WhatsApp and Pinterest, answers messages from one inbox from its Standard plan up, includes report templates and post performance reports, generates posts with AI on every plan, and adds approvals and internal collaboration on its Advanced plan. It is priced per user seat and has no free tier, only a 14-day trial.",
      `Outlly is for a different person: one creator with a video to get out. Instagram, YouTube, X, Threads, Facebook and LinkedIn are its destinations, the caption and title are drafted for each one, each destination reports its own result, and there is a free plan that covers any three platforms except X. X is on Outlly's paid plans, and AI drafting has a monthly allowance on every plan. ${OUTLLY_ACCESS}`,
    ],
    pickThem: [
      "You are a larger team or an organisation. Hootsuite is priced per user seat and has approvals and internal collaboration on its Advanced plan. Outlly keeps team seats to its higher plans.",
      "You need one inbox for messages on several networks. Outlly's inbox covers comments on your Instagram, YouTube, X and Threads posts, and direct messages for Instagram only.",
      "You also post to TikTok, WhatsApp or Pinterest. Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app.",
      "You need report templates or customisable reports. Outlly shows views and engagement per post, where the platform shares them.",
    ],
    pickOutlly: [
      "You are a creator posting short video to Instagram, YouTube, X, Threads, Facebook or LinkedIn.",
      "You post Reels and Shorts and want a free plan rather than a 14-day trial.",
      "You want a tool built only for that job: the caption, hook and hashtags are written per destination from one upload, with a separate title and description for Shorts. Hootsuite lets you customise a post for each network as well.",
      "You want to see what happened on each destination and retry only the one that failed. Hootsuite's public pages do not say how it handles this.",
    ],
    faq: [
      { q: "Is Outlly a Hootsuite alternative?", a: "Only in a narrow case: a creator who posts short video to Instagram, YouTube, X, Threads, Facebook or LinkedIn. Larger teams, and anyone who needs TikTok, WhatsApp, Pinterest, a message inbox or report templates, should look at Hootsuite." },
      { q: "Does Hootsuite have a free plan?", a: "Its plans page shows a free 14-day trial on every plan and no free tier. Outlly's free plan covers any three platforms except X, with limits on posts, storage and AI captions; X is on its paid plans." },
      { q: "Does Hootsuite publish YouTube Shorts?", a: "Yes. Hootsuite's help centre says videos, shorts and posts can be published or scheduled to a YouTube channel. Outlly publishes Shorts too, with the title and description drafted separately from the social caption." },
    ],
  },
  {
    slug: "outlly-vs-publer",
    id: "publer",
    h1: "Outlly vs Publer",
    title: "Publer alternative for short video: Outlly vs Publer",
    description: "Outlly and Publer compared row by row: publishing to Reels, Shorts, X, Threads, Facebook and LinkedIn, AI captions, analytics, inbox and free plans.",
    searches: ["publer alternative", "publer alternative for reels", "outlly vs publer", "publer for youtube shorts"],
    lead: "Publer reaches more networks and adds post recycling, posting from RSS feeds and a link in bio page. Outlly does one job: one upload becomes posts on Instagram, YouTube, X, Threads, Facebook and LinkedIn, each with its own caption and its own result.",
    answer: [
      "Publer is the wider scheduler. Besides Instagram, YouTube, X, Threads, Facebook and LinkedIn, which both tools publish to, it reaches TikTok, Pinterest, Bluesky, Mastodon, Google Business, Telegram and WordPress. It schedules in bulk from a CSV file, recycles posts, reads RSS feeds, adds first comments and has a link in bio page. Its AI Assist drafts text and images, customises a post for each platform and reads your post analytics to suggest what to try next.",
      `On the rows below the two are closer than that list suggests. Neither free plan includes X: Publer connects X accounts on its paid plans, and X is on Outlly's paid plans, with a monthly limit on X posts. Both customise a post per platform, both have a calendar, and both keep approvals for paid plans. Outlly's AI drafting has a monthly allowance on every plan, and its analytics are per post, where the platform shares them; Publer keeps its insights and reports for the Business plan. Outlly keeps your source files in a media library on every plan, where Publer lists its media library among its paid features. ${OUTLLY_ACCESS}`,
    ],
    pickThem: [
      "You also post to TikTok, Pinterest, Bluesky or Mastodon. Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app.",
      "You recycle posts on a timer or post from RSS feeds. Publer lists both, and Outlly does neither; its bulk planner reads a CSV file for up to ten videos at a time.",
      "You want AI Assist without a monthly allowance. Publer lists unlimited AI prompts on its Business plan; Outlly meters AI drafting on every plan.",
    ],
    pickOutlly: [
      "You make short video and post it to some mix of Reels, Shorts, X, Threads, Facebook and LinkedIn.",
      "You want a tool built only for that job: the caption, hook and hashtags are written per destination from one upload, with a separate title and description for Shorts. Publer customises a post per platform as well.",
      "You want to see what happened on each destination and retry only the one that failed. Publer's public pages do not say how it handles this.",
      "You want comments on your Instagram, YouTube, X and Threads posts in one inbox, with Instagram direct messages next to them. Publer's pricing and feature pages list no inbox, so we could not confirm one.",
    ],
    faq: [
      { q: "Is Outlly a Publer alternative?", a: "For a creator who posts short video to Instagram, YouTube, X, Threads, Facebook or LinkedIn, yes. For anyone who also needs TikTok, Pinterest, Bluesky or Mastodon, or bulk CSV scheduling, no: Publer does those and Outlly does not today. Outlly's TikTok publishing switches on once TikTok approves the Outlly app." },
      { q: "Can Publer post to X on its free plan?", a: "No. Publer's pricing page says it can only support X accounts on a paid subscription, and its free plan covers 3 social accounts except X. Outlly is the same: its free plan covers any three platforms except X, and X is on its paid plans, with a monthly limit on X posts." },
      { q: "Does Publer publish Reels and YouTube Shorts?", a: "Yes. Publer's pricing page lists all post types, including YouTube Shorts and Instagram Reels. Outlly publishes both too, with the Shorts title and description drafted separately from the social caption." },
    ],
  },
  {
    slug: "outlly-vs-opusclip",
    id: "opusclip",
    h1: "Outlly vs OpusClip",
    title: "OpusClip alternative for short video: Outlly vs OpusClip",
    description: "Outlly and OpusClip compared row by row for turning a long video into Reels and Shorts: import, clip finding, captions, reframing, editing and posting.",
    searches: ["opusclip alternative", "opus clip alternative", "opusclip alternative with scheduling", "outlly vs opusclip"],
    lead: "OpusClip is the deeper clipping tool: it imports from a link, gives clips a virality score and animates captions with emoji and keyword highlights. Outlly finds the moments in a video you upload, frames and captions them, and posts the clip to Reels, Shorts, X, Threads, Facebook and LinkedIn from the same place.",
    answer: [
      "OpusClip does more of the clipping itself. It takes a local file of up to 10 GB (30 GB on Pro), a public MP4 link on Pro, or a YouTube import. It finds clips with ClipAnything, topic search or a prompt, gives each clip a virality score from its Starter plan, and animates captions in more than 20 languages with emoji and keyword highlights. Its editor, from Starter up, adds B-roll and removes filler words and silences. It also posts to TikTok, which Outlly does not reach until TikTok approves the Outlly app.",
      `Outlly is a publishing tool with a clipper in it. You upload a video, it proposes moments, each with the reason it was picked, and frames each clip on the faces it finds, or as a crop, a blurred pillarbox or a split screen. You trim, reframe and edit the subtitle lines, then the clip opens in Create, where the caption, hook and hashtags are written per destination and it posts to Reels, Shorts, X, Threads, Facebook and LinkedIn. Comments come back to one inbox, with Instagram direct messages next to them. The free plan finds the moments and exports clips from the browser tab; clips made on Outlly's servers are on paid plans, and X is on Outlly's paid plans too.`,
    ],
    pickThem: [
      "You start from a YouTube link or a file hosted somewhere else. OpusClip imports from a link; Outlly needs the video uploaded.",
      "You want a virality score on each clip. Outlly gives each moment a stated reason, and no score.",
      "You want animated captions with emoji and keyword highlights. Outlly draws whole caption lines in three styles, with no word-by-word animation.",
      "You want B-roll and filler-word removal in the editor, or you also post to TikTok. OpusClip has both; Outlly does not publish to TikTok today, and switches it on once TikTok approves the Outlly app.",
    ],
    pickOutlly: [
      "You want the clip and the post in one place: the moments are found, framed and captioned, then the same clip goes to Reels, Shorts, X, Threads, Facebook and LinkedIn with a caption written for each.",
      "You want to post Reels and Shorts on a free plan. OpusClip lists auto posting from its Starter plan; Outlly's free plan publishes to any three platforms except X.",
      "You want to trim, reframe and edit subtitles before you pay. OpusClip's free plan says no editing; Outlly's editor is part of the clipper on its free plan, which exports from the browser tab.",
      "You want comments on your clips in one inbox. OpusClip's pricing and help pages list no comment inbox, so we could not confirm one.",
    ],
    faq: [
      { q: "Is Outlly an OpusClip alternative?", a: "If you want clips cut from your own uploads and posted to Reels, Shorts, X, Threads, Facebook and LinkedIn from the same tool, yes. If you need link import, a virality score, animated captions, B-roll or TikTok today, OpusClip does more." },
      { q: "Does Outlly have a virality score?", a: "No. Each moment Outlly proposes comes with the reason it was picked, not a score. OpusClip lists a virality score from its Starter plan." },
      { q: "Which one has a free plan?", a: "Both. OpusClip's free plan gives 60 credits a month, with a watermark and no editing. Outlly's free plan covers any three platforms except X, finds the moments and exports clips from the browser tab; clips made on Outlly's servers and X are on its paid plans." },
    ],
  },
];

/**
 * Shown under "Choose Outlly if" and in the closing box while the waitlist is on: sign-up is closed then, so the
 * page says how to get in rather than leave "free plan" to read as "start today". Same promise as the waitlist page.
 */
export const EARLY_ACCESS = "Outlly is in early access and lets creators in a few at a time. Join the waitlist and your invite arrives by email.";

export const COMPARE_SLUGS = COMPARE_PAGES.map((p) => p.slug);
export const compareBySlug = (slug: string) => COMPARE_PAGES.find((p) => p.slug === slug);

/** The competitor a page is about. Every page has one (tests/round-1358), so this never returns undefined in practice. */
const ALL_COMPETITORS = [...COMPETITORS, ...PAGE_ONLY_COMPETITORS];
export const competitorOf = (p: ComparePage): Competitor => ALL_COMPETITORS.find((c) => c.id === p.id) ?? COMPETITORS[0];

/** ISO date the rows were last read against the competitors' pages: the newest `lastVerified`. Also the sitemap's lastModified. */
export const compareUpdated = () => ALL_COMPETITORS.map((c) => c.lastVerified).sort().at(-1) ?? "2026-12-03";

/** "3 December 2026". */
export const longDate = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

export type CompareRow = { feature: string; detail?: string; outlly: Row["outly"]; them: { value: Cell; note?: string } };

/** The rows and groups a competitor is compared on. */
export function rowSetOf(id: string): { rows: Row[]; groups: { label: string; rows: number }[] } {
  return ALL_COMPETITORS.find((c) => c.id === id)?.rows === "clipping" ? { rows: CLIP_ROWS, groups: CLIP_ROW_GROUPS } : { rows: ROWS, groups: ROW_GROUPS };
}

/** One competitor's rows next to Outlly's, in the table's own groups. */
export function compareGroups(id: string): { label: string; rows: CompareRow[] }[] {
  const set = rowSetOf(id);
  let at = 0;
  return set.groups.map((g) => {
    const rows = set.rows.slice(at, at + g.rows).map((r) => ({ feature: r.feature, detail: r.detail, outlly: r.outly, them: r.cells[id] ?? { value: "unknown" as Cell } }));
    at += g.rows;
    return { label: g.label, rows };
  });
}

const RANK: Record<Cell, number | null> = { yes: 2, partial: 1, no: 0, unknown: null };

/**
 * The rows sorted by who does more. A row the competitor's pages do not confirm goes to `unverified` and counts
 * for nobody: an unknown is never scored as a win for Outlly.
 */
export function tally(id: string) {
  const rows = compareGroups(id).flatMap((g) => g.rows);
  const out = { same: [] as CompareRow[], them: [] as CompareRow[], outlly: [] as CompareRow[], unverified: [] as CompareRow[], total: rows.length };
  for (const r of rows) {
    const a = RANK[r.outlly.value];
    const b = RANK[r.them.value];
    if (a === null || b === null) out.unverified.push(r);
    else if (a === b) out.same.push(r);
    else (a > b ? out.outlly : out.them).push(r);
  }
  return out;
}

const NUM = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen"];
const num = (n: number) => NUM[n] ?? String(n);
const rowsWord = (n: number) => `${num(n)} ${n === 1 ? "row" : "rows"}`;

/** The counted sentence that opens "The short answer", worked out from the rows so it cannot drift from them. */
export function tallySentence(p: ComparePage) {
  const t = tally(p.id);
  const name = competitorOf(p).name;
  const some = (n: number) => (n === 0 ? "none" : num(n)); // "does more on none", never "on no"
  const parts = [`Of the ${num(t.total)} rows below, Outlly and ${name} give the same answer on ${num(t.same.length)}.`, `${name} does more on ${some(t.them.length)} and Outlly does more on ${some(t.outlly.length)}.`];
  if (t.unverified.length) parts.push(`${rowsWord(t.unverified.length).replace(/^./, (c) => c.toUpperCase())} could not be confirmed on ${name}'s public pages, so ${t.unverified.length === 1 ? "it counts" : "they count"} for neither.`);
  return parts.join(" ");
}

/** The closing question every page carries, with the competitor's name and the date the rows were read. */
export function checkedFaq(p: ComparePage): CompareFaq {
  const c = competitorOf(p);
  return {
    q: "How was this comparison checked?",
    a: `Every row was read against ${c.name}'s own pricing, feature and help pages on ${longDate(c.lastVerified)}; the pages are linked under Sources. Where a page did not say, the row reads ${CELL_LABEL.unknown}, which does not mean the feature is missing. These products change often, so check the source before you rely on a row.`,
  };
}

/** Every question on a page: its own, then how it was checked. */
export const compareFaq = (p: ComparePage): CompareFaq[] => [...p.faq, checkedFaq(p)];

/** Words of server-rendered text on a page (tests hold each one above 300, so no page is thin). */
export const compareWordCount = (p: ComparePage) =>
  [
    p.h1,
    p.lead,
    tallySentence(p),
    ...p.answer,
    ...p.pickThem,
    ...p.pickOutlly,
    ...compareGroups(p.id).flatMap((g) => g.rows.flatMap((r) => [r.feature, r.detail ?? "", r.outlly.note ?? "", r.them.note ?? ""])),
    ...compareFaq(p).flatMap((f) => [f.q, f.a]),
  ]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
