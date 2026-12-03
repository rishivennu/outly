import { CELL_LABEL, COMPETITORS, ROWS, ROW_GROUPS, type Cell, type Competitor, type Row } from "./comparison";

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
 * LinkedIn or a team inbox should leave knowing Outlly is not for them. No prices are quoted (they change, and
 * Outlly's own limits are set in the admin); plan limits appear only where the competitor's page states them.
 *
 * Outlly's own plans are described as they are today, without numbers: the free plan covers Reels and Shorts, X is
 * on paid plans with a monthly limit on X posts, team seats are on the higher plans. Every page says the X part
 * out loud (tests/round-1358). Nothing here says "start" or "sign up": the site may be in waitlist mode, and the
 * page adds its own early-access line then.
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

export const COMPARE_PAGES: ComparePage[] = [
  {
    slug: "outlly-vs-buffer",
    id: "buffer",
    h1: "Outlly vs Buffer",
    title: "Buffer alternative for short video: Outlly vs Buffer",
    description: "Outlly and Buffer compared row by row: Reels, Shorts and X publishing, AI captions, analytics, inbox and free plans, checked against Buffer's own pages.",
    searches: ["buffer alternative", "buffer alternative for reels", "outlly vs buffer", "buffer for youtube shorts"],
    lead: "Buffer reaches more networks and has fuller analytics. Outlly does one job: one upload becomes a Reel, a Short and an X post, each with its own caption and its own result.",
    answer: [
      "Buffer is the wider tool. It publishes to networks Outlly does not reach (Facebook, LinkedIn, TikTok, Pinterest, Threads, Bluesky, Mastodon and Google Business Profile), its analytics keep up to two years of history on paid plans, its community inbox is on every plan, and its AI Assistant is described as unlimited, where Outlly's AI drafting has a monthly allowance.",
      "Outlly is the narrower one, on purpose. It is built for short video going to three places. You upload once, the caption, hook and hashtags are written for each destination, the Shorts title and description are drafted separately, and each destination reports its own result, so a failed X post can be retried without touching the Reel that already went out. Your source files stay in a media library, linked to the posts made from them. X is on Outlly's paid plans; the free plan covers Reels and Shorts.",
    ],
    pickThem: [
      "You also post to LinkedIn, TikTok, Facebook, Pinterest, Threads, Bluesky or Mastodon. Outlly connects to none of them today.",
      "You want long analytics history. Outlly shows views and engagement per post where the platform shares them, and labels the gaps instead of filling them with zeros.",
      "You want a fuller community inbox. Outlly's inbox covers comments on your Reels, Shorts and X posts, and has no DMs.",
      "You want Reels, Shorts and X without moving up a plan for one of them. Buffer treats all three as channels like any other and charges per channel. In Outlly, X is on paid plans.",
    ],
    pickOutlly: [
      "You make short video and post it to Reels, Shorts and X, and nowhere else.",
      "You want a tool built only for that job: the caption, hook and hashtags are written per destination from one upload, with a separate title and description for Shorts. Buffer's AI Assistant tailors a post to each platform as well.",
      "You want to see what happened on each destination and retry only the one that failed. Buffer's public pages do not say how it handles this.",
      "You want your source files kept in a media library and linked to the posts made from them. Buffer imports from Drive, Dropbox, OneDrive and Canva, and its pricing page lists no media library of its own.",
    ],
    faq: [
      { q: "Is Outlly a Buffer alternative?", a: "For a creator who posts short video to Instagram Reels, YouTube Shorts and X, yes. For anyone who also needs LinkedIn, TikTok, Facebook, Pinterest, Threads, Bluesky or Mastodon, no: Buffer publishes to those and Outlly does not." },
      { q: "Does Buffer publish Reels and YouTube Shorts?", a: "Yes. Buffer's own pages list YouTube Shorts among the channels it publishes to, and automatic publishing for Instagram business and creator accounts. Outlly publishes both as well." },
      { q: "Which one has a free plan?", a: "Both. Buffer's free plan covers up to 3 channels with 10 scheduled posts per channel. Outlly's free plan covers Reels and Shorts, with limits on posts, storage and AI captions; X is on its paid plans." },
    ],
  },
  {
    slug: "outlly-vs-metricool",
    id: "metricool",
    h1: "Outlly vs Metricool",
    title: "Metricool alternative for short video: Outlly vs Metricool",
    description: "Outlly and Metricool compared row by row: Reels, Shorts and X publishing, AI captions, analytics, inbox and free plans, checked on Metricool's own pages.",
    searches: ["metricool alternative", "metricool alternative for reels", "outlly vs metricool", "metricool x add-on"],
    lead: "Metricool is the stronger tool for analytics and reports, and it reaches more networks. Outlly is built around one upload becoming a Reel, a Short and an X post. Neither free plan includes X: Metricool sells it as an add-on, Outlly puts it in its paid plans.",
    answer: [
      "Metricool is built around measuring. Analytics and automated reports are the centre of the product and are on its free plan too, its AI assistant is listed from the free plan up, its planner has a post library and an image and video bank, and it reaches LinkedIn, Facebook, TikTok, Pinterest, Threads, Bluesky and Google Business Profile.",
      "Neither free plan includes X. Metricool sells X as a paid add-on; X is on Outlly's paid plans, with a monthly limit on X posts, and what X allows still depends on the X API tier behind the connection. Outlly's analytics are thinner: views and engagement per post, where the platform shares them. Its AI drafting has a monthly allowance on every plan.",
    ],
    pickThem: [
      "Analytics and reports are the main thing you need. They are the core of Metricool. Outlly's are per post, and partial.",
      "You also post to LinkedIn, Facebook, TikTok, Pinterest, Threads or Bluesky. Outlly connects to none of them today.",
      "You manage several brands and want reports for each. Metricool is a multi-brand planner with reporting at its centre.",
      "You want a full inbox product. Metricool lists one. Outlly's inbox covers comments on your Reels, Shorts and X posts, and has no DMs.",
    ],
    pickOutlly: [
      "X is one of your three destinations and you would rather have it inside a plan than buy it as an add-on. Outlly's paid plans include X, with a monthly limit on X posts.",
      "You want a tool built only for that job: the caption, hook and hashtags are written per destination from one upload, with a separate title and description for Shorts. Metricool's planner also publishes one video optimised for Shorts, Reels and TikTok.",
      "You want to see what happened on each destination and retry only the one that failed. Metricool's public pages do not say how it handles this.",
    ],
    faq: [
      { q: "Is Outlly a Metricool alternative?", a: "For publishing short video to Reels, Shorts and X, yes. For analytics, reports and the longer list of networks, Metricool does more." },
      { q: "Can Metricool post to X?", a: "Yes, as a paid add-on. Metricool's pricing page says its free plan covers social networks except LinkedIn and Twitter, and lists access to the X add-on with its paid plans. Outlly's free plan leaves X out too; its paid plans include X, with a monthly limit on X posts." },
      { q: "Does Metricool have a free plan?", a: "Yes: one brand, every network except LinkedIn and X, and a limited number of scheduled posts. Outlly's free plan covers Reels and Shorts, with limits on posts, storage and AI captions." },
    ],
  },
  {
    slug: "outlly-vs-later",
    id: "later",
    h1: "Outlly vs Later",
    title: "Later alternative for short video: Outlly vs Later",
    description: "Outlly and Later compared row by row: Reels, Shorts and X publishing, AI captions, analytics, inbox and free plans, checked against Later's own pricing page.",
    searches: ["later alternative", "later alternative with x", "outlly vs later", "does later post to x"],
    lead: "Later is a visual planner built around Instagram, with TikTok, Pinterest and a Link in Bio page. It does not publish to X. Outlly publishes Reels, Shorts and X posts from one upload. Its free plan covers Reels and Shorts, and X is on its paid plans.",
    answer: [
      "The clearest difference is X. Later's pricing page lists Instagram, Facebook, TikTok, Threads, YouTube, Pinterest, LinkedIn and Snapchat, and X is not among them. If X is one of your destinations, Later cannot be your only tool. X is on Outlly's paid plans.",
      "Later is the better fit for Instagram-first planning: a drag-and-drop calendar, an unlimited media library and a Link in Bio page, plus TikTok, Pinterest, LinkedIn and Snapchat, none of which Outlly reaches. Its pricing page lists paid plans only. Outlly has a free plan for Reels and Shorts. Both meter AI captions: Later in monthly credits, Outlly in a monthly allowance on every plan.",
    ],
    pickThem: [
      "You also post to TikTok, Pinterest, LinkedIn, Facebook, Threads or Snapchat. Outlly connects to none of them today.",
      "You want a Link in Bio page from the same tool. Outlly does not have one.",
      "You want conversations in your inbox. Later lists Instagram, Facebook and TikTok conversations on its Growth and Scale plans. Outlly's inbox is comments only, with no DMs.",
      "You do not post to X.",
    ],
    pickOutlly: [
      "X is one of your destinations. Later does not publish to it. Outlly does, on its paid plans.",
      "You post Reels and Shorts and want a free plan to do it on. Later's pricing page lists paid plans only.",
      "You want the caption, hook and hashtags written per destination from one upload, with a separate title and description for Shorts. Later's pricing page does not confirm whether the text can differ per profile.",
      "You want to see what happened on each destination and retry only the one that failed. Later's pricing page does not say how it handles this.",
    ],
    faq: [
      { q: "Is Outlly a Later alternative?", a: "If you post short video to Reels, Shorts and X, yes: of the two it is the one that reaches X, on its paid plans. If your work is Instagram-first with TikTok, Pinterest and a Link in Bio page, Later covers more of it." },
      { q: "Does Later post to X (Twitter)?", a: "Not according to its pricing page, which lists Instagram, Facebook, TikTok, Threads, YouTube, Pinterest, LinkedIn and Snapchat. Outlly publishes to X alongside Reels and Shorts, on its paid plans." },
      { q: "Does Later have a free plan?", a: "Its pricing page lists paid Starter, Growth and Scale plans only. Outlly has a free plan for Reels and Shorts, with limits on posts, storage and AI captions." },
    ],
  },
  {
    slug: "outlly-vs-hootsuite",
    id: "hootsuite",
    h1: "Outlly vs Hootsuite",
    title: "Hootsuite alternative for short video: Outlly vs Hootsuite",
    description: "Outlly and Hootsuite compared row by row: Reels, Shorts and X publishing, AI captions, analytics, inbox and free plans, checked on Hootsuite's own pages.",
    searches: ["hootsuite alternative", "hootsuite alternative for creators", "outlly vs hootsuite", "hootsuite free plan"],
    lead: "Hootsuite is a per-seat suite for organisations, with a message inbox, reports and approvals. Outlly is a smaller tool for creators posting short video to Reels, Shorts and X. Its free plan covers Reels and Shorts.",
    answer: [
      "Hootsuite does a great deal more than Outlly. It reaches Facebook, LinkedIn, TikTok, Threads, WhatsApp and Pinterest, answers messages from one inbox on every plan, includes report templates and post performance reports, generates posts with AI on every plan, and adds approvals and internal collaboration on its Advanced plan. It is priced per user seat and has no free tier, only a 14-day trial.",
      "Outlly is for a different person: one creator with a video to get out. Reels, Shorts and X are the only destinations, the caption and title are drafted for each one, each destination reports its own result, and there is a free plan for Reels and Shorts. X is on Outlly's paid plans, and AI drafting has a monthly allowance on every plan.",
    ],
    pickThem: [
      "You are a larger team or an organisation. Hootsuite is priced per user seat and has approvals and internal collaboration on its Advanced plan. Outlly keeps team seats to its higher plans.",
      "You need an inbox for messages, not only comments. Outlly's inbox covers comments on your Reels, Shorts and X posts, and has no DMs.",
      "You also post to Facebook, LinkedIn, TikTok, Threads, WhatsApp or Pinterest. Outlly connects to none of them today.",
      "You need report templates or customisable reports. Outlly shows views and engagement per post, where the platform shares them.",
    ],
    pickOutlly: [
      "You are a creator posting short video to Reels, Shorts and X.",
      "You post Reels and Shorts and want a free plan rather than a 14-day trial.",
      "You want a tool built only for that job: the caption, hook and hashtags are written per destination from one upload, with a separate title and description for Shorts. Hootsuite lets you customise a post for each network as well.",
      "You want to see what happened on each destination and retry only the one that failed. Hootsuite's public pages do not say how it handles this.",
    ],
    faq: [
      { q: "Is Outlly a Hootsuite alternative?", a: "Only in a narrow case: a creator who posts short video to Reels, Shorts and X. Larger teams, and anyone who needs more networks, a message inbox or report templates, should look at Hootsuite." },
      { q: "Does Hootsuite have a free plan?", a: "Its plans page shows a free 14-day trial on every plan and no free tier. Outlly has a free plan for Reels and Shorts, with limits on posts, storage and AI captions; X is on its paid plans." },
      { q: "Does Hootsuite publish YouTube Shorts?", a: "Yes. Hootsuite's help centre says videos, shorts and posts can be published or scheduled to a YouTube channel. Outlly publishes Shorts too, with the title and description drafted separately from the social caption." },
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
export const competitorOf = (p: ComparePage): Competitor => COMPETITORS.find((c) => c.id === p.id) ?? COMPETITORS[0];

/** ISO date the rows were last read against the competitors' pages: the newest `lastVerified`. Also the sitemap's lastModified. */
export const compareUpdated = () => COMPETITORS.map((c) => c.lastVerified).sort().at(-1) ?? "2026-12-03";

/** "3 December 2026". */
export const longDate = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

export type CompareRow = { feature: string; detail?: string; outlly: Row["outly"]; them: { value: Cell; note?: string } };

/** One competitor's rows next to Outlly's, in the table's own groups. */
export function compareGroups(id: string): { label: string; rows: CompareRow[] }[] {
  let at = 0;
  return ROW_GROUPS.map((g) => {
    const rows = ROWS.slice(at, at + g.rows).map((r) => ({ feature: r.feature, detail: r.detail, outlly: r.outly, them: r.cells[id] ?? { value: "unknown" as Cell } }));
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

const NUM = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen"];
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
