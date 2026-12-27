/**
 * R1588: the agent's scheduling engine. Pure (no I/O): every date the agent proposes is computed here, in the
 * creator's timezone, and never taken from model output.
 *
 *  - normalizeAsk / parseFrequency / wantsRedistribute / onlyConflictsAsk / scheduleQuestion read the ask,
 *    tolerant of typos and loose grammar ("sprad them one reel a dya at 10pm").
 *  - violations / detectConflicts read a calendar the way a social media manager would: ONE content item that
 *    goes to Instagram, YouTube and Facebook is one post, counted once on each account, never three clashing
 *    posts. A "frequency" conflict (two posts on one account the same day, against a one-per-day rhythm) is
 *    told apart from an "exact" clash (two posts on one account within EXACT_MS of each other).
 *  - planRedistribution spreads content over eligible days around fixed bookings, keeping the original order.
 *  - validatePlan re-checks a plan before it is shown; violations re-checks the live calendar after a run.
 */
import { addDays, atLocal, civilAt, daysBetween, spanLabel, timeAt, timeLabel, weekdayOf, type Civil, type TimeOfDay } from "./dates-core";

/** Two posts on one account closer than this read as an exact-time clash (the width of lib/posts/conflicts CONFLICT_WINDOW_MS). */
export const EXACT_MS = 10 * 60_000;
/** A proposed slot is at least this far in the future, so nothing is moved into a time that is about to pass. */
export const LEAD_MS = 60_000;
/** How far ahead a plan may reach before the remaining items are reported as having no slot. */
export const HORIZON_DAYS = 730;
/**
 * R1589: the key every booking also carries when a limit counts the whole workspace (lib/schedule/calendar-core).
 * It counts content items per day and week, never exact-time clashes: two accounts posting at 10:00 is no clash.
 */
export const WORKSPACE_KEY = "*";

export type DayFilter = "weekdays" | "weekends";
/** A posting rhythm. perDay null = 1 when another limit is set; everyDays N = one post, then N-1 days off. */
export type Frequency = { perDay: number | null; everyDays: number | null; perWeek: number | null; days: DayFilter | null };
export const ONE_PER_DAY: Frequency = { perDay: 1, everyDays: null, perWeek: null, days: null };
export type HM = Pick<TimeOfDay, "h" | "min">;

/* ---------- reading the ask ---------- */

const FIX: Record<string, string> = {
  dya: "day", dy: "day", dyas: "days", dasy: "days", dayz: "days", pr: "per", evry: "every", evrey: "every", eveyr: "every", eevry: "every", evey: "every", everyday: "every day",
  reals: "reels", rells: "reels", reesl: "reels", rels: "reels", reeels: "reels", reles: "reels", rel: "reel", reell: "reel", vids: "videos", vid: "video",
  tmrw: "tomorrow", tmr: "tomorrow", tmrow: "tomorrow", "2moro": "tomorrow", "2morrow": "tomorrow", tmorrow: "tomorrow", "2day": "today", tdy: "today", tody: "today",
  tonite: "tonight", "2nite": "tonight", wk: "week", wks: "weeks", wkly: "weekly", wkdays: "weekdays", wknd: "weekend", wknds: "weekends",
  u: "you", r: "are", ur: "your", pls: "please", plz: "please", sched: "schedule", schd: "schedule", cal: "calendar", twise: "twice", tiwce: "twice",
  dont: "don't", doesnt: "doesn't", isnt: "isn't", arent: "aren't", whats: "what's", theres: "there's",
};
/** Words a typo is corrected to: one edit away (two for long words), same first letter. Short words are only fixed by FIX. */
const FUZZY = [
  "spread", "distribute", "redistribute", "stagger", "scheduled", "schedule", "schedules", "reschedule", "conflict", "conflicts", "conflicting", "overlap", "overlaps", "overlapping",
  "weekdays", "weekends", "weekday", "weekend", "daily", "every", "reels", "video", "videos", "today", "tomorrow", "calendar", "separate", "different", "multiple", "posts",
  "twice", "thrice", "alternate", "consecutive", "overcrowded", "crowded", "tonight", "upcoming", "across",
];
const KNOWN = new Set(FUZZY);

function osa(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = [];
  for (let i = 0; i <= a.length; i++) d.push([i]);
  for (let j = 1; j <= b.length; j++) d[0]!.push(j);
  for (let i = 1; i <= a.length; i++) {
    let best = Infinity;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      best = Math.min(best, v);
    }
    if (best > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

function fixWord(w: string): string {
  if (FIX[w]) return FIX[w]!;
  if (w.length < 5 || KNOWN.has(w) || !/^[a-z]+$/.test(w)) return w;
  const max = w.length >= 8 ? 2 : 1;
  let best: string | null = null;
  let bestD = max + 1;
  for (const k of FUZZY) {
    if (k[0] !== w[0]) continue;
    const dist = osa(w, k, max);
    if (dist < bestD) [best, bestD] = [k, dist];
  }
  return best ?? w;
}

/** Lower case, typos fixed, "3x a week" and "1/day" spelled out. Every reader below works on this. */
export function normalizeAsk(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/(\d)\s*x\b/g, "$1 times")
    .replace(/(\d|\b(?:one|two|three|a))\s*\/\s*(day|week)\b/g, "$1 per $2")
    .replace(/[a-z0-9']+/g, (w) => fixWord(w))
    .replace(/\s+/g, " ")
    .trim();
}

const NUMW: Record<string, number> = { a: 1, an: 1, one: 1, single: 1, once: 1, two: 2, couple: 2, twice: 2, three: 3, thrice: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const CNT = "(\\d{1,2}|a|an|one|single|once|two|couple|twice|three|thrice|four|five|six|seven|eight|nine|ten)";
const UNIT = "(?:\\s+(?:of\\s+)?(?:my\\s+|the\\s+|new\\s+)?(?:reels?|posts?|videos?|shorts?|items?|uploads?|tiktoks?|clips?|pieces?(?:\\s+of\\s+content)?|things?|times?|ones?))?";
const PER = "\\s+(?:a|per|each|every|in\\s+a|in\\s+one|on\\s+a)\\s+";
const num = (w: string) => (/^\d+$/.test(w) ? Number(w) : (NUMW[w] ?? NaN));
const ORD: Record<string, number> = { other: 2, second: 2, "2nd": 2, alternate: 2, third: 3, "3rd": 3, fourth: 4, "4th": 4 };

/** The posting rhythm in a message, or null when it names none. "one reel every two days" = everyDays 2. */
export function parseFrequency(text: string): Frequency | null {
  const t = normalizeAsk(text);
  const f: Frequency = { perDay: null, everyDays: null, perWeek: null, days: null };
  let m = t.match(/\bevery\s+(other|second|2nd|alternate|third|3rd|fourth|4th)\s+day\b/);
  if (m) f.everyDays = ORD[m[1]!]!;
  else if ((m = t.match(/\bevery\s+(\d{1,2}|two|three|four|five|six|seven)\s+days\b/)) && num(m[1]!) >= 2) f.everyDays = num(m[1]!);
  else if ((m = t.match(/\b(\d{1,2}|two|three|four|five|six|seven)\s+days\s+apart\b/)) && num(m[1]!) >= 2) f.everyDays = num(m[1]!);
  else if (/\b(?:on\s+)?alternate\s+days\b|\bevery\s+alternate\b|\b(?:gap|break)\s+of\s+(?:one|1|a)\s+day\b|\b(?:one|1|a)[- ]day\s+(?:gap|break)\b|\bskip(?:ping)?\s+a\s+day\s+(?:in\s+)?between\b/.test(t)) f.everyDays = 2;
  if ((m = t.match(new RegExp(`\\b${CNT}${UNIT}${PER}day\\b`))) || (m = t.match(new RegExp(`\\b${CNT}${UNIT}\\s+daily\\b`)))) {
    const n = num(m[1]!);
    if (n >= 1 && n <= 12 && !f.everyDays) f.perDay = n;
  } else if (!f.everyDays && /\b(?:every\s+day|each\s+day|daily|per\s+day|a\s+day\s+apart|one\s+day\s+apart|consecutive\s+days)\b/.test(t)) f.perDay = 1;
  if ((m = t.match(new RegExp(`\\b${CNT}${UNIT}${PER}week\\b`)))) {
    const n = num(m[1]!);
    if (n >= 1 && n <= 14) f.perWeek = n;
  } else if (/\b(?:post(?:ing)?|reels?|videos?|once)\s+weekly\b/.test(t)) f.perWeek = 1;
  // "Include weekends", "any day of the week": no day rule (never "weekends only").
  if (ANY_DAY.test(t)) f.days = null;
  else if (/\b(?:no|not|skip(?:ping)?|avoid(?:ing)?|except|excluding|without|never|not\s+on|nothing\s+on)\s+(?:on\s+)?(?:the\s+)?weekends?\b/.test(t)) f.days = "weekdays";
  else if (/\b(?:no|not|skip(?:ping)?|avoid(?:ing)?|except|excluding|without|never|not\s+on|nothing\s+on)\s+(?:on\s+)?(?:the\s+)?weekdays\b/.test(t)) f.days = "weekends";
  // Plural or "only": "on weekdays", "weekends only". "This weekend" is a date range, not a rhythm.
  else if (/\b(?:weekdays|week\s+days|weekday\s+only|only\s+(?:on\s+)?(?:a\s+)?weekday|working\s+days|business\s+days|work\s*days|mon(?:day)?s?\s*(?:-|to|through|thru|till|until)\s*fri(?:day)?s?)\b/.test(t)) f.days = "weekdays";
  else if (/\b(?:weekends|week\s+ends|weekend\s+only|only\s+(?:on\s+)?(?:the\s+|a\s+)?weekend|sat(?:urday)?s?\s*(?:and|&|\+|-|to)\s*sun(?:day)?s?)\b/.test(t)) f.days = "weekends";
  return f.perDay || f.everyDays || f.perWeek || f.days ? f : null;
}

const ANY_DAY = /\b(?:any\s+day(?:\s+of\s+the\s+week)?|all\s+(?:the\s+)?days|every\s+day\s+of\s+the\s+week|(?:7|seven)\s+days\s+a\s+week|incl(?:ude|uding)\s+(?:the\s+)?weekends?|weekends?\s+(?:too|as\s+well|also)|also\s+(?:on\s+)?(?:the\s+)?weekends?|weekdays\s+and\s+weekends|weekends\s+and\s+weekdays)\b/;
/** "Include weekends", "any day of the week": the day rule of the plan in play is lifted. */
export const anyDayAsk = (text: string): boolean => ANY_DAY.test(normalizeAsk(text));

/**
 * A follow-up rhythm laid over the plan in play. A day rule alone keeps the counts ("weekdays only" on two a day is
 * two a day on weekdays); counts alone keep the day rule ("two per day instead" on a weekdays plan stays on weekdays)
 * unless the words open every day again ("include weekends").
 */
export function mergeFrequency(base: Frequency | null, patch: Frequency | null, text = ""): Frequency | null {
  const any = anyDayAsk(text);
  const days = patch?.days ?? (any ? null : (base?.days ?? null));
  if (patch && (patch.perDay || patch.everyDays || patch.perWeek)) return { ...patch, days };
  return { ...(base ?? ONE_PER_DAY), days };
}

/** perDay filled in: a rhythm always has a per-day cap. */
export function effective(f: Frequency | null | undefined): Frequency {
  const b = f ?? ONE_PER_DAY;
  return { perDay: b.perDay ?? 1, everyDays: b.everyDays && b.everyDays >= 2 ? b.everyDays : null, perWeek: b.perWeek, days: b.days };
}

const SPREAD = /\b(?:re-?distribut\w*|distribut\w*|spread\w*|stagger\w*|spac(?:e|ing)\s+(?:\S+\s+){0,3}?out|even(?:ly)?\s+(?:\S+\s+){0,2}?out|fan\s+(?:\S+\s+)?out|de-?clutter\w*|unclutter\w*|thin\s+(?:\S+\s+)?out|balanc\w*\s+(?:out\s+)?(?:my|the)\s+(?:calendar|schedule|posts|reels|videos|content|queue))\b/;
const ONTO_DAYS = /\b(?:across|over|onto|into|on|to|between)\s+(?:the\s+|multiple\s+|different\s+|separate\s+|several\s+|more\s+|other\s+|following\s+|next\s+|upcoming\s+|consecutive\s+|their\s+own\s+|its\s+own\s+|individual\s+|new\s+)?(?:days|dates)\b|\b(?:on|to|into)\s+(?:different|separate|their\s+own|its\s+own|individual|consecutive|other|new)\s+days?\b/;
const MOVEISH = /\b(?:move|reschedule|re-schedule|shift|put|set|schedule|split|arrange|rearrange|re-?arrange|organi[sz]e|re-?organi[sz]e|redo|plan|sort|fix|make|change|update|push|keep|limit|cap|restrict|post|publish|space|run)\b/;
const QSTART = /^(?:hey\s+|hi\s+|so\s+|ok(?:ay)?\s+|um+\s+|quick\s+question[:,]?\s+|also\s+|and\s+)?(?:do|does|did|are|is|am|how|any|what|what's|which|have|has|got|will|would|should|when|where|tell\s+me|show\s+me|can\s+you\s+(?:check|tell|see|look)|could\s+you\s+(?:check|tell|see|look))\b/;
const ONLY = [
  /\b(?:fix|resolve|sort\s+out|clear(?:\s+up)?|untangle|get\s+rid\s+of|deal\s+with|handle|solve|remove)\s+(?:the\s+|my\s+|these\s+|those\s+|any\s+|all\s+(?:the\s+)?)?(?:scheduling\s+|calendar\s+|schedule\s+|posting\s+)?(?:conflicts?|clash\w*|overlaps?|double[- ]?bookings?|collisions?)\b/,
  /\b(?:only|just)\s+(?:move\s+|reschedule\s+|shift\s+|spread\s+)?(?:the\s+)?(?:conflicting|overlapping|clashing|double[- ]?booked|extra|colliding)\b/,
  /\b(?:move|reschedule|shift|push|spread|space)\s+(?:only\s+|just\s+)?(?:the\s+)?(?:conflicting|overlapping|clashing|double[- ]?booked|extra|colliding)\b/,
  /\b(?:conflicting|overlapping|clashing)\s+(?:ones|posts|reels|videos)\s+only\b/,
];

/** "fix the conflicts", "move only the overlapping reels": the posts that fit stay where they are. */
export const onlyConflictsAsk = (text: string): boolean => ONLY.some((re) => re.test(normalizeAsk(text)));

/** The creator wants the DATES spread out, not one time for everything. A question about the calendar is never this. */
export function wantsRedistribute(text: string): boolean {
  const t = normalizeAsk(text);
  if (!t) return false;
  const question = QSTART.test(t) && !/\b(?:spread|distribut\w*|redistribut\w*|stagger\w*)\b/.test(t.replace(QSTART, ""));
  if (question) return false;
  if (SPREAD.test(t) || onlyConflictsAsk(t)) return true;
  if (ONTO_DAYS.test(t) && MOVEISH.test(t)) return true;
  const f = parseFrequency(t);
  // "reels r all on one day, one per day plz": a pile-up and a rhythm, no verb needed.
  if (f && (f.perDay || f.everyDays || f.perWeek) && PILED.test(t) && CONTENT.test(t)) return true;
  return !!(f && (f.perDay || f.everyDays || f.perWeek) && MOVEISH.test(t) && /\b(?:them|these|those|all|everything|my\s+(?:\w+\s+)?(?:reels?|posts?|videos?|shorts?|content|calendar|schedule)|the\s+(?:\w+\s+)?(?:reels?|posts?|videos?|shorts?)|reels|posts|videos|shorts)\b/.test(t));
}

/** "Keep their times": each post keeps its own time of day on its new date. */
export const keepTimeAsk = (text: string): boolean =>
  /\b(?:keep|same|existing|current|original|their|its)\s+(?:the\s+)?(?:same\s+|existing\s+|current\s+|original\s+)?(?:times?|time\s+of\s+day|hours?|slots?|posting\s+times?)\b|\bat\s+(?:their|the\s+same|the\s+existing|the\s+current|the\s+original)\s+times?\b/.test(normalizeAsk(text));

const CAL = /\b(?:scheduled|going\s+(?:out|live|up)|go(?:es)?\s+(?:out|live|up)|posting|publishing|planned|queued|lined\s+up|upcoming|calendar|schedule|queue|today|tonight|tomorrow|this\s+week|next\s+week|same\s+day|same\s+time|overlap\w*|conflict\w*|clash\w*|double[- ]?book\w*)\b/;
const CROWD = /\b(?:how\s+many|two|2|three|3|multiple|several|more\s+than\s+(?:one|1|two|2|three|3)|too\s+many|a\s+lot|lots|same\s+(?:day|time|slot)|overlap\w*|conflict\w*|clash\w*|collid\w*|collision\w*|double[- ]?book\w*|over\s*crowd\w*|crowded|packed|overloaded|over\s*loaded|busy|too\s+full|full|back[- ]to[- ]back|at\s+once|stacked|bunched|piled)\b/;
const PAST = /\b(?:did|went|got|performed|perform\w*|views?|likes?|reach|engagement|impressions?|comments?|followers?|analytics|insights?|stats?|best\s+times?|earn\w*|revenue|replies|dms?|messages?|inbox|captions?|hashtags?|drafts?|failed)\b/;
const CHECK = /^(?:please\s+|can\s+you\s+|could\s+you\s+|hey\s+|ok(?:ay)?\s+)?(?:check|review|scan|audit|inspect|analy[sz]e|look\s+(?:at|over|through)|go\s+through)\s+(?:my\s+|the\s+|our\s+)?(?:content\s+|posting\s+|publishing\s+|upcoming\s+)?(?:calendar|schedule|queue)\b/;
const VIDEO = /\b(?:reels?|shorts?|videos?|clips?|tiktoks?)\b/;
/** "What's going out today?", "which reels are scheduled tomorrow": a question about what is on the calendar. */
const WHATQ = /^(?:hey\s+|so\s+|ok(?:ay)?\s+)?(?:what's|what\s+is|what\s+are|which|anything)\b.*\b(?:going\s+(?:out|live|up)|scheduled|planned|queued|lined\s+up|posting|publishing|on\s+(?:my|the)\s+(?:calendar|schedule))\b/;
/** Content piled on one day ("reels r all on one day", "too many posts on the same day"). */
const PILED = /\b(?:same\s+day|one\s+day|all\s+on|too\s+many|multiple|several|bunched|stacked|piled|crowded|overcrowded|back[- ]to[- ]back)\b/;
const CONTENT = /\b(?:reels?|posts?|videos?|shorts?|content|uploads?)\b/;

export type ScheduleAsk = { format: "video" | null; limit: Frequency | null };
/** A read-only question about the calendar ("do I have two posts today?", "is my calendar overcrowded?"), or null. */
export function scheduleQuestion(text: string): ScheduleAsk | null {
  const t = normalizeAsk(text);
  if (!t || wantsRedistribute(t) || PAST.test(t)) return null;
  const check = CHECK.test(t) && !/\b(?:caption|hashtag|title|retry|unschedule|delete|add|remove|replace|move|reschedule|shift|change|set|update|spread)\b/.test(t);
  const asks = QSTART.test(t) || /\?\s*$/.test(t);
  if (!check && !(asks && CAL.test(t) && CROWD.test(t)) && !WHATQ.test(t)) return null;
  return { format: VIDEO.test(t) ? "video" : null, limit: parseFrequency(t) };
}

/* ---------- the calendar ---------- */

/** One content item on the calendar: one Post, with every account it goes to. `counts` false = only blocks its exact time. */
export type Booking = { id: string; at: Date; accounts: string[]; counts?: boolean };
export type ViolationKind = "frequency" | "exact" | "gap" | "week";
export type Violation = { kind: ViolationKind; account: string; day: Civil; ids: string[] };

const weekIndex = (origin: Civil, c: Civil) => Math.floor((daysBetween(origin, c) + ((weekdayOf(origin) + 6) % 7)) / 7);

/**
 * Where the calendar breaks a rhythm, per account. A post that goes to three accounts is checked once on each;
 * it never conflicts with itself. Only bookings with counts !== false are checked.
 */
export function violations(bookings: Booking[], freq: Frequency | null, tz: string): Violation[] {
  const f = effective(freq);
  const per = new Map<string, { id: string; at: Date; day: Civil }[]>();
  for (const b of bookings) {
    if (b.counts === false) continue;
    for (const a of new Set(b.accounts)) {
      const xs = per.get(a) ?? [];
      xs.push({ id: b.id, at: b.at, day: civilAt(b.at, tz) });
      per.set(a, xs);
    }
  }
  const out: Violation[] = [];
  for (const [account, xs0] of per) {
    const xs = [...new Map(xs0.map((x) => [x.id, x])).values()].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
    if (!xs.length) continue;
    const origin = xs[0]!.day;
    const byDay = new Map<number, typeof xs>();
    for (const x of xs) {
      const k = daysBetween(origin, x.day);
      byDay.set(k, [...(byDay.get(k) ?? []), x]);
    }
    for (const [, ds] of byDay) if (ds.length > f.perDay!) out.push({ kind: "frequency", account, day: ds[0]!.day, ids: ds.map((d) => d.id) });
    for (let i = 1; i < xs.length && account !== WORKSPACE_KEY; i++) {
      if (xs[i]!.at.getTime() - xs[i - 1]!.at.getTime() < EXACT_MS) out.push({ kind: "exact", account, day: xs[i]!.day, ids: [xs[i - 1]!.id, xs[i]!.id] });
    }
    if (f.everyDays) {
      const days = [...byDay.keys()].sort((a, b) => a - b);
      for (let i = 1; i < days.length; i++) if (days[i]! - days[i - 1]! < f.everyDays) out.push({ kind: "gap", account, day: byDay.get(days[i]!)![0]!.day, ids: [byDay.get(days[i - 1]!)![0]!.id, byDay.get(days[i]!)![0]!.id] });
    }
    if (f.perWeek) {
      const weeks = new Map<number, typeof xs>();
      for (const x of xs) weeks.set(weekIndex(origin, x.day), [...(weeks.get(weekIndex(origin, x.day)) ?? []), x]);
      for (const [, ws] of weeks) if (ws.length > f.perWeek) out.push({ kind: "week", account, day: ws[0]!.day, ids: ws.map((w) => w.id) });
    }
  }
  return out.sort((a, b) => a.day.y - b.day.y || a.day.m - b.day.m || a.day.d - b.day.d || a.account.localeCompare(b.account) || a.kind.localeCompare(b.kind));
}

export type ConflictReport = { violations: Violation[]; days: number; extra: number; exact: number; posts: string[] };
/** The calendar against a rhythm (one per day unless the creator named another), counted for a summary. */
export function detectConflicts(bookings: Booking[], freq: Frequency | null, tz: string): ConflictReport {
  const v = violations(bookings, freq ?? ONE_PER_DAY, tz);
  const f = effective(freq ?? ONE_PER_DAY);
  const days = new Set(v.filter((x) => x.kind !== "exact").map((x) => `${x.day.y}-${x.day.m}-${x.day.d}`));
  const extra = v.reduce((n, x) => n + (x.kind === "frequency" ? x.ids.length - f.perDay! : x.kind === "week" ? x.ids.length - (f.perWeek ?? x.ids.length) : x.kind === "gap" ? 1 : 0), 0);
  return { violations: v, days: days.size, extra, exact: v.filter((x) => x.kind === "exact").length, posts: [...new Set(v.flatMap((x) => x.ids))] };
}

/* ---------- planning ---------- */

export type PlanItem = { id: string; at: Date; accounts: string[] };
export type PlanInput = {
  items: PlanItem[];
  /** Bookings that are not moved but use up a day: published or scheduled posts outside the plan, on the same accounts. */
  fixed: Booking[];
  freq: Frequency | null;
  /** null = every item keeps its own time of day. */
  time: HM | null;
  tz: string;
  now: Date;
  /** The first day a post may land on. Defaults to today in `tz`. */
  start?: Civil | null;
  /** Keep every post that already fits the rhythm; move only the rest, to the nearest free day after its own. */
  onlyConflicts?: boolean;
  horizonDays?: number;
};
export type PlanMove = { id: string; from: Date; to: Date; changed: boolean };
export type Plan = { moves: PlanMove[]; noSlot: string[]; first: Civil | null; last: Civil | null; start: Civil };

export function weekPattern(f: Frequency): Set<number> | null {
  const base = f.days === "weekdays" ? [1, 2, 3, 4, 5] : f.days === "weekends" ? [6, 0] : [1, 2, 3, 4, 5, 6, 0];
  if (!f.perWeek || f.perWeek >= base.length) return null;
  const pick = new Set<number>();
  for (let k = 0; k < f.perWeek; k++) pick.add(base[Math.floor((k * base.length) / f.perWeek)]!);
  return pick;
}

export class Ledger {
  private day = new Map<string, number>();
  private week = new Map<string, number>();
  private days = new Map<string, number[]>();
  private times = new Map<string, number[]>();
  constructor(private readonly f: Frequency, private readonly origin: Civil) {}
  private wk(d: number) {
    return Math.floor((d + ((weekdayOf(this.origin) + 6) % 7)) / 7);
  }
  fits(accounts: string[], d: number, ms: number): boolean {
    for (const a of accounts) {
      if ((this.day.get(`${a}|${d}`) ?? 0) >= this.f.perDay!) return false;
      if (this.f.perWeek && (this.week.get(`${a}|${this.wk(d)}`) ?? 0) >= this.f.perWeek) return false;
      if (this.f.everyDays && (this.days.get(a) ?? []).some((x) => Math.abs(x - d) < this.f.everyDays!)) return false;
      if (a !== WORKSPACE_KEY && (this.times.get(a) ?? []).some((t) => Math.abs(t - ms) < EXACT_MS)) return false;
    }
    return true;
  }
  add(accounts: string[], d: number, ms: number) {
    for (const a of new Set(accounts)) {
      this.day.set(`${a}|${d}`, (this.day.get(`${a}|${d}`) ?? 0) + 1);
      this.week.set(`${a}|${this.wk(d)}`, (this.week.get(`${a}|${this.wk(d)}`) ?? 0) + 1);
      this.days.set(a, [...(this.days.get(a) ?? []), d]);
      this.times.set(a, [...(this.times.get(a) ?? []), ms]);
    }
  }
}

/** Same-day alternatives when the asked time is taken on an account (two per day at one time): 4 and 8 hours either side. */
const OFFSETS = [0, 240, -240, 480, -480, 120, -120];

/**
 * Spreads `items` over eligible days. Order is kept: an item never lands on an earlier day than the one before it.
 * Day 0 is `start` (today by default); a day is used only when its slot is still LEAD_MS ahead of `now` and every
 * account the item goes to has room under the rhythm, counting fixed bookings. Runs out after `horizonDays`.
 */
export function planRedistribution(input: PlanInput): Plan {
  const f = effective(input.freq);
  const tz = input.tz;
  const start = input.start ?? civilAt(input.now, tz);
  const horizon = input.horizonDays ?? HORIZON_DAYS;
  const pattern = weekPattern(f);
  const ledger = new Ledger(f, start);
  const dayOf = (at: Date) => daysBetween(start, civilAt(at, tz));
  for (const b of input.fixed) if (b.counts !== false) ledger.add(b.accounts, dayOf(b.at), b.at.getTime());
  const eligible = (c: Civil) => {
    const w = weekdayOf(c);
    if (f.days === "weekdays" && (w === 0 || w === 6)) return false;
    if (f.days === "weekends" && w !== 0 && w !== 6) return false;
    return !pattern || pattern.has(w);
  };
  const lead = input.now.getTime() + LEAD_MS;
  const items = [...new Map(input.items.map((i) => [i.id, i])).values()].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
  const slotOn = (item: PlanItem, d: number): Date | null => {
    const c = addDays(start, d);
    if (!eligible(c)) return null;
    const base = input.time ?? timeAt(item.at, tz);
    const baseMin = base.h * 60 + base.min;
    // An asked time already gone today means the next day at that time; the offsets are only for a taken slot.
    if (input.time && atLocal(c, base, tz).getTime() <= lead) return null;
    for (const off of OFFSETS) {
      const m = baseMin + off;
      if (m < 0 || m >= 1440) continue;
      const at = atLocal(c, { h: Math.floor(m / 60), min: m % 60 }, tz);
      if (at.getTime() <= lead) continue;
      if (ledger.fits(item.accounts, d, at.getTime())) return at;
    }
    return null;
  };
  const moves: PlanMove[] = [];
  const noSlot: string[] = [];
  const place = (item: PlanItem, from: number): boolean => {
    for (let d = Math.max(0, from); d <= horizon; d++) {
      const at = slotOn(item, d);
      if (!at) continue;
      ledger.add(item.accounts, d, at.getTime());
      moves.push({ id: item.id, from: item.at, to: at, changed: Math.abs(at.getTime() - item.at.getTime()) >= 60_000 });
      return true;
    }
    return false;
  };
  if (input.onlyConflicts) {
    const movers: PlanItem[] = [];
    for (const item of items) {
      const d = dayOf(item.at);
      const fitsNow = d >= 0 && eligible(civilAt(item.at, tz)) && item.at.getTime() > lead && ledger.fits(item.accounts, d, item.at.getTime());
      if (fitsNow) {
        ledger.add(item.accounts, d, item.at.getTime());
        moves.push({ id: item.id, from: item.at, to: item.at, changed: false });
      } else movers.push(item);
    }
    for (const item of movers) if (!place(item, dayOf(item.at))) noSlot.push(item.id);
  } else {
    let cursor = 0;
    for (const item of items) {
      const before = moves.length;
      if (!place(item, cursor)) {
        noSlot.push(item.id);
        continue;
      }
      cursor = Math.max(cursor, dayOf(moves[before]!.to));
    }
  }
  if (!input.onlyConflicts) {
    // Two posts on one day (two per day) can get the later time first; within a day the earlier post takes the earlier time.
    const groups = new Map<string, PlanMove[]>();
    const accountsOf = new Map(items.map((i) => [i.id, [...new Set(i.accounts)].sort().join(",")]));
    for (const m of moves) {
      const c = civilAt(m.to, tz);
      const key = `${c.y}-${c.m}-${c.d}|${accountsOf.get(m.id)}`;
      groups.set(key, [...(groups.get(key) ?? []), m]);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const times = g.map((m) => m.to).sort((a, b) => a.getTime() - b.getTime());
      g.forEach((m, i) => {
        m.to = times[i]!;
        m.changed = Math.abs(m.to.getTime() - m.from.getTime()) >= 60_000;
      });
    }
  }
  const finals = moves.map((m) => civilAt(m.to, tz)).sort((a, b) => daysBetween(b, a));
  return { moves, noSlot, first: finals[0] ?? null, last: finals[finals.length - 1] ?? null, start };
}

export type PlanCheck = { ok: boolean; problems: string[]; violations: Violation[] };
/** Re-checks a plan from scratch before it is shown or run: nothing lost or doubled, nothing in the past, the rhythm held. */
export function validatePlan(input: PlanInput, plan: Plan): PlanCheck {
  const problems: string[] = [];
  const ids = [...plan.moves.map((m) => m.id), ...plan.noSlot];
  const want = new Set(input.items.map((i) => i.id));
  if (new Set(ids).size !== ids.length) problems.push("an item appears twice in the plan");
  for (const id of want) if (!ids.includes(id)) problems.push(`item ${id} is missing from the plan`);
  for (const id of ids) if (!want.has(id)) problems.push(`item ${id} is not one of the posts asked about`);
  const lead = input.now.getTime() + LEAD_MS;
  for (const m of plan.moves) if (m.changed && m.to.getTime() <= lead) problems.push(`item ${m.id} would move into the past`);
  const f = effective(input.freq);
  for (const m of plan.moves) {
    if (!m.changed) continue;
    const w = weekdayOf(civilAt(m.to, input.tz));
    if ((f.days === "weekdays" && (w === 0 || w === 6)) || (f.days === "weekends" && w !== 0 && w !== 6)) problems.push(`item ${m.id} lands on a day the rhythm leaves out`);
  }
  if (!input.onlyConflicts) {
    const order = [...plan.moves].sort((a, b) => a.from.getTime() - b.from.getTime() || a.id.localeCompare(b.id));
    for (let i = 1; i < order.length; i++) if (daysBetween(civilAt(order[i - 1]!.to, input.tz), civilAt(order[i]!.to, input.tz)) < 0) problems.push("the plan changes the order of the content");
  }
  const accts = new Map(input.items.map((i) => [i.id, i.accounts]));
  const startMs = atLocal(plan.start, { h: 0, min: 0 }, input.tz).getTime();
  const after: Booking[] = [...input.fixed.filter((b) => b.counts !== false && b.at.getTime() >= startMs), ...plan.moves.map((m) => ({ id: m.id, at: m.to, accounts: accts.get(m.id) ?? [] }))];
  const v = violations(after, input.freq, input.tz).filter((x) => x.ids.some((id) => want.has(id)));
  if (v.length) problems.push(`${v.length} rhythm conflict${v.length === 1 ? "" : "s"} left after the plan`);
  return { ok: problems.length === 0, problems: [...new Set(problems)], violations: v };
}

/* ---------- words ---------- */

const WORD = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** "1 per day", "2 per day on weekdays", "1 every 2 days", "3 per week". */
export function frequencyLabel(freq: Frequency | null, noun = "post"): string {
  const f = effective(freq);
  const n = (c: number) => `${WORD[c] ?? c} ${noun}${c === 1 ? "" : "s"}`;
  let s = f.everyDays ? `${n(1)} every ${WORD[f.everyDays] ?? f.everyDays} days` : f.perWeek ? `${n(f.perWeek)} a week${f.perDay! > 1 ? `, up to ${WORD[f.perDay!] ?? f.perDay} a day` : ""}` : `${n(f.perDay!)} a day`;
  if (f.days) s += f.days === "weekdays" ? ", weekdays only" : ", weekends only";
  return s;
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dayLabel = (c: Civil) => `${WD[weekdayOf(c)]} ${c.d} ${MO[c.m - 1]}`;
export const rangeLabel = (first: Civil | null, last: Civil | null) => (!first || !last ? null : daysBetween(first, last) === 0 ? `${dayLabel(first)} ${first.y}` : spanLabel(first, last));

export type CalendarPost = { id: string; title: string; at: Date; accounts: { id: string; label: string }[] };
const q = (t: string) => `“${t.length > 48 ? `${t.slice(0, 47)}…` : t}”`;
const and = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * The read-only answer to a calendar question, from the posts themselves. `label` names the window ("today",
 * "tomorrow", "in your upcoming schedule"). Frequency conflicts and exact clashes are named apart.
 */
export function answerSchedule(posts: CalendarPost[], o: { tz: string; label: string; limit: Frequency | null; video: boolean }): { say: string; conflictIds: string[]; days: number } {
  const noun = o.video ? "reel" : "post";
  const nouns = `${noun}s`;
  if (!posts.length) return { say: `No ${nouns} are scheduled ${o.label}.`, conflictIds: [], days: 0 };
  const byId = new Map(posts.map((p) => [p.id, p]));
  const acct = new Map(posts.flatMap((p) => p.accounts.map((a) => [a.id, a.label] as const)));
  const report = detectConflicts(posts.map((p) => ({ id: p.id, at: p.at, accounts: p.accounts.map((a) => a.id) })), o.limit, o.tz);
  const dests = posts.reduce((n, p) => n + Math.max(1, p.accounts.length), 0);
  const parts: string[] = [];
  parts.push(`${posts.length} ${posts.length === 1 ? noun : nouns} ${posts.length === 1 ? "is" : "are"} scheduled ${o.label}${dests > posts.length ? `, going to ${dests} destinations` : ""}.`);
  const multi = posts.filter((p) => p.accounts.length > 1).slice(0, 2);
  for (const p of multi) parts.push(`${q(p.title)} goes to ${and(p.accounts.map((a) => a.label))}: one ${noun} on ${p.accounts.length} accounts, not a clash.`);
  const at = (id: string) => {
    const p = byId.get(id)!;
    return `${q(p.title)} at ${timeLabel(timeAt(p.at, o.tz))}`;
  };
  const rhythm = frequencyLabel(o.limit ?? ONE_PER_DAY, noun);
  const freqs = report.violations.filter((v) => v.kind !== "exact");
  const exact = report.violations.filter((v) => v.kind === "exact");
  if (freqs.length) {
    parts.push(`${report.days} ${report.days === 1 ? "day goes" : "days go"} over ${rhythm}:`);
    for (const v of freqs.slice(0, 6)) parts.push(`- ${dayLabel(v.day)} on ${acct.get(v.account) ?? "one account"}: ${and(v.ids.map(at))}.`);
    if (freqs.length > 6) parts.push(`- and ${freqs.length - 6} more.`);
  }
  for (const v of exact.slice(0, 4)) parts.push(`${and(v.ids.map((id) => q(byId.get(id)!.title)))} go out within 10 minutes of each other on ${acct.get(v.account) ?? "one account"} (${dayLabel(v.day)}, ${timeLabel(timeAt(byId.get(v.ids[0]!)!.at, o.tz))}).`);
  if (!freqs.length && !exact.length) parts.push(`No account goes over ${rhythm}, and no two ${nouns} on one account go out at the same time.`);
  else parts.push(`Say “spread them out, ${rhythm}” and I'll plan the fix.`);
  return { say: parts.join("\n"), conflictIds: report.posts, days: report.days };
}

