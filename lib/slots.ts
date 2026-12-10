/**
 * R1421: weekly posting slots (the queue). A slot is a weekday and a wall-clock time in the owner's time zone; the
 * composer's "Next queue slot" books the earliest one that is far enough ahead and no scheduled post already takes.
 * Pure and client-safe: the settings card, the API routes and the tests share the same rules.
 */
import { addDaysKey, dayKey, fromTzParts } from "@/lib/client/tz";

/** day: 0 = Sunday ... 6 = Saturday (Date.getDay). time: "HH:MM", 24-hour. */
export type Slot = { day: number; time: string };

export const MAX_SLOTS = 50;
export const SLOT_STEP_MIN = 5;
/** The scheduler refuses anything under a minute away (launchPost); five more leave time to press Schedule. */
export const SLOT_LEAD_MS = 5 * 60_000;
export const LOOKAHEAD_DAYS = 8 * 7;
/** A post booked this close to a slot takes it. Half a step, so one post never takes two neighbouring slots. */
export const TAKEN_WITHIN_MS = (SLOT_STEP_MIN * 60_000) / 2;
/** R1431: a slot the studio already showed is still booked as picked down to launch's own floor of a minute. */
export const QUEUE_KEEP_MS = 60_000;

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** The order the studio lays out a week in (the calendar starts on Monday). */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

const TIME_RE = /^(\d{1,2}):(\d{2})$/;

/** "9:05" or "09:05" -> 545, or null when it isn't a time of day. */
export function toMinute(time: string): number | null {
  const m = TIME_RE.exec(time.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

export const toTime = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** "9:05 AM", the way the date picker writes times. */
export function timeLabel(time: string) {
  const min = toMinute(time) ?? 0;
  const h = Math.floor(min / 60);
  return `${h % 12 || 12}:${String(min % 60).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

export const slotLabel = (s: Slot) => `${WEEKDAYS[s.day]} ${timeLabel(s.time)}`;

/** The slot whose remove button takes focus once `removed` goes: the next one in the Monday-first list, else the one before. */
export function focusAfterRemove(slots: readonly Slot[], removed: Slot): Slot | null {
  const shown = WEEK_ORDER.flatMap((d) => slots.filter((s) => s.day === d));
  const i = shown.findIndex((s) => s.day === removed.day && s.time === removed.time);
  if (i < 0) return null;
  return shown[i + 1] ?? shown[i - 1] ?? null;
}

export type SlotsResult = { ok: true; slots: Slot[] } | { ok: false; error: string };

/** Checks a list from a person or a request: sorted by day then time, repeats folded into one, at most MAX_SLOTS. */
export function normaliseSlots(input: unknown): SlotsResult {
  if (!Array.isArray(input)) return { ok: false, error: "Send the slots as a list." };
  const seen = new Set<number>();
  const out: { day: number; minute: number }[] = [];
  for (const raw of input) {
    const s = raw as Partial<Slot> | null;
    if (!s || typeof s !== "object" || !Number.isInteger(s.day) || (s.day as number) < 0 || (s.day as number) > 6 || typeof s.time !== "string")
      return { ok: false, error: "Each slot needs a day of the week and a time." };
    const minute = toMinute(s.time);
    if (minute === null) return { ok: false, error: `${s.time} isn't a time of day. Use the 24-hour form, like 09:00 or 18:30.` };
    if (minute % SLOT_STEP_MIN) return { ok: false, error: `Slots are on a ${SLOT_STEP_MIN}-minute step. Pick a time like ${timeLabel(toTime(minute - (minute % SLOT_STEP_MIN)))} instead of ${timeLabel(s.time)}.` };
    const key = (s.day as number) * 1440 + minute;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ day: s.day as number, minute });
  }
  if (out.length > MAX_SLOTS) return { ok: false, error: `You can keep up to ${MAX_SLOTS} slots. Remove some first.` };
  out.sort((a, b) => a.day - b.day || a.minute - b.minute);
  return { ok: true, slots: out.map((s) => ({ day: s.day, time: toTime(s.minute) })) };
}

/** The weekday of a "YYYY-MM-DD" day key, 0 = Sunday. */
const weekdayOfKey = (key: string) => new Date(`${key}T12:00:00Z`).getUTCDay();

/**
 * The earliest slot at least SLOT_LEAD_MS after `now` that no time in `taken` sits within TAKEN_WITHIN_MS of,
 * looking LOOKAHEAD_DAYS ahead. Wall-clock times are read in `timezone` day by day, so a 9:00 slot stays 9:00 across a
 * DST change; a time the clocks skip moves forward by the gap and a repeated one is its first instance (fromTzParts).
 * Null when there are no slots or every one in the window is taken.
 */
export function nextOpenSlot(slots: readonly Slot[], timezone: string, now: Date, taken: readonly (Date | string | number)[] = []): Date | null {
  const byDay = new Map<number, number[]>();
  for (const s of slots) {
    const minute = toMinute(s.time);
    if (minute === null || !Number.isInteger(s.day) || s.day < 0 || s.day > 6) continue;
    byDay.set(s.day, [...(byDay.get(s.day) ?? []), minute]);
  }
  if (!byDay.size) return null;
  const earliest = now.getTime() + SLOT_LEAD_MS;
  const until = now.getTime() + LOOKAHEAD_DAYS * 86_400_000;
  const busy = taken.map((t) => new Date(t).getTime()).filter(Number.isFinite);
  const today = dayKey(now, timezone);
  for (let i = 0; i <= LOOKAHEAD_DAYS; i++) {
    const key = addDaysKey(today, i);
    const minutes = byDay.get(weekdayOfKey(key));
    if (!minutes) continue;
    const [y, m, d] = key.split("-").map(Number);
    const times = minutes.map((min) => fromTzParts(y, m, d, Math.floor(min / 60), min % 60, timezone).getTime()).sort((a, b) => a - b);
    for (const t of times) {
      if (t < earliest) continue;
      if (t > until) return null;
      if (busy.some((b) => Math.abs(b - t) < TAKEN_WITHIN_MS)) continue;
      return new Date(t);
    }
  }
  return null;
}

/**
 * R1431: true when `at` is one of the slots, at least QUEUE_KEEP_MS after `now`, inside the look-ahead window and not
 * taken. The studio sends the slot it showed; this says whether it can still be booked as is.
 */
export function slotOpenAt(slots: readonly Slot[], timezone: string, now: Date, at: Date, taken: readonly (Date | string | number)[] = []): boolean {
  const t = at.getTime();
  if (!Number.isFinite(t) || t < now.getTime() + QUEUE_KEEP_MS || t > now.getTime() + LOOKAHEAD_DAYS * 86_400_000) return false;
  return nextOpenSlot(slots, timezone, new Date(t - SLOT_LEAD_MS), taken)?.getTime() === t;
}
