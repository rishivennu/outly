/**
 * R1534: the posts already booked in the next three weeks, as Launch's picker shows them (app/api/queue/booked).
 * Pure: grouped by day in the creator's own time zone, and the two short lines the When card says.
 */
import { addDaysKey, dayKey } from "@/lib/client/tz";
import { PLATFORM_META, type Platform } from "@/lib/domain";

export type Booked = { id: string; at: string; title: string; status: string; platforms: string[] };

/** A post within this much of a half-hour slot marks that slot on the picker. */
export const NEAR_SLOT_MS = 15 * 60_000;

/** Pure. Booked posts by day (YYYY-MM-DD in `tz`), each day soonest first. */
export function bookedByDay(list: readonly Booked[], tz: string): Map<string, Booked[]> {
  const out = new Map<string, Booked[]>();
  for (const b of [...list].sort((x, y) => +new Date(x.at) - +new Date(y.at))) {
    const t = new Date(b.at);
    if (Number.isNaN(+t)) continue;
    const k = dayKey(t, tz);
    out.set(k, [...(out.get(k) ?? []), b]);
  }
  return out;
}

/** Pure. The booked posts close to one slot (same day, within NEAR_SLOT_MS either side). */
export function nearSlot(day: readonly Booked[] | undefined, at: Date): Booked[] {
  return (day ?? []).filter((b) => Math.abs(+new Date(b.at) - +at) < NEAR_SLOT_MS);
}

const join = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));

/** Pure. "Instagram and YouTube"; a platform Outlly doesn't know is left out. */
export function platformsText(platforms: readonly string[]): string {
  return join(platforms.flatMap((p) => (PLATFORM_META[p as Platform] ? [PLATFORM_META[p as Platform].name] : [])));
}

export const bookedTime = (b: Booked, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(b.at));
const dayLabel = (key: string, tz: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d, 12)));
};

/** Pure. What else goes out on the picked day, or null when nothing does: "Also that day: 9:00 AM on Instagram and 8:00 PM on YouTube and X." */
export function sameDayLine(byDay: Map<string, Booked[]>, at: Date, tz: string): string | null {
  const day = byDay.get(dayKey(at, tz));
  if (!day?.length) return null;
  const parts = day.slice(0, 3).map((b) => {
    const on = platformsText(b.platforms);
    return on ? `${bookedTime(b, tz)} on ${on}` : bookedTime(b, tz);
  });
  const more = day.length - parts.length;
  return `Also that day: ${more > 0 ? `${parts.join(", ")} and ${more} more` : join(parts)}.`;
}

/**
 * Pure. The busy days ahead, from `today` for `days` days, so a free one is easy to pick:
 * "Already booked: Sat, Dec 20 (2) · Mon, Dec 22 and 2 more days." Null when nothing is booked.
 */
export function busyDaysLine(byDay: Map<string, Booked[]>, today: string, tz: string, days = 21, max = 4): string | null {
  const busy: string[] = [];
  for (let i = 0; i < days; i++) {
    const k = addDaysKey(today, i);
    const n = byDay.get(k)?.length ?? 0;
    if (n) busy.push(`${dayLabel(k, tz)}${n > 1 ? ` (${n})` : ""}`);
  }
  if (!busy.length) return null;
  const shown = busy.slice(0, max);
  const more = busy.length - shown.length;
  return `Already booked: ${shown.join(" · ")}${more > 0 ? ` and ${more} more ${more === 1 ? "day" : "days"}` : ""}.`;
}
