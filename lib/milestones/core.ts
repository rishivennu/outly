/*
 * R1623: milestones, pure. Which counts are worth telling a creator about, what may honestly be said about when a count
 * was passed, and the words. Nothing here reads a clock, a database or a platform, so every sentence is unit-tested.
 *
 * Two rules hold everywhere:
 *  - a number in a notice is a number the platform reported, or a ratio of two such numbers with enough posts behind it;
 *  - Outlly reads a post every few minutes at best, so the moment a count was passed is only known to lie between two
 *    reads. "Within its first 2 hours" is always true. "In 2 hours" is said only when both reads round to the same time.
 */
import { FORMAT_LABEL, type PostFormat } from "../formats";
import { PLATFORM_META, isPlatform } from "../domain";

export const POST_METRICS = ["views", "likes", "comments", "shares", "saves"] as const;
export type PostMetric = (typeof POST_METRICS)[number];
export type MilestoneMetric = PostMetric | "followers";

export const STEPS: Record<MilestoneMetric, readonly number[]> = {
  views: [100, 500, 1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 5_000_000, 10_000_000],
  likes: [50, 100, 500, 1_000, 5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000],
  comments: [25, 100, 500, 1_000, 5_000, 10_000],
  shares: [25, 100, 500, 1_000, 5_000, 10_000, 50_000],
  saves: [25, 100, 500, 1_000, 5_000, 10_000, 50_000],
  followers: [100, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 5_000_000],
};

/** How a creator wants view milestones: Outlly picks, every step, or only the steps they ticked. */
export const MILESTONE_MODES = ["smart", "all", "custom"] as const;
export type MilestoneMode = (typeof MILESTONE_MODES)[number];
export type MilestonePrefs = { mode: MilestoneMode; views: number[] };

export const shortCount = (n: number): string => {
  const cut = (v: number, unit: string) => `${v >= 100 ? Math.floor(v) : Math.floor(v * 10) / 10}${unit}`;
  if (n >= 1_000_000) return cut(n / 1_000_000, "M");
  if (n >= 1_000) return n / 1_000 >= 999.95 ? "999K" : cut(n / 1_000, "K");
  return String(Math.floor(n));
};
export const fullCount = (n: number) => Math.floor(n).toLocaleString("en-US");

/** Steps between two reads, lowest first. */
export const passed = (metric: MilestoneMetric, before: number, after: number) => STEPS[metric].filter((s) => before < s && after >= s);

/**
 * Is this step worth a notice to this creator? Smart mode leaves out what is ordinary for the account: somebody whose
 * posts usually reach 16,000 views is not told about 100, 500 and 1,000 on every one of them. `usual` is the account's
 * median, or null with too few posts to know, when every step counts.
 */
export function wanted(metric: MilestoneMetric, step: number, prefs: MilestonePrefs, usual: number | null) {
  if (metric === "views" && prefs.mode === "custom") return prefs.views.includes(step);
  if (metric === "views" && prefs.mode === "all") return true;
  if (metric === "followers") return true;
  return usual === null || step >= usual / 2;
}

export const median = (v: number[]): number | null => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Fewer posts than this say nothing about what is usual. */
export const ENOUGH = 5;
export const usualOf = (totals: number[]) => (totals.length >= ENOUGH ? median(totals) : null);

export type Read = { at: number; total: number };
/**
 * How many views a post had at one age, from the reads on either side of it (a straight line between them). Null when
 * nothing was read after that age, or the first read came so late that the start is unknown.
 */
export function atAge(reads: Read[], publishedAt: number, ageMs: number): number | null {
  const t = publishedAt + ageMs;
  let a: Read = { at: publishedAt, total: 0 };
  for (const r of reads) {
    if (r.at < t) {
      a = r;
      continue;
    }
    // A gap much longer than the age itself would turn a guess into a figure.
    if (r.at - a.at > Math.max(6 * 3600_000, ageMs)) return null;
    return r.at === a.at ? r.total : a.total + ((r.total - a.total) * (t - a.at)) / (r.at - a.at);
  }
  return null;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A duration in the words people use. Rounds up, so "within its first N" is never too short. */
export function span(ms: number): string {
  const n = (v: number, one: string) => `${v} ${one}${v === 1 ? "" : "s"}`;
  const m = Math.max(1, Math.ceil(ms / MIN));
  if (m < 60) return n(m, "minute");
  const h = Math.ceil(ms / HOUR);
  if (h < 48) return n(h, "hour");
  const d = Math.ceil(ms / DAY);
  if (d < 14) return n(d, "day");
  const w = Math.ceil(d / 7);
  return w < 9 ? n(w, "week") : n(Math.ceil(d / 30), "month");
}

export type Timing = { text: string; exact: boolean } | null;
/** `prevReadAt` is the last read that was still under the count; null when this is the first read of the post. */
export function timing(publishedAt: number | null, prevReadAt: number | null, now: number): Timing {
  if (!publishedAt || now <= publishedAt) return null;
  const hi = now - publishedAt;
  const lo = prevReadAt && prevReadAt > publishedAt ? prevReadAt - publishedAt : null;
  if (lo !== null && span(lo) === span(hi)) return { text: `in ${span(hi)}`, exact: true };
  return { text: `within its first ${span(hi)}`.replace("first 1 ", "first "), exact: false };
}

export type Shape = { duration: number | null; width: number | null; height: number | null };
/** YouTube files a video under Shorts when it is upright or square and at most 3 minutes. Unknown = not called one. */
export const isShort = (s: Shape | null | undefined) => !!s?.width && !!s.height && s.height >= s.width && s.duration !== null && s.duration > 0 && s.duration <= 180;

/** What the post is called on its platform: a video on Instagram is a Reel, a photo is a photo. */
export function nounOf(platform: string, format: string | null | undefined, shape?: Shape | null): string {
  const f = (format || "video") as PostFormat;
  if (f === "video") return platform === "facebook" || platform === "instagram" ? "Reel" : platform === "youtube" ? (isShort(shape) ? "Short" : "video") : platform === "tiktok" ? "TikTok" : "post";
  if (f === "text") return "post";
  return (FORMAT_LABEL[f] ?? "post").toLowerCase();
}
export const platformName = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);

export type Totals = Partial<Record<PostMetric, number>>;
export type PostContext = {
  platform: string;
  format: string | null;
  shape?: Shape | null;
  title: string;
  /** The account, already formatted ("@bizwithrishi" or a channel name). */
  handle: string;
  firstName: string;
  publishedAt: number | null;
  /** The last read before this one; null when this is the first. */
  prevReadAt: number | null;
  now: number;
};
export type History = {
  /** Median totals of the account's other recent posts; null with fewer than ENOUGH. */
  usual: Record<PostMetric, number | null>;
  /** Most views of any other post: in the last 30 days, and of all Outlly has tracked. Null = nothing to beat. */
  best30: number | null;
  bestAll: number | null;
  /** The account's usual views at this post's age; null when unknown. */
  paceUsual: number | null;
};
/** Things already said about this post, by key suffix. */
export type Said = ReadonlySet<string>;

export type Found = { key: string; metric: PostMetric | "pace" | "record"; threshold: number; value: number };
export type PostNotice = { kind: "milestone" | "engagement_milestone" | "record" | "trending"; title: string; body: string; found: Found };
export type Verdict = { notice: PostNotice | null; /** Everything passed in this read, the notice's own included. */ found: Found[]; /** Passed, but not wanted at this creator's level. */ quiet: Found[]; /** Both reads round to the same time, so the time said is the time it happened. */ exact: boolean };

/** A post older than this on its very first read was made before Outlly watched it: its past counts are not news. */
export const BASELINE_AFTER = 48 * HOUR;
export const TRENDING_X = 3;
export const ABOVE_X = 2;
export const RECORD_DAYS = 30;
const PACE_FROM = 45 * MIN;
const PACE_UNTIL = 72 * HOUR;
const MIN_VIEWS = 50;

const times = (r: number) => (r >= 10 ? String(Math.floor(r)) : String(Math.floor(r * 10) / 10).replace(/\.0$/, ""));
const clip = (s: string, n = 44) => {
  const t = s.split("\n")[0].replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}\u2026` : t;
};

/**
 * One read of one post, judged. At most one notice comes out, whatever happened between the two reads: the highest view
 * step wins, and pace or a record joins its second sentence instead of becoming another buzz. `on` says which kinds this
 * creator wants: one switched off is left out before the choice, so it can never take the place of one they asked for.
 */
export function judge(before: Totals, after: Totals, c: PostContext, h: History, prefs: MilestonePrefs, said: Said, on: (kind: PostNotice["kind"]) => boolean = () => true): Verdict {
  const found: Found[] = [];
  const quiet: Found[] = [];
  const fresh = (f: Found, ok: boolean) => {
    if (said.has(f.key)) return false;
    (ok ? found : quiet).push(f);
    return ok;
  };
  const views = after.views ?? 0;
  const age = c.publishedAt ? c.now - c.publishedAt : null;
  for (const m of POST_METRICS) {
    const a = after[m];
    if (a === undefined) continue;
    for (const s of passed(m, before[m] ?? 0, a)) fresh({ key: `${m}:${s}`, metric: m, threshold: s, value: a }, wanted(m, s, prefs, h.usual[m]) && on(m === "views" ? "milestone" : "engagement_milestone"));
  }
  const ratio = age !== null && age >= PACE_FROM && age <= PACE_UNTIL && views >= MIN_VIEWS && h.paceUsual !== null && h.paceUsual >= 10 ? views / h.paceUsual : null;
  const had = before.views ?? 0;
  const grew = views > had;
  const trending = on("trending") && grew && ratio !== null && ratio >= TRENDING_X && !said.has("pace:trending");
  const above = on("trending") && grew && !trending && ratio !== null && ratio >= ABOVE_X && age !== null && age >= DAY && !said.has("pace:trending") && !said.has("pace:above");
  // Only the read that takes a post past the best one is news; a post that was already on top stays quiet.
  const beats = (best: number | null) => on("record") && grew && views >= MIN_VIEWS && best !== null && had <= best && views > best;
  const recordAll = beats(h.bestAll) && !said.has("record:all");
  const record30 = !recordAll && age !== null && age <= RECORD_DAYS * DAY && beats(h.best30) && !said.has("record:30") && !said.has("record:all");

  const noun = nounOf(c.platform, c.format, c.shape);
  const name = clip(c.title);
  const when = timing(c.publishedAt, c.prevReadAt, c.now);
  const exact = when?.exact ?? false;
  const you = c.firstName ? `, ${c.firstName}` : "";
  const paceWords = ratio !== null && ratio >= ABOVE_X ? `About ${times(ratio)}x your usual by now.` : null;
  const recordWords = recordAll ? `Your most viewed post Outlly has tracked on ${c.handle}.` : record30 ? `Your most viewed on ${c.handle} in 30 days.` : null;
  const top = (list: Found[]) => list.reduce<Found | null>((x, f) => (!x || f.threshold > x.threshold ? f : x), null);

  const seenPace = (key: string) => ({ key, metric: "pace" as const, threshold: Math.floor(ratio ?? 0), value: views });
  const extras = () => {
    if (trending) found.push(seenPace("pace:trending"));
    else if (above) found.push(seenPace("pace:above"));
    if (recordAll) found.push({ key: "record:all", metric: "record", threshold: h.bestAll ?? 0, value: views });
    else if (record30) found.push({ key: "record:30", metric: "record", threshold: h.best30 ?? 0, value: views });
  };

  const view = top(found.filter((f) => f.metric === "views"));
  if (view) {
    extras();
    const first = when ? `"${name}" got there ${when.text}.` : `"${name}" is now at ${fullCount(views)} views.`;
    return { found, quiet, exact, notice: { kind: "milestone", title: `Your ${noun} passed ${shortCount(view.threshold)} views`, body: `${first} ${paceWords ?? recordWords ?? `Nice work${you}.`}`, found: view } };
  }
  if (trending) {
    extras();
    return { found, quiet, exact, notice: { kind: "trending", title: `Your ${noun} is taking off`, body: `"${name}" has ${shortCount(views)} views after ${span(age!)}, about ${times(ratio!)}x your usual by now.`, found: seenPace("pace:trending") } };
  }
  if (recordAll || record30) {
    extras();
    return { found, quiet, exact, notice: { kind: "record", title: "New personal record", body: `"${name}" is ${recordAll ? `your most viewed post Outlly has tracked on ${c.handle}` : `your most viewed on ${c.handle} in 30 days`}, with ${shortCount(views)} views.`, found: { key: recordAll ? "record:all" : "record:30", metric: "record", threshold: (recordAll ? h.bestAll : h.best30) ?? 0, value: views } } };
  }
  const eng = top(found.filter((f) => f.metric !== "views"));
  if (eng) {
    extras();
    return { found, quiet, exact, notice: { kind: "engagement_milestone", title: `Your ${noun} passed ${shortCount(eng.threshold)} ${eng.metric}`, body: `${when ? `"${name}" got there ${when.text}.` : `"${name}" is now at ${fullCount(eng.value)} ${eng.metric}.`} ${eng.metric === "saves" ? "People are keeping it for later." : eng.metric === "shares" ? "People are passing it on." : eng.metric === "comments" ? "Your audience is talking." : `Nice work${you}.`}`, found: eng } };
  }
  if (above) {
    extras();
    return { found, quiet, exact, notice: { kind: "trending", title: `Your ${noun} is doing better than usual`, body: `"${name}" has ${shortCount(views)} views after ${span(age!)}, about ${times(ratio!)}x your usual by now.`, found: seenPace("pace:above") } };
  }
  return { found, quiet, exact, notice: null };
}

/** Followers from one day's reading to the next. YouTube calls them subscribers. */
export const followerWord = (platform: string) => (platform === "youtube" ? "subscribers" : "followers");

export function followerNotice(platform: string, handle: string, firstName: string, before: number, after: number): { title: string; body: string; threshold: number } | null {
  const s = passed("followers", before, after).at(-1);
  if (!s) return null;
  const w = followerWord(platform);
  return { threshold: s, title: `${shortCount(s)} ${w} on ${platformName(platform)}`, body: `${handle} is now at ${fullCount(after)} ${w}. Congratulations${firstName ? `, ${firstName}` : ""}.` };
}

export const WEEK_GAIN = { share: 0.05, least: 20 };
/** A week that grew clearly faster than a rounding error; said at most once a week per account. */
export function growthNotice(platform: string, handle: string, weekAgo: number, after: number, days = 7): { title: string; body: string; gained: number } | null {
  const gained = after - weekAgo;
  if (weekAgo <= 0 || gained < WEEK_GAIN.least || gained / weekAgo < WEEK_GAIN.share) return null;
  const w = followerWord(platform);
  return { gained, title: `${fullCount(gained)} new ${w} this week`, body: `${handle} grew ${Math.round((gained / weekAgo) * 100)}% in ${days} days on ${platformName(platform)}, to ${fullCount(after)}.` };
}
