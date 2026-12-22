/**
 * R1565 Outlly Agent 2.0: the one date and time resolver the agent uses. Pure and deterministic on purpose: the
 * dates a bulk edit covers never come from a model. Everything is worked out on the creator's wall clock (their
 * time zone, their week start), then turned into UTC bounds for the query on Post.scheduledAt. `to` is exclusive.
 * Every range carries the label shown before a bulk operation, so the creator sees exactly which days were meant.
 * DST and midnight safe: days are civil dates (no clock), and a day's bounds are the two wall-clock midnights around
 * it, so a 23 or 25 hour day is still one day.
 */
import { fromTzParts, partsInTz } from "../client/tz";

/** 0 = Sunday, 1 = Monday, 6 = Saturday. Outlly's Calendar starts its week on Monday. */
export type WeekStart = 0 | 1 | 6;
export type Civil = { y: number; m: number; d: number };
export type ResolvedRange = { from: Date; to: Date; label: string; tz: string; kind: RangeKind; days: number };
export type RangeKind = "day" | "week" | "weekend" | "month" | "span" | "rest";
export type DateOpts = { tz: string; now: Date; weekStart?: WeekStart };
export type TimeOfDay = { h: number; min: number; ambiguous?: boolean };

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WD_RE = "(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MON_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const NUM: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, thirty: 30, couple: 2, few: 3 };
const NUM_RE = "(\\d{1,3}|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|thirty|couple|few)";

export function safeZone(tz: string | null | undefined): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC" });
    return tz || "UTC";
  } catch {
    return "UTC";
  }
}

/* ---------- civil dates (no clock, no zone) ---------- */

const civilOf = (t: number): Civil => {
  const d = new Date(t);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
};
const civilMs = (c: Civil) => Date.UTC(c.y, c.m - 1, c.d);
export const addDays = (c: Civil, n: number): Civil => civilOf(civilMs(c) + n * 86_400_000);
export const weekdayOf = (c: Civil) => new Date(civilMs(c)).getUTCDay();
export const civilKey = (c: Civil) => `${c.y}-${String(c.m).padStart(2, "0")}-${String(c.d).padStart(2, "0")}`;
export const daysBetween = (a: Civil, b: Civil) => Math.round((civilMs(b) - civilMs(a)) / 86_400_000);

/** The creator's calendar date right now. */
export function today(o: DateOpts): Civil {
  const p = partsInTz(o.now, safeZone(o.tz));
  return { y: p.y, m: p.m, d: p.d };
}

/** The calendar date of an instant on the creator's wall clock. */
export function civilAt(at: Date, tz: string): Civil {
  const p = partsInTz(at, safeZone(tz));
  return { y: p.y, m: p.m, d: p.d };
}

/** The instant a civil day starts on the creator's wall clock (a midnight skipped by DST moves to the first real minute). */
export const dayStart = (c: Civil, tz: string) => fromTzParts(c.y, c.m, c.d, 0, 0, safeZone(tz));

/** A wall-clock time on a civil day, as an instant. A time skipped by a DST jump moves forward by the gap. */
export const atLocal = (c: Civil, t: Pick<TimeOfDay, "h" | "min">, tz: string) => fromTzParts(c.y, c.m, c.d, t.h, t.min, safeZone(tz));

/** The wall-clock hour and minute of an instant. */
export function timeAt(at: Date, tz: string): TimeOfDay {
  const p = partsInTz(at, safeZone(tz));
  return { h: p.h, min: p.min };
}

const fmt = (c: Civil, year: boolean) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) }).format(new Date(civilMs(c))).replace(",", "");

/** "Mon 21 Dec to Sun 27 Dec 2026", or one day "Wed 23 Dec 2026". `last` is the last day inside the range. */
export function spanLabel(first: Civil, last: Civil): string {
  if (civilKey(first) === civilKey(last)) return fmt(first, true);
  return `${fmt(first, first.y !== last.y)} to ${fmt(last, true)}`;
}

/** "8:00 PM" */
export function timeLabel(t: Pick<TimeOfDay, "h" | "min">): string {
  const h12 = t.h % 12 === 0 ? 12 : t.h % 12;
  return `${h12}:${String(t.min).padStart(2, "0")} ${t.h < 12 ? "AM" : "PM"}`;
}

/** "Sat 26 Dec 2026, 8:00 PM" for an instant on the creator's clock. */
export function whenLabel(at: Date, tz: string): string {
  return `${fmt(civilAt(at, tz), true)}, ${timeLabel(timeAt(at, tz))}`;
}

function range(first: Civil, lastExclusive: Civil, name: string | null, kind: RangeKind, o: DateOpts, fromNow = false): ResolvedRange {
  const tz = safeZone(o.tz);
  const start = dayStart(first, tz);
  const from = fromNow && o.now.getTime() > start.getTime() ? o.now : start;
  const last = addDays(lastExclusive, -1);
  return { from, to: dayStart(lastExclusive, tz), label: name ? `${name} (${spanLabel(first, last)})` : spanLabel(first, last), tz, kind, days: daysBetween(first, lastExclusive) };
}

const startOfWeek = (c: Civil, weekStart: WeekStart) => addDays(c, -((weekdayOf(c) - weekStart + 7) % 7));
const wdIndex = (s: string) => WEEKDAYS.findIndex((w) => w.startsWith(s.slice(0, 3).toLowerCase()));
const monIndex = (s: string) => MONTHS.findIndex((m) => m.startsWith(s.slice(0, 3).toLowerCase()));
const num = (s: string) => (/^\d+$/.test(s) ? Number(s) : (NUM[s.toLowerCase()] ?? NaN));
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const validCivil = (y: number, m: number, d: number): Civil | null => {
  const c = civilOf(Date.UTC(y, m - 1, d));
  return c.y === y && c.m === m && c.d === d ? c : null;
};

/**
 * One day named in words: today, tonight, tomorrow, yesterday, the day after tomorrow, a weekday ("Friday" = the
 * next one, today included; "next Friday" = the first one after today; "last Friday" = the latest one before
 * today), or a date ("25 Dec", "Dec 25 2026", "2026-12-25"; a date with no year is the next time it comes round).
 */
export function resolveDay(text: string, o: DateOpts): { day: Civil; name: string | null } | null {
  const s = ` ${text.toLowerCase().replace(/[’']s\b/g, "").replace(/\s+/g, " ")} `;
  const t = today(o);
  if (/\bday after tomorrow\b/.test(s)) return { day: addDays(t, 2), name: "The day after tomorrow" };
  if (/\b(today|tonight|this (?:morning|afternoon|evening))\b/.test(s)) return { day: t, name: "Today" };
  if (/\b(tomorrow|tmrw|tmr)\b/.test(s)) return { day: addDays(t, 1), name: "Tomorrow" };
  if (/\byesterday\b/.test(s)) return { day: addDays(t, -1), name: "Yesterday" };
  const iso = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const c = validCivil(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (c) return { day: c, name: null };
  }
  const dm = s.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MON_RE}\\b(?:,? (\\d{4}))?`));
  const md = dm ? null : s.match(new RegExp(`\\b${MON_RE} (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (\\d{4}))?`));
  if (dm || md) {
    const day = Number(dm ? dm[1] : md![2]);
    const mon = monIndex(dm ? dm[2]! : md![1]!) + 1;
    const yr = (dm ? dm[3] : md![3]) ? Number(dm ? dm[3] : md![3]) : null;
    let c = validCivil(yr ?? t.y, mon, day);
    if (c && !yr && daysBetween(t, c) < 0) c = validCivil(t.y + 1, mon, day);
    if (c) return { day: c, name: null };
  }
  const wd = s.match(new RegExp(`\\b(?:(next|last|this|coming|on) )?${WD_RE}\\b`));
  if (wd) {
    const want = wdIndex(wd[2]!);
    const cur = weekdayOf(t);
    const ahead = (want - cur + 7) % 7;
    if (wd[1] === "last") return { day: addDays(t, ahead === 0 ? -7 : ahead - 7), name: `Last ${cap(WEEKDAYS[want]!)}` };
    if (wd[1] === "next") return { day: addDays(t, ahead === 0 ? 7 : ahead), name: `Next ${cap(WEEKDAYS[want]!)}` };
    return { day: addDays(t, ahead), name: cap(WEEKDAYS[want]!) };
  }
  return null;
}

/**
 * The period a message names, or null when it names none. Understands: today, tomorrow, yesterday, this week, next
 * week, last week, rest of this week, this weekend, next weekend, this month, next month, last month, rest of this
 * month, next N days, last N days, a weekday, a date, "between X and Y" and "from X to Y".
 */
export function resolveRange(text: string, o: DateOpts): ResolvedRange | null {
  const s = ` ${text.toLowerCase().replace(/[’']s\b/g, "").replace(/\s+/g, " ")} `;
  const ws = o.weekStart ?? 1;
  const t = today(o);

  const between = s.match(/\b(?:between|from) (.+?) (?:and|to|until|till|through|-) (.+?)(?= at \d| on | in |[.,;!?]| $)/);
  if (between) {
    const a = resolveDay(between[1]!, o);
    // "Monday to Friday": the end is the first such day on or after the start, not on or after today.
    const b = a ? resolveDay(between[2]!, { ...o, now: dayStart(a.day, o.tz) }) ?? resolveDay(between[2]!, o) : null;
    if (a && b && daysBetween(a.day, b.day) >= 0) return range(a.day, addDays(b.day, 1), null, "span", o);
  }

  const rest = s.match(/\b(?:rest|remainder|remaining days?) of (?:this |the )?(week|month)\b/);
  if (rest) {
    if (rest[1] === "week") return range(t, addDays(startOfWeek(t, ws), 7), "The rest of this week", "rest", o, true);
    return range(t, { y: t.m === 12 ? t.y + 1 : t.y, m: t.m === 12 ? 1 : t.m + 1, d: 1 }, "The rest of this month", "rest", o, true);
  }

  const nextN = s.match(new RegExp(`\\b(?:next|coming|following|upcoming) ${NUM_RE} (day|week)s?\\b`));
  if (nextN) {
    const n = num(nextN[1]!) * (nextN[2] === "week" ? 7 : 1);
    if (Number.isFinite(n) && n > 0 && n <= 366) return range(t, addDays(t, n + 1), `The next ${n} days`, "span", o, true);
  }
  const lastN = s.match(new RegExp(`\\b(?:last|past|previous) ${NUM_RE} (day|week)s?\\b`));
  if (lastN) {
    const n = num(lastN[1]!) * (lastN[2] === "week" ? 7 : 1);
    if (Number.isFinite(n) && n > 0 && n <= 366) return range(addDays(t, -n), addDays(t, 1), `The last ${n} days`, "span", o);
  }

  const wk = s.match(/\b(this|next|last|previous|current|coming) week\b(?!end)/);
  if (wk) {
    const shift = wk[1] === "next" || wk[1] === "coming" ? 7 : wk[1] === "last" || wk[1] === "previous" ? -7 : 0;
    const first = addDays(startOfWeek(t, ws), shift);
    return range(first, addDays(first, 7), shift > 0 ? "Next week" : shift < 0 ? "Last week" : "This week", "week", o);
  }
  const we = s.match(/\b(this|next|last|the|coming)? ?weekend\b/);
  if (we) {
    // The Saturday of the weekend that is on now or comes next; on a Sunday that is yesterday.
    const cur = weekdayOf(t);
    const sat = cur === 0 ? addDays(t, -1) : addDays(t, 6 - cur);
    const shift = we[1] === "next" ? 7 : we[1] === "last" ? -7 : 0;
    const first = addDays(sat, shift);
    return range(first, addDays(first, 2), shift > 0 ? "Next weekend" : shift < 0 ? "Last weekend" : "This weekend", "weekend", o);
  }
  const mo = s.match(/\b(this|next|last|previous|current) month\b/);
  if (mo) {
    const shift = mo[1] === "next" ? 1 : mo[1] === "last" || mo[1] === "previous" ? -1 : 0;
    const first = civilOf(Date.UTC(t.y, t.m - 1 + shift, 1));
    return range(first, civilOf(Date.UTC(t.y, t.m + shift, 1)), shift > 0 ? "Next month" : shift < 0 ? "Last month" : "This month", "month", o);
  }

  const day = resolveDay(text, o);
  if (day) return range(day.day, addDays(day.day, 1), day.name, "day", o);
  return null;
}

/**
 * A time of day in a message: "at 8 PM", "8pm", "7:30 am", "20:00", "noon", "midnight", "8 in the evening".
 * A bare "at 8" is returned with ambiguous: true, so the caller asks which half of the day instead of guessing.
 */
export function parseTime(text: string): TimeOfDay | null {
  const s = ` ${text.toLowerCase().replace(/\s+/g, " ")} `;
  if (/\b(noon|midday)\b/.test(s)) return { h: 12, min: 0 };
  if (/\bmidnight\b/.test(s)) return { h: 0, min: 0 };
  const ap = s.match(/\b(\d{1,2})(?:[:.](\d{2}))? ?(a\.?m\.?|p\.?m\.?)(?=[^a-z]|$)/);
  if (ap) {
    const h = Number(ap[1]);
    const min = ap[2] ? Number(ap[2]) : 0;
    if (h < 1 || h > 12 || min > 59) return null;
    const pm = ap[3]!.startsWith("p");
    return { h: (h % 12) + (pm ? 12 : 0), min };
  }
  const part = s.match(/\b(\d{1,2})(?:[:.](\d{2}))? (?:o'?clock )?(?:in the |at )?(morning|afternoon|evening|night)\b/);
  if (part) {
    const h = Number(part[1]);
    const min = part[2] ? Number(part[2]) : 0;
    if (h < 1 || h > 12 || min > 59) return null;
    return { h: part[3] === "morning" ? h % 12 : (h % 12) + 12, min };
  }
  const h24 = s.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (h24) return { h: Number(h24[1]), min: Number(h24[2]) };
  const bare = s.match(/\b(?:at|to) (\d{1,2})(?: o'?clock)?(?= |$)(?! (?:posts?|days?|weeks?|of|st|nd|rd|th|dec|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov)\b)/);
  if (bare) {
    const h = Number(bare[1]);
    if (h >= 13 && h <= 23) return { h, min: 0 };
    if (h >= 1 && h <= 12) return { h, min: 0, ambiguous: true };
  }
  return null;
}

/** The label for a stored range (kept on the task), rebuilt from its bounds when the words are gone. */
export function boundsLabel(from: Date, to: Date, tz: string): string {
  return spanLabel(civilAt(from, tz), civilAt(new Date(to.getTime() - 1), tz));
}
