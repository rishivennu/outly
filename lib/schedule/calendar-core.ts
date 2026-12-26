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
export type SchedulePrefs = { limit: Frequency | null; scope: LimitScope; time: HM | null };
export const DEFAULT_SCHEDULE_PREFS: SchedulePrefs = { limit: null, scope: "workspace", time: null };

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

export function prefsOf(v: unknown): SchedulePrefs {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { limit: frequencyOf(o.limit), scope: o.scope === "account" ? "account" : "workspace", time: hmOf(o.time) };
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

export type ConflictKind = ViolationKind;
export type DayConflict = { day: string; civil: Civil; kinds: ConflictKind[]; existing: string[]; proposed: string[] };
export type ConflictSummary = {
  days: DayConflict[];
  /** New items that take part in a conflict. */
  items: string[];
  /** Days where a new item meets a post that is already on the calendar. */
  withExisting: number;
};
export const NO_CONFLICTS: ConflictSummary = { days: [], items: [], withExisting: 0 };

const KIND_ORDER: ConflictKind[] = ["frequency", "week", "gap", "exact"];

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

export type Policy = "find" | "keep" | "custom";
export const POLICIES: readonly Policy[] = ["find", "keep", "custom"];
export type CommitCheck = { ok: true; conflicts: ConflictSummary } | { ok: false; conflicts: ConflictSummary; unconfirmed: string[] };

/**
 * The check right before a schedule is written, on a calendar read inside the scheduling lock. "find" promised
 * free days, so any conflict means the calendar changed since the preview (another tab, the Agent): refuse and
 * plan again. "keep" and "custom" write conflicts only on the days the creator confirmed (`confirmed` day keys).
 */
export function commitCheck(existing: readonly CalEntry[], proposed: readonly Proposal[], o: { freq: Frequency | null; scope: LimitScope; tz: string; policy: Policy; confirmed?: readonly string[] }): CommitCheck {
  const conflicts = batchConflicts(existing, proposed, o);
  if (!conflicts.days.length) return { ok: true, conflicts };
  const ok = new Set(o.policy === "find" ? [] : (o.confirmed ?? []));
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
