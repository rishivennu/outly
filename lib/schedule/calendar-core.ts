/**
 * R1589: the one calendar availability and conflict service every scheduler uses (batch uploader, Clipper series,
 * manual scheduling, Calendar moves, the Agent, the content planner). Pure: the server loads the calendar
 * (lib/schedule/calendar-server.ts) and re-runs these checks right before it writes; the screens run the same
 * functions for an instant preview.
 *
 *  - A limit counts CONTENT ITEMS. One video going to Instagram, YouTube and Facebook at once is one item. With
 *    scope "workspace" every booking also carries WORKSPACE_KEY, so the limit holds across the whole workspace,
 *    while each account keeps its own count (a destination never takes two items at the same minute).
 *  - Days are the creator's calendar days in their time zone: 8 AM and 10 PM on one date are the same day.
 *  - Existing posts never move here. Planning places only the new items, in the order given (Part 01 before
 *    Part 02), on days that still have room under the rhythm.
 */
import { EXACT_MS, Ledger, ONE_PER_DAY, WORKSPACE_KEY, dayLabel, effective, frequencyLabel, violations, weekPattern, type Booking, type Frequency, type HM, type ViolationKind } from "../agent/schedule-core";
import { addDays, atLocal, civilAt, civilKey, daysBetween, timeAt, timeLabel, weekdayOf, type Civil } from "../agent/dates-core";

export { WORKSPACE_KEY, frequencyLabel, dayLabel, type Frequency, type HM };

export type LimitScope = "workspace" | "account";
export const PER_DAY_MAX = 10;
export const EVERY_DAYS_MAX = 14;
export const PER_WEEK_MAX = 21;
/** How far ahead a batch may be planned before the rest is reported as having no free day. */
export const PLAN_HORIZON_DAYS = 365;
/** A proposed time is at least this far ahead, so it can't pass while the creator looks at the preview. */
export const PROPOSE_LEAD_MS = 15 * 60_000;

/**
 * The workspace's scheduling preferences. `limit` is the creator's own daily (or weekly) cap; null = none was set,
 * and a single post is checked only for exact clashes and platform caps, as before R1589. `time` is the preferred
 * time of day for new batches (null = the account's best times).
 */
export type TimeRange = { from: HM; to: HM };
/**
 * R1601 adds the creator's time rules (all optional, read back-compatibly): the minimum gap between two posts on one
 * account (null = DEFAULT_INTERVAL_MIN for suggestions, enforced only once set), the hours posts may go out in (null =
 * DEFAULT_RANGE), and posting times of their own per platform. The most a day takes is `limit.perDay`.
 */
export type SchedulePrefs = { limit: Frequency | null; scope: LimitScope; time: HM | null; intervalMin: number | null; range: TimeRange | null; platformTimes: Record<string, HM[]> };
/** R1601: conflicts are counted per account by default; the workspace-wide count is the creator's choice. */
export const DEFAULT_SCHEDULE_PREFS: SchedulePrefs = { limit: null, scope: "account", time: null, intervalMin: null, range: null, platformTimes: {} };
/** Rows saved from R1601 on carry this; older rows always stored the old "workspace" default, so theirs reads as unset. */
export const PREFS_VERSION = 2;
export const DEFAULT_INTERVAL_MIN = 180;
export const INTERVAL_MIN = 15;
export const INTERVAL_MAX = 720;
export const DEFAULT_RANGE: TimeRange = { from: { h: 10, min: 0 }, to: { h: 22, min: 0 } };
export const PLATFORM_TIMES_MAX = 6;

const int = (v: unknown, lo: number, hi: number): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : null;
};

/** Anything posted or stored -> a clean rhythm, or null when it names no limit. */
export function frequencyOf(v: unknown): Frequency | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const perDay = int(o.perDay, 1, PER_DAY_MAX);
  const everyDays = int(o.everyDays, 2, EVERY_DAYS_MAX);
  const perWeek = int(o.perWeek, 1, PER_WEEK_MAX);
  const days = o.days === "weekdays" || o.days === "weekends" ? o.days : null;
  if (!perDay && !everyDays && !perWeek) return days ? { ...ONE_PER_DAY, days } : null;
  return { perDay: everyDays ? 1 : perDay, everyDays, perWeek: everyDays ? null : perWeek, days };
}

/** "18:30", {h, min} -> a time of day, or null. */
export function hmOf(v: unknown): HM | null {
  if (typeof v === "string") {
    const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    return h < 24 && min < 60 ? { h, min } : null;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const h = int(o.h, 0, 23);
    const min = int(o.min, 0, 59);
    return h === null || min === null ? null : { h, min };
  }
  return null;
}
export const hmKey = (t: HM) => `${String(t.h).padStart(2, "0")}:${String(t.min).padStart(2, "0")}`;

const minuteOf = (t: HM) => t.h * 60 + t.min;
const hmAt = (m: number): HM => ({ h: Math.floor(m / 60), min: m % 60 });

/** A gap in minutes (15 min to 12 h), or null. */
export const intervalOf = (v: unknown): number | null => int(v, INTERVAL_MIN, INTERVAL_MAX);

/** {from, to} as "HH:MM" or {h, min}; at least 30 minutes long, else null. */
export function rangeOf(v: unknown): TimeRange | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const from = hmOf(o.from);
  const to = hmOf(o.to);
  return from && to && minuteOf(to) - minuteOf(from) >= 30 ? { from, to } : null;
}

/** {instagram: ["16:00", "22:00"]} cleaned: known-looking platform keys, up to PLATFORM_TIMES_MAX times each, in clock order. */
export function platformTimesOf(v: unknown): Record<string, HM[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, HM[]> = {};
  for (const [k, xs] of Object.entries(v as Record<string, unknown>).slice(0, 16)) {
    if (!/^[a-z]{1,20}$/.test(k) || !Array.isArray(xs)) continue;
    const times = [...new Map(xs.map(hmOf).filter((t): t is HM => !!t).map((t) => [hmKey(t), t])).values()].sort((a, b) => minuteOf(a) - minuteOf(b)).slice(0, PLATFORM_TIMES_MAX);
    if (times.length) out[k] = times;
  }
  return out;
}

export function prefsOf(v: unknown): SchedulePrefs {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const versioned = typeof o.v === "number" && o.v >= PREFS_VERSION;
  return {
    limit: frequencyOf(o.limit),
    scope: o.scope === "workspace" && versioned ? "workspace" : "account",
    time: hmOf(o.time),
    intervalMin: intervalOf(o.intervalMin),
    range: rangeOf(o.range),
    platformTimes: platformTimesOf(o.platformTimes),
  };
}

/** The keys a booking is counted on: every account it goes to, and the whole workspace when the limit is workspace-wide. */
export function keysFor(accounts: readonly string[], scope: LimitScope): string[] {
  const own = [...new Set(accounts.filter((a) => a && a !== WORKSPACE_KEY))];
  return scope === "workspace" ? [WORKSPACE_KEY, ...own] : own;
}

/* ---------- the calendar ---------- */

/** What already holds a time: a scheduled post, one going out now, one already out, or a reservation another flow holds. */
export type EntryKind = "scheduled" | "publishing" | "published" | "hold";
export type CalEntry = { id: string; at: Date; accounts: string[]; kind: EntryKind; title?: string | null };
/** A new item and where it would go. */
export type Proposal = { id: string; at: Date; accounts: string[]; title?: string | null };

/** R1601 "interval": two posts on one account closer than the creator's minimum gap. */
export type ConflictKind = ViolationKind | "interval";
export type DayConflict = { day: string; civil: Civil; kinds: ConflictKind[]; existing: string[]; proposed: string[] };
export type ConflictSummary = {
  days: DayConflict[];
  /** New items that take part in a conflict. */
  items: string[];
  /** Days where a new item meets a post that is already on the calendar. */
  withExisting: number;
};
export const NO_CONFLICTS: ConflictSummary = { days: [], items: [], withExisting: 0 };

const KIND_ORDER: ConflictKind[] = ["frequency", "week", "gap", "interval", "exact"];

/**
 * Where the new items break the rhythm, by day. Only conflicts that involve a new item are reported: the
 * calendar's own older overlaps are not this batch's business (and are never moved). A null rhythm means one a day
 * for a batch; callers pass the creator's limit for single posts.
 */
export function batchConflicts(existing: readonly CalEntry[], proposed: readonly Proposal[], o: { freq: Frequency | null; scope: LimitScope; tz: string }): ConflictSummary {
  if (!proposed.length) return NO_CONFLICTS;
  const fresh = new Set(proposed.map((p) => p.id));
  const bookings: Booking[] = [
    ...existing.filter((e) => !fresh.has(e.id)).map((e) => ({ id: e.id, at: e.at, accounts: keysFor(e.accounts, o.scope) })),
    ...proposed.map((p) => ({ id: p.id, at: p.at, accounts: keysFor(p.accounts, o.scope) })),
  ];
  const byDay = new Map<string, DayConflict>();
  for (const v of violations(bookings, o.freq ?? ONE_PER_DAY, o.tz)) {
    const mine = v.ids.filter((id) => fresh.has(id));
    if (!mine.length) continue;
    const key = civilKey(v.day);
    const d = byDay.get(key) ?? { day: key, civil: v.day, kinds: [], existing: [], proposed: [] };
    if (!d.kinds.includes(v.kind)) d.kinds.push(v.kind);
    for (const id of v.ids) {
      const list = fresh.has(id) ? d.proposed : d.existing;
      if (!list.includes(id)) list.push(id);
    }
    byDay.set(key, d);
  }
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const d of days) d.kinds.sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b));
  return { days, items: [...new Set(days.flatMap((d) => d.proposed))], withExisting: days.filter((d) => d.existing.length > 0).length };
}

/* ---------- planning ---------- */

const OFFSETS_MIN = [0, 240, -240, 480, -480, 120, -120];

/**
 * The times a day offers, in the order they are handed out: the first `perDay` preferred times in clock order (so
 * two a day go out morning then evening, in sequence), then every other candidate as a fallback when an account
 * already has a post at that minute.
 */
export function dayTimes(times: readonly HM[], perDay: number): HM[] {
  const uniq = (xs: HM[]) => [...new Map(xs.map((t) => [hmKey(t), t])).values()];
  let pref = uniq(times.filter((t) => t.h >= 0 && t.h < 24 && t.min >= 0 && t.min < 60));
  if (!pref.length) pref = [{ h: 19, min: 0 }, { h: 12, min: 0 }, { h: 9, min: 0 }];
  const first = pref[0]!;
  const spread = OFFSETS_MIN.map((off) => first.h * 60 + first.min + off)
    .filter((m) => m >= 0 && m < 1440)
    .map((m) => ({ h: Math.floor(m / 60), min: m % 60 }));
  const all = uniq([...pref, ...spread]);
  const byClock = (a: HM, b: HM) => a.h * 60 + a.min - (b.h * 60 + b.min);
  const main = all.slice(0, Math.max(1, perDay)).sort(byClock);
  const rest = all.slice(Math.max(1, perDay)).sort(byClock);
  return [...main, ...rest];
}

export type FindInput = {
  existing: readonly CalEntry[];
  /** New items in publishing order. */
  items: readonly { id: string; accounts: string[] }[];
  freq: Frequency | null;
  scope: LimitScope;
  tz: string;
  now: Date;
  /** The first day a new item may use (today when missing or earlier). */
  start?: Civil | null;
  /** Times of day to use, preferred first (the creator's chosen time, or their best hours). */
  times: readonly HM[];
  horizonDays?: number;
};
export type FindResult = { slots: { id: string; at: Date }[]; noSlot: string[]; first: Civil | null; last: Civil | null };

/**
 * "Find available dates": every new item on the next day with room, in order, each strictly after the one before
 * it. Existing posts and holds use up their days and are never moved. Days the rhythm leaves out are skipped.
 */
export function findAvailable(input: FindInput): FindResult {
  const f = effective(input.freq ?? ONE_PER_DAY);
  const tz = input.tz;
  const today = civilAt(input.now, tz);
  const start = input.start && daysBetween(today, input.start) > 0 ? input.start : today;
  const horizon = input.horizonDays ?? PLAN_HORIZON_DAYS;
  const pattern = weekPattern(f);
  const ledger = new Ledger(f, start);
  for (const e of input.existing) ledger.add(keysFor(e.accounts, input.scope), daysBetween(start, civilAt(e.at, tz)), e.at.getTime());
  const eligible = (c: Civil) => {
    const w = weekdayOf(c);
    if (f.days === "weekdays" && (w === 0 || w === 6)) return false;
    if (f.days === "weekends" && w !== 0 && w !== 6) return false;
    return !pattern || pattern.has(w);
  };
  const times = dayTimes(input.times, f.perDay ?? 1);
  const mainCount = Math.min(times.length, Math.max(1, f.perDay ?? 1));
  const lead = input.now.getTime() + PROPOSE_LEAD_MS;
  const slots: { id: string; at: Date }[] = [];
  const noSlot: string[] = [];
  let cursor = 0;
  let last = -Infinity;
  const seen = new Set<string>();
  for (const item of input.items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const keys = keysFor(item.accounts, input.scope);
    let placed = false;
    for (let d = cursor; d <= horizon && !placed; d++) {
      const c = addDays(start, d);
      if (!eligible(c)) continue;
      // A fallback time is only for a main time an account already uses at that minute; a main time that has
      // passed (late today) never slides to a later hour the creator didn't pick.
      let clashed = false;
      for (let ti = 0; ti < times.length; ti++) {
        if (ti >= mainCount && !clashed) break;
        const at = atLocal(c, times[ti]!, tz);
        const ms = at.getTime();
        if (ms <= lead || ms <= last) continue;
        if (!ledger.fits(keys, d, ms)) {
          if (ti < mainCount) clashed = true;
          continue;
        }
        ledger.add(keys, d, ms);
        slots.push({ id: item.id, at });
        last = ms;
        cursor = d;
        placed = true;
        break;
      }
    }
    if (!placed) noSlot.push(item.id);
  }
  const days = slots.map((s) => civilAt(s.at, tz));
  return { slots, noSlot, first: days[0] ?? null, last: days[days.length - 1] ?? null };
}

/** The next free time for one item from `from` on, keeping its time of day first. Null when the horizon is full. */
export function nextFree(existing: readonly CalEntry[], item: { id: string; accounts: string[]; at: Date }, o: { freq: Frequency | null; scope: LimitScope; tz: string; now: Date; times?: readonly HM[] }): Date | null {
  const t = timeAt(item.at, o.tz);
  const own = { h: t.h, min: t.min };
  const r = findAvailable({ existing: existing.filter((e) => e.id !== item.id), items: [item], freq: o.freq, scope: o.scope, tz: o.tz, now: o.now, start: civilAt(item.at, o.tz), times: [own, ...(o.times ?? [])] });
  return r.slots[0]?.at ?? null;
}

/* ---------- preview ---------- */

export type DayState = "conflict" | "proposed" | "existing" | "full" | "available" | "off";
export type GridDay = { key: string; civil: Civil; existing: string[]; proposed: string[]; state: DayState; left: number };

/**
 * The calendar preview: every day from `from` for `days` days, what is already there, what the batch adds, and
 * whether the day still has room. `left` is room for more content items under the rhythm (0 when full).
 */
export function calendarGrid(input: { existing: readonly CalEntry[]; proposed: readonly Proposal[]; conflicts: ConflictSummary; freq: Frequency | null; scope: LimitScope; tz: string; from: Civil; days: number; accounts: readonly string[] }): GridDay[] {
  const f = effective(input.freq ?? ONE_PER_DAY);
  const pattern = weekPattern(f);
  const watch = new Set(input.scope === "workspace" ? [WORKSPACE_KEY] : input.accounts);
  const touches = (accounts: readonly string[]) => keysFor(accounts, input.scope).some((k) => watch.has(k));
  const per = new Map<string, { existing: string[]; proposed: string[] }>();
  const put = (at: Date, id: string, kind: "existing" | "proposed") => {
    const k = civilKey(civilAt(at, input.tz));
    const d = per.get(k) ?? { existing: [], proposed: [] };
    if (!d[kind].includes(id)) d[kind].push(id);
    per.set(k, d);
  };
  const fresh = new Set(input.proposed.map((p) => p.id));
  for (const e of input.existing) if (!fresh.has(e.id) && touches(e.accounts)) put(e.at, e.id, "existing");
  for (const p of input.proposed) put(p.at, p.id, "proposed");
  const clash = new Set(input.conflicts.days.map((d) => d.day));
  const out: GridDay[] = [];
  for (let i = 0; i < Math.max(1, Math.min(400, input.days)); i++) {
    const c = addDays(input.from, i);
    const key = civilKey(c);
    const d = per.get(key) ?? { existing: [], proposed: [] };
    const w = weekdayOf(c);
    const off = (f.days === "weekdays" && (w === 0 || w === 6)) || (f.days === "weekends" && w !== 0 && w !== 6) || (!!pattern && !pattern.has(w));
    const left = Math.max(0, f.perDay! - d.existing.length - d.proposed.length);
    const state: DayState = clash.has(key) ? "conflict" : d.proposed.length ? "proposed" : off ? "off" : d.existing.length >= f.perDay! ? "full" : d.existing.length ? "existing" : "available";
    out.push({ key, civil: c, existing: d.existing, proposed: d.proposed, state, left });
  }
  return out;
}

export type BatchSummary = {
  posts: number;
  /** New items that land on a day with a conflict. */
  conflicts: number;
  conflictDays: number;
  /** Conflict days that involve a post already on the calendar. */
  existingConflictDays: number;
  frequency: string;
  time: string;
  first: string | null;
  last: string | null;
  firstDay: Civil | null;
  lastDay: Civil | null;
};

export function batchSummary(proposed: readonly Proposal[], conflicts: ConflictSummary, o: { freq: Frequency | null; time: HM | null; tz: string; noun?: string }): BatchSummary {
  const days = proposed.map((p) => civilAt(p.at, o.tz)).sort((a, b) => daysBetween(b, a));
  const first = days[0] ?? null;
  const last = days[days.length - 1] ?? null;
  return {
    posts: proposed.length,
    conflicts: conflicts.items.length,
    conflictDays: conflicts.days.length,
    existingConflictDays: conflicts.withExisting,
    frequency: frequencyLabel(o.freq ?? ONE_PER_DAY, o.noun ?? "post"),
    time: o.time ? timeLabel(o.time) : "Your best times",
    first: first ? dayLabel(first) : null,
    last: last ? dayLabel(last) : null,
    firstDay: first,
    lastDay: last,
  };
}

/* ---------- committing ---------- */

/** R1601 "times": keep each new item's date and give it a free time that day (suggestTimes). */
export type Policy = "find" | "keep" | "custom" | "times";
export const POLICIES: readonly Policy[] = ["times", "find", "keep", "custom"];
export type CommitCheck = { ok: true; conflicts: ConflictSummary } | { ok: false; conflicts: ConflictSummary; unconfirmed: string[] };

/**
 * The check right before a schedule is written, on a calendar read inside the scheduling lock. "find" promised
 * free days, so any conflict means the calendar changed since the preview (another tab, the Agent): refuse and
 * plan again. "keep" and "custom" write conflicts only on the days the creator confirmed (`confirmed` day keys).
 */
export function commitCheck(existing: readonly CalEntry[], proposed: readonly Proposal[], o: { freq: Frequency | null; scope: LimitScope; tz: string; policy: Policy; confirmed?: readonly string[]; rules?: TimeRules | null; interval?: number | null }): CommitCheck {
  // "times" promised free times on the kept dates: checked by the time rules, never by the batch's rhythm.
  const conflicts =
    o.policy === "times" && o.rules
      ? timesConflicts(existing, proposed, { rules: o.rules, scope: o.scope, tz: o.tz })
      : mergeConflicts(batchConflicts(existing, proposed, o), o.interval ? intervalConflicts(existing, proposed, { minutes: o.interval, tz: o.tz }) : NO_CONFLICTS);
  if (!conflicts.days.length) return { ok: true, conflicts };
  const ok = new Set(o.policy === "find" || o.policy === "times" ? [] : (o.confirmed ?? []));
  const unconfirmed = conflicts.days.map((d) => d.day).filter((d) => !ok.has(d));
  return unconfirmed.length ? { ok: false, conflicts, unconfirmed } : { ok: true, conflicts };
}

/** One plain sentence for a conflict summary ("2 of your 10 new posts land on days that already have a post (one post a day)."). */
export function conflictLine(c: ConflictSummary, total: number, freq: Frequency | null, noun = "post"): string {
  if (!c.days.length) return `No conflicts: every new ${noun} lands on a day with room.`;
  const n = c.items.length;
  const rhythm = frequencyLabel(freq ?? ONE_PER_DAY, noun);
  const what = c.withExisting ? "days that are already booked" : "the same days as each other";
  return `${n} of your ${total} new ${noun}${total === 1 ? "" : "s"} land${n === 1 ? "s" : ""} on ${what}, over ${rhythm}.`;
}

/** Day keys in a conflict summary, for "Keep selected dates" to send back as confirmed. */
export const conflictDays = (c: ConflictSummary) => c.days.map((d) => d.day);

/** Two times within EXACT_MS on one account read as the same slot; exported for the screens' warnings. */
export { EXACT_MS };

/* ---------- R1601: keep the dates, adjust the times ---------- */

export type TimeRules = { intervalMin: number; range: TimeRange; maxPerDay: number | null; platformTimes: Record<string, HM[]> };

/** The rules suggestTimes works by, from the creator's prefs (defaults filled in). */
export function rulesOf(p: Pick<SchedulePrefs, "limit" | "intervalMin" | "range" | "platformTimes">): TimeRules {
  return { intervalMin: p.intervalMin ?? DEFAULT_INTERVAL_MIN, range: p.range ?? DEFAULT_RANGE, maxPerDay: p.limit ? effective(p.limit).perDay : null, platformTimes: p.platformTimes ?? {} };
}

export type TimesItem = { id: string; day: Civil; accounts: string[]; platforms?: readonly string[] };
export type TimesBlock = "max" | "interval" | "range" | "past";
export type TimesAlternative =
  | { kind: "find"; label: string }
  | { kind: "interval"; minutes: number; label: string }
  | { kind: "range"; from: string; to: string; label: string }
  | { kind: "max"; perDay: number; label: string }
  | { kind: "keep"; label: string };
export type TimesDay = { day: string; civil: Civil; asked: number; fit: number; blocks: TimesBlock[] };
export type TimesResult = { slots: { id: string; at: Date }[]; unfit: string[]; days: TimesDay[]; message: string | null; alternatives: TimesAlternative[] };

const durLabel = (m: number) => (m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} minutes`);
const round5 = (m: number) => Math.round(m / 5) * 5;

/** k times spread evenly over the range (one = its middle), on 5-minute marks. */
export function gridTimes(range: TimeRange, k: number): HM[] {
  const a = minuteOf(range.from);
  const b = minuteOf(range.to);
  if (k <= 1) return [hmAt(round5((a + b) / 2))];
  return [...new Set(Array.from({ length: k }, (_, j) => Math.min(b, round5(a + (j * (b - a)) / (k - 1)))))].map(hmAt);
}

type Book = { ms: number[]; day: Map<string, number> };

class TimesLedger {
  private keys = new Map<string, Book>();
  constructor(private readonly tz: string) {}
  private of(k: string) {
    let b = this.keys.get(k);
    if (!b) this.keys.set(k, (b = { ms: [], day: new Map() }));
    return b;
  }
  add(keys: readonly string[], at: Date, day?: string) {
    const d = day ?? civilKey(civilAt(at, this.tz));
    for (const k of new Set(keys)) {
      const b = this.of(k);
      b.ms.push(at.getTime());
      b.day.set(d, (b.day.get(d) ?? 0) + 1);
    }
  }
  count(k: string, day: string) {
    return this.keys.get(k)?.day.get(day) ?? 0;
  }
  /** Why `at` doesn't fit for these keys, or null when it does. The workspace key counts the day, never the minutes. */
  block(keys: readonly string[], at: Date, day: string, rules: Pick<TimeRules, "intervalMin" | "maxPerDay">): TimesBlock | null {
    const ms = at.getTime();
    const gap = Math.max(rules.intervalMin * 60_000, EXACT_MS);
    for (const k of keys) {
      const b = this.keys.get(k);
      if (!b) continue;
      if (rules.maxPerDay !== null && (b.day.get(day) ?? 0) >= rules.maxPerDay) return "max";
      if (k !== WORKSPACE_KEY && b.ms.some((x) => Math.abs(x - ms) < gap)) return "interval";
    }
    return null;
  }
  clone() {
    const c = new TimesLedger(this.tz);
    for (const [k, b] of this.keys) c.keys.set(k, { ms: [...b.ms], day: new Map(b.day) });
    return c;
  }
}

/**
 * One day's items, in order, at the widest even spacing that fits: the range split into k points (k = n, n + 1, ...);
 * each item takes its platform's own posting times first, else the next point after the item before it that keeps
 * the interval from every post on each of its accounts (existing and new), stays under the day's maximum and is not
 * about to pass. The first k that places every item wins; otherwise the k that places the most.
 */
/** A day's clock times as instants, worked out once (the zone lookup is the slow part). Null = not on that day (a DST gap). */
const dayClock = (c: Civil, tz: string) => {
  const day = civilKey(c);
  const memo = new Map<number, Date | null>();
  return (t: HM) => {
    const m = minuteOf(t);
    if (!memo.has(m)) {
      const at = atLocal(c, t, tz);
      memo.set(m, civilKey(civilAt(at, tz)) === day ? at : null);
    }
    return memo.get(m)!;
  };
};

function placeDay(ledger: TimesLedger, items: readonly (TimesItem & { keys: string[] })[], c: Civil, rules: TimeRules, tz: string, lead: number, clock = dayClock(c, tz)) {
  const day = civilKey(c);
  const span = minuteOf(rules.range.to) - minuteOf(rules.range.from);
  const maxK = Math.min(items.length + 16, Math.floor(span / 5) + 1);
  let best: { placed: { id: string; at: Date }[]; ledger: TimesLedger } | null = null;
  // From one point up: a day that can't take every item keeps the widest spacing for the ones it can.
  for (let k = 1; k <= Math.max(maxK, items.length); k++) {
    const grid = gridTimes(rules.range, k);
    const l = ledger.clone();
    const placed: { id: string; at: Date }[] = [];
    let prev = -Infinity;
    for (const it of items) {
      const own = (it.platforms ?? []).flatMap((p) => rules.platformTimes[p] ?? []).sort((a, b) => minuteOf(a) - minuteOf(b));
      let pick: Date | null = null;
      for (const t of [...own, ...grid]) {
        const at = clock(t);
        if (at && at.getTime() > lead && at.getTime() > prev && !l.block(it.keys, at, day, rules)) {
          pick = at;
          break;
        }
      }
      if (!pick) continue;
      l.add(it.keys, pick, day);
      placed.push({ id: it.id, at: pick });
      prev = pick.getTime();
    }
    if (!best || placed.length > best.placed.length) best = { placed, ledger: l };
    if (placed.length === items.length) break;
  }
  return best!;
}

/**
 * "Keep dates, adjust times": every new item stays on its date and gets a free time that day, per destination, in the
 * creator's zone, never in the past, by the creator's rules. Existing posts never move. Items the rules can't fit are
 * listed with the reason in plain words and concrete ways out (later dates, a shorter gap, wider hours, a higher daily
 * maximum, or keeping them anyway after confirming). Spec example: an Instagram reel at 8:00 and two new ones the same
 * day, hours 10:00 to 22:00, 3 hours apart: 16:00 and 22:00.
 */
export function suggestTimes(input: { existing: readonly CalEntry[]; items: readonly TimesItem[]; rules: TimeRules; scope: LimitScope; tz: string; now: Date; noun?: string }): TimesResult {
  const { rules, tz } = input;
  const noun = input.noun ?? "post";
  const lead = input.now.getTime() + PROPOSE_LEAD_MS;
  const fresh = new Set(input.items.map((i) => i.id));
  const ledger = new TimesLedger(tz);
  for (const e of input.existing) if (!fresh.has(e.id)) ledger.add(keysFor(e.accounts, input.scope), e.at);
  const keyed = input.items.map((it) => ({ ...it, keys: keysFor(it.accounts, input.scope) }));
  const byDay = new Map<string, typeof keyed>();
  for (const it of keyed) byDay.set(civilKey(it.day), [...(byDay.get(civilKey(it.day)) ?? []), it]);
  const days = [...byDay.keys()].sort();
  const slots: { id: string; at: Date }[] = [];
  const unfit: string[] = [];
  const problems: TimesDay[] = [];
  const alt = { interval: Infinity, from: rules.range.from, to: rules.range.to, wider: false, perDay: 0 };
  for (const key of days) {
    const items = byDay.get(key)!;
    const c = items[0]!.day;
    const before = ledger.clone();
    const clock = dayClock(c, tz);
    const r = placeDay(ledger, items, c, rules, tz, lead, clock);
    for (const p of r.placed) {
      slots.push(p);
      ledger.add(items.find((i) => i.id === p.id)!.keys, p.at, key);
    }
    if (r.placed.length === items.length) continue;
    const left = items.filter((i) => !r.placed.some((p) => p.id === i.id));
    unfit.push(...left.map((i) => i.id));
    const fits = (o: Partial<TimeRules>, from = lead) => placeDay(before, items, c, { ...rules, ...o }, tz, from, clock).placed.length === items.length;
    const blocks: TimesBlock[] = [];
    if (atLocal(c, rules.range.from, tz).getTime() <= lead && fits({}, -Infinity)) blocks.push("past");
    // The day maximum is plain arithmetic; the gap and the hours are tried with it lifted when it is what binds.
    const need = Math.max(...items.flatMap((i) => i.keys.filter((k) => k !== WORKSPACE_KEY || input.scope === "workspace").map((k) => before.count(k, key) + items.filter((x) => x.keys.includes(k)).length)));
    const relax: Partial<TimeRules> = {};
    if (rules.maxPerDay !== null && need > rules.maxPerDay) {
      blocks.push("max");
      alt.perDay = Math.max(alt.perDay, Math.min(PER_DAY_MAX, need));
      relax.maxPerDay = null;
    }
    if (!fits(relax)) {
      for (let m = rules.intervalMin - 15; m >= INTERVAL_MIN; m -= 15) {
        if (fits({ ...relax, intervalMin: m })) {
          blocks.push("interval");
          alt.interval = Math.min(alt.interval, m);
          break;
        }
      }
      for (const w of [{ from: { h: 8, min: 0 }, to: { h: 23, min: 0 } }, { from: { h: 6, min: 0 }, to: { h: 23, min: 55 } }]) {
        const range = { from: minuteOf(w.from) < minuteOf(rules.range.from) ? w.from : rules.range.from, to: minuteOf(w.to) > minuteOf(rules.range.to) ? w.to : rules.range.to };
        if (minuteOf(range.from) === minuteOf(rules.range.from) && minuteOf(range.to) === minuteOf(rules.range.to)) continue;
        if (fits({ ...relax, range })) {
          blocks.push("range");
          if (minuteOf(range.from) < minuteOf(alt.from)) alt.from = range.from;
          if (minuteOf(range.to) > minuteOf(alt.to)) alt.to = range.to;
          alt.wider = true;
          break;
        }
      }
      if (!blocks.includes("interval") && !blocks.includes("range") && !blocks.includes("past")) blocks.push("interval");
    }
    problems.push({ day: key, civil: c, asked: items.length, fit: r.placed.length, blocks });
  }
  if (!problems.length) return { slots, unfit, days: [], message: null, alternatives: [] };
  const first = problems[0]!;
  const range = `${timeLabel(rules.range.from)} to ${timeLabel(rules.range.to)}`;
  const why: string[] = [];
  if (first.blocks.includes("past")) why.push("most of that day's posting hours have already passed");
  if (first.blocks.includes("max")) why.push(`your limit is ${rules.maxPerDay} post${rules.maxPerDay === 1 ? "" : "s"} a day on each account`);
  if (first.blocks.includes("interval") || first.blocks.includes("range")) why.push(`posts need ${durLabel(rules.intervalMin)} between them inside ${range}`);
  const n = (x: number) => `${x} new ${noun}${x === 1 ? "" : "s"}`;
  const more = problems.length > 1 ? ` ${problems.length - 1} more day${problems.length === 2 ? " has" : "s have"} the same problem.` : "";
  const message = `Only ${first.fit} of ${n(first.asked)} fit${first.fit === 1 ? "s" : ""} on ${dayLabel(first.civil)}: ${why.join(", and ")}.${more}`;
  const alternatives: TimesAlternative[] = [{ kind: "find", label: `Find later dates for the ${unfit.length === 1 ? "one that doesn't fit" : `${unfit.length} that don't fit`}` }];
  if (Number.isFinite(alt.interval)) alternatives.push({ kind: "interval", minutes: alt.interval, label: `Allow ${durLabel(alt.interval)} between posts` });
  if (alt.wider) alternatives.push({ kind: "range", from: hmKey(alt.from), to: hmKey(alt.to), label: `Post between ${timeLabel(alt.from)} and ${timeLabel(alt.to)}` });
  if (alt.perDay > (rules.maxPerDay ?? 0)) alternatives.push({ kind: "max", perDay: alt.perDay, label: `Allow ${alt.perDay} posts a day` });
  alternatives.push({ kind: "keep", label: "Keep the times anyway, after confirming" });
  return { slots, unfit, days: problems, message, alternatives };
}

/** Where new items break the time rules (day maximum, minimum gap, same minute) against the calendar and each other. */
export function timesConflicts(existing: readonly CalEntry[], proposed: readonly Proposal[], o: { rules: TimeRules; scope: LimitScope; tz: string }): ConflictSummary {
  const fresh = new Set(proposed.map((p) => p.id));
  const ledger = new TimesLedger(o.tz);
  for (const e of existing) if (!fresh.has(e.id)) ledger.add(keysFor(e.accounts, o.scope), e.at);
  const byDay = new Map<string, DayConflict>();
  const sorted = [...proposed].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
  const owners = new Map<string, { id: string; at: number; fresh: boolean }[]>();
  for (const e of existing) if (!fresh.has(e.id)) for (const k of keysFor(e.accounts, o.scope)) owners.set(k, [...(owners.get(k) ?? []), { id: e.id, at: e.at.getTime(), fresh: false }]);
  for (const p of sorted) {
    const keys = keysFor(p.accounts, o.scope);
    const c = civilAt(p.at, o.tz);
    const day = civilKey(c);
    const b = ledger.block(keys, p.at, day, o.rules);
    if (b) {
      const d = byDay.get(day) ?? { day, civil: c, kinds: [], existing: [], proposed: [] };
      const kind: ConflictKind = b === "max" ? "frequency" : "interval";
      if (!d.kinds.includes(kind)) d.kinds.push(kind);
      if (!d.proposed.includes(p.id)) d.proposed.push(p.id);
      const gap = Math.max(o.rules.intervalMin * 60_000, EXACT_MS);
      for (const k of keys)
        for (const x of owners.get(k) ?? [])
          if (!x.fresh && (b === "max" ? civilKey(civilAt(new Date(x.at), o.tz)) === day : Math.abs(x.at - p.at.getTime()) < gap) && !d.existing.includes(x.id)) d.existing.push(x.id);
      byDay.set(day, d);
    }
    ledger.add(keys, p.at);
    for (const k of keys) owners.set(k, [...(owners.get(k) ?? []), { id: p.id, at: p.at.getTime(), fresh: true }]);
  }
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const d of days) d.kinds.sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b));
  return { days, items: [...new Set(days.flatMap((d) => d.proposed))], withExisting: days.filter((d) => d.existing.length > 0).length };
}

/** Only the minimum gap (the creator set one): two posts on one account closer than `minutes`. */
export function intervalConflicts(existing: readonly CalEntry[], proposed: readonly Proposal[], o: { minutes: number; tz: string }): ConflictSummary {
  return timesConflicts(existing, proposed, { rules: { intervalMin: o.minutes, range: DEFAULT_RANGE, maxPerDay: null, platformTimes: {} }, scope: "account", tz: o.tz });
}

/** Two conflict summaries as one (day by day, kinds and ids merged). */
export function mergeConflicts(a: ConflictSummary, b: ConflictSummary): ConflictSummary {
  if (!b.days.length) return a;
  if (!a.days.length) return b;
  const byDay = new Map<string, DayConflict>(a.days.map((d) => [d.day, { ...d, kinds: [...d.kinds], existing: [...d.existing], proposed: [...d.proposed] }]));
  for (const d of b.days) {
    const x = byDay.get(d.day);
    if (!x) byDay.set(d.day, { ...d });
    else {
      for (const k of d.kinds) if (!x.kinds.includes(k)) x.kinds.push(k);
      for (const id of d.existing) if (!x.existing.includes(id)) x.existing.push(id);
      for (const id of d.proposed) if (!x.proposed.includes(id)) x.proposed.push(id);
    }
  }
  const days = [...byDay.values()].sort((p, q) => p.day.localeCompare(q.day));
  for (const d of days) d.kinds.sort((p, q) => KIND_ORDER.indexOf(p) - KIND_ORDER.indexOf(q));
  return { days, items: [...new Set(days.flatMap((d) => d.proposed))], withExisting: days.filter((d) => d.existing.length > 0).length };
}
