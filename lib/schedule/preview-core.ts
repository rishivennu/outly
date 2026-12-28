/**
 * R1589: what the scheduling screens share, pure and client-safe: the rhythm choices, the times of day, moving a
 * proposed post to another day at the same wall-clock time, the month grid laid out Monday first, and the words a
 * day cell reads out. The calendar itself is the server's (POST /api/schedule/preview, GET /api/posts/bulk).
 */
import { frequencyLabel, ONE_PER_DAY, type Frequency } from "../agent/schedule-core";
import { addDaysKey, fromTzParts, partsInTz } from "../client/tz";
import type { BatchSummary, ConflictSummary, DayState, GridDay, Policy, TimesAlternative } from "./calendar-core";

/** The JSON a preview answers (lib/schedule/calendar-server PlanView), as the screens read it. */
export type EntryInfoJson = { at: string; kind: "scheduled" | "publishing" | "published" | "hold"; title: string | null; platforms: string[]; posts: number };
export type PlanViewJson = {
  tz: string;
  policy: Policy;
  frequency: Frequency | null;
  frequencyLabel: string;
  scope: "workspace" | "account";
  slots: { id: string; at: string }[];
  noSlot: string[];
  conflicts: ConflictSummary;
  requested: ConflictSummary | null;
  summary: BatchSummary;
  line: string;
  grid: GridDay[];
  gridFrom: string;
  entries: Record<string, EntryInfoJson>;
  holdId?: string | null;
  /** R1601: on a "times" plan: what didn't fit on its day, why, and the ways out. */
  times?: TimesViewJson | null;
  /** POST /api/schedule/preview also answers the saved rules, so the dialog starts from them. */
  prefs?: { limit: Frequency | null; intervalMin: number | null; range: { from: { h: number; min: number }; to: { h: number; min: number } } | null };
};
export type TimesViewJson = { unfit: string[]; message: string | null; alternatives: TimesAlternative[]; days: { day: string; asked: number; fit: number; blocks: string[] }[] };

/* ---------- rhythm ---------- */

export type FreqPreset = { id: string; freq: Frequency };
const f = (o: Partial<Frequency>): Frequency => ({ ...ONE_PER_DAY, ...o });
export const FREQ_PRESETS: readonly FreqPreset[] = [
  { id: "d1", freq: f({}) },
  { id: "d2", freq: f({ perDay: 2 }) },
  { id: "d3", freq: f({ perDay: 3 }) },
  { id: "e2", freq: f({ everyDays: 2 }) },
  { id: "e3", freq: f({ everyDays: 3 }) },
  { id: "w3", freq: f({ perWeek: 3 }) },
  { id: "w5", freq: f({ perWeek: 5 }) },
  { id: "wd", freq: f({ days: "weekdays" }) },
];

const same = (a: Frequency, b: Frequency) => (a.perDay ?? 1) === (b.perDay ?? 1) && (a.everyDays ?? null) === (b.everyDays ?? null) && (a.perWeek ?? null) === (b.perWeek ?? null) && (a.days ?? null) === (b.days ?? null);

/** The preset a rhythm is, or "custom" (a limit set some other way, e.g. by the Agent). Null reads as one a day. */
export function presetId(freq: Frequency | null | undefined): string {
  const x = freq ?? ONE_PER_DAY;
  return FREQ_PRESETS.find((p) => same(p.freq, x))?.id ?? "custom";
}

/** "One post a day" with a capital, for a select. */
export const rhythmLabel = (freq: Frequency | null | undefined, noun = "post") => {
  const s = frequencyLabel(freq ?? ONE_PER_DAY, noun);
  return s[0]!.toUpperCase() + s.slice(1);
};

/** A rhythm as GET /api/posts/bulk query fields. */
export function freqParams(freq: Frequency | null | undefined): Record<string, string> {
  const x = freq ?? ONE_PER_DAY;
  const out: Record<string, string> = {};
  if (x.everyDays) out.everyDays = String(x.everyDays);
  else {
    out.perDay = String(x.perDay ?? 1);
    if (x.perWeek) out.perWeek = String(x.perWeek);
  }
  if (x.days) out.days = x.days;
  return out;
}

/** A rhythm as the JSON bodies send it (null fields left out). */
export function freqBody(freq: Frequency | null | undefined): Partial<Frequency> {
  const x = freq ?? ONE_PER_DAY;
  return { perDay: x.everyDays ? 1 : (x.perDay ?? 1), ...(x.everyDays ? { everyDays: x.everyDays } : {}), ...(x.perWeek && !x.everyDays ? { perWeek: x.perWeek } : {}), ...(x.days ? { days: x.days } : {}) };
}

/* ---------- time of day ---------- */

/** "" = the creator's best times; then every half hour from 5 AM to 11:30 PM. */
export const TIME_CHOICES: readonly string[] = ["", ...Array.from({ length: 38 }, (_, i) => `${String(5 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`)];

/** {h, min} as "18:30". */
export const hmText = (t: { h: number; min: number }) => `${String(t.h).padStart(2, "0")}:${String(t.min).padStart(2, "0")}`;

export function clockLabel(hm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm);
  if (!m) return "Your best times";
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** The same wall-clock time on another day, in the creator's zone ("2027-01-05"). */
export function moveToDay(iso: string, day: string, tz: string): string {
  const p = partsInTz(new Date(iso), tz);
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return fromTzParts(y, m, d, p.h, p.min, tz).toISOString();
}

/** Another time of day ("18:30") on the same day, in the creator's zone. */
export function withClock(iso: string, hm: string, tz: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm);
  if (!m) return iso;
  const p = partsInTz(new Date(iso), tz);
  return fromTzParts(p.y, p.m, p.d, Number(m[1]), Number(m[2]), tz).toISOString();
}

export const clockOf = (iso: string, tz: string) => {
  const p = partsInTz(new Date(iso), tz);
  return `${String(p.h).padStart(2, "0")}:${String(p.min).padStart(2, "0")}`;
};

/** Every time moved by `n` days, same wall-clock time (a whole batch a day later). */
export const shiftDays = (isos: readonly string[], n: number, tz: string) =>
  isos.map((iso) => {
    const p = partsInTz(new Date(iso), tz);
    const day = addDaysKey(`${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`, n);
    return moveToDay(iso, day, tz);
  });

/* ---------- the grid ---------- */

export const civilDayKey = (c: { y: number; m: number; d: number }) => `${c.y}-${String(c.m).padStart(2, "0")}-${String(c.d).padStart(2, "0")}`;
const weekday = (c: { y: number; m: number; d: number }) => new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay();

/** Weeks of seven, Monday first, with empty cells before the first day and after the last (as the Calendar). */
export function weeksOf(grid: readonly GridDay[]): (GridDay | null)[][] {
  if (!grid.length) return [];
  const lead = (weekday(grid[0]!.civil) + 6) % 7;
  const cells: (GridDay | null)[] = [...Array.from({ length: lead }, () => null), ...grid];
  while (cells.length % 7) cells.push(null);
  const out: (GridDay | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) out.push(cells.slice(i, i + 7));
  return out;
}

/** What each state is called, in the legend and in each cell's spoken name. Never colour alone: each has a mark. */
export const DAY_STATE: Record<DayState, { label: string; mark: string }> = {
  conflict: { label: "Conflict", mark: "!" },
  proposed: { label: "New post", mark: "+" },
  existing: { label: "Already booked", mark: "•" },
  full: { label: "Full", mark: "×" },
  available: { label: "Free", mark: "" },
  off: { label: "Rest day", mark: "–" },
};

const MO = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const longDay = (c: { y: number; m: number; d: number }) => `${WD[weekday(c)]} ${c.d} ${MO[c.m - 1]}`;

/** A day cell's spoken name: "Tuesday 5 January: conflict, 1 already booked, 1 new". */
export function dayAria(g: GridDay): string {
  const bits = [DAY_STATE[g.state].label.toLowerCase()];
  if (g.existing.length) bits.push(`${g.existing.length} already booked`);
  if (g.proposed.length) bits.push(`${g.proposed.length} new`);
  return `${longDay(g.civil)}: ${bits.join(", ")}`;
}

/** Month headings for a run of days: "January 2027" where a month starts in the grid. */
export const monthName = (c: { y: number; m: number }) => `${MO[c.m - 1]} ${c.y}`;

/* ---------- conflicts ---------- */

/** The conflict days a "Keep selected dates" confirms, as the server wants them back. */
export const conflictDayKeys = (c: ConflictSummary | null | undefined) => (c?.days ?? []).map((d) => d.day);

/** A plan's times by item id, for rows to take. */
export const slotMap = (plan: Pick<PlanViewJson, "slots"> | null | undefined) => new Map((plan?.slots ?? []).map((s) => [s.id, s.at]));

/**
 * The body field a batch booking sends (bulkScheduleSchema.schedule): how it was placed, so the server checks it the
 * same way again right before it writes.
 */
export function placementBody(o: { policy: Policy; freq: Frequency | null; confirmedDays?: readonly string[]; holdId?: string | null; timing?: "same" | "separate" }) {
  return { policy: o.policy, frequency: freqBody(o.freq), ...(o.confirmedDays?.length ? { confirmedDays: [...o.confirmedDays] } : {}), ...(o.holdId ? { holdId: o.holdId } : {}), ...(o.timing === "separate" ? { timing: o.timing } : {}) };
}

/** R1601: the option the conflict dialog starts on: adjusting times when that fits every post, else free days. */
export const firstChoice = (times: Pick<PlanViewJson, "times" | "noSlot"> | null | undefined): Policy => (times?.times && !times.times.unfit.length && !times.noSlot.length ? "times" : "find");

/** R1601: "2 hours" / "90 minutes" for a gap. */
export const gapLabel = (m: number) => (m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} minutes`);
export const GAP_CHOICES: readonly number[] = [30, 60, 90, 120, 180, 240, 360];

/** The single-post 409 (calendar_conflict with single: true) as a screen reads it. */
export type RoomConflict = { message: string; next: string | null; limit: Frequency | null };
export function roomConflictOf(e: unknown): RoomConflict | null {
  if (!e || typeof e !== "object") return null;
  const x = e as { status?: number; code?: string; message?: string; data?: Record<string, unknown> };
  if (x.status !== 409 || x.code !== "calendar_conflict" || !x.data?.single) return null;
  return { message: x.message ?? "That day is already at your posting limit.", next: typeof x.data.next === "string" ? x.data.next : null, limit: (x.data.limit as Frequency) ?? null };
}

/** The batch 409 (calendar_conflict with a fresh plan): the calendar changed, or days weren't confirmed. */
export type BatchConflict = { message: string; plan: PlanViewJson | null; unconfirmed: string[] };
export function batchConflictOf(e: unknown): BatchConflict | null {
  if (!e || typeof e !== "object") return null;
  const x = e as { status?: number; code?: string; message?: string; data?: Record<string, unknown> };
  if (x.status !== 409 || x.code !== "calendar_conflict" || x.data?.single) return null;
  const plan = x.data?.plan && typeof x.data.plan === "object" ? (x.data.plan as PlanViewJson) : null;
  return { message: x.message ?? "Your calendar changed.", plan, unconfirmed: Array.isArray(x.data?.unconfirmed) ? (x.data!.unconfirmed as string[]) : [] };
}

/* ---------- R1601: own time per place ---------- */

export type PlaceTime = { platform: string; at: string };
export type BatchUnit = { id: string; index: number; title: string; at: string | null; platforms?: string[] };

/**
 * What the calendar sees of a batch: one item per post, or, when a post has its own time per place, one item per
 * distinct time (places sharing a time are one item, as the server books them). The item at the post's own time keeps
 * the post's id; the others are "<id>:<places>".
 */
export function batchUnits(items: readonly { title: string; at: string | null; parts?: readonly PlaceTime[] | null }[], nameOf: (platform: string) => string = (p) => p): BatchUnit[] {
  const out: BatchUnit[] = [];
  items.forEach((it, index) => {
    const id = String(index + 1);
    const parts = it.parts?.filter((p) => p.at) ?? [];
    if (!parts.length || parts.every((p) => p.at === parts[0]!.at)) {
      out.push({ id, index, title: it.title, at: parts[0]?.at ?? it.at });
      return;
    }
    const byTime = new Map<string, string[]>();
    for (const p of parts) byTime.set(p.at, [...(byTime.get(p.at) ?? []), p.platform]);
    for (const [at, platforms] of [...byTime].sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]))) {
      const own = at === it.at;
      out.push({ id: own ? id : `${id}:${platforms.join("_")}`, index, title: `${it.title} · ${platforms.map(nameOf).join(", ")}`, at, platforms });
    }
  });
  return out;
}

/** Times chosen per unit back onto each post: its own time and, when it has parts, the time per place. */
export function unitTimes(units: readonly BatchUnit[], times: Readonly<Record<string, string>>, count: number): { at: string | null; parts: PlaceTime[] | null }[] {
  return Array.from({ length: count }, (_, index) => {
    const mine = units.filter((u) => u.index === index);
    const at = (u: BatchUnit) => times[u.id] ?? u.at;
    if (!mine.some((u) => u.platforms)) return { at: mine[0] ? at(mine[0]) : null, parts: null };
    const parts = mine.flatMap((u) => (u.platforms ?? []).map((platform) => ({ platform, at: at(u) ?? "" }))).filter((p) => p.at);
    const first = [...parts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0]?.at ?? null;
    const own = mine.find((u) => u.id === String(index + 1));
    return { at: own ? at(own) : first, parts };
  });
}
