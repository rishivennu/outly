/**
 * R1615: Home's status line under the greeting. "Next post Tue 8:00 AM" left people guessing (next post of what?
 * which week?), so it now reads as a sentence with the day spelled out the way people say it: "today", "tomorrow",
 * then the weekday and date, all in the user's own time zone.
 */
export type NextPostLine = { when: string; title: string };

const dayKey = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** "today at 8:00 AM", "tomorrow at 8:00 AM", or "Tue, Dec 30 at 8:00 AM". */
export function nextPostWhen(at: Date, timeZone: string, now: Date = new Date()): string {
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at);
  const days = Math.round((Date.parse(dayKey(at, timeZone)) - Date.parse(dayKey(now, timeZone))) / 86_400_000);
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(at);
  return `${day} at ${time}`;
}

/** What the line says, and where a tap goes: the calendar when something is booked, the composer when nothing is. */
export function nextPostCopy(next: NextPostLine | null): { lead: string; detail: string; href: string; label: string } {
  if (!next) return { lead: "No posts scheduled", detail: "Schedule one", href: "/create", label: "No posts scheduled. Schedule one" };
  const title = next.title.trim() || "Untitled post";
  return { lead: `Your next post goes live ${next.when}`, detail: title, href: "/calendar", label: `Your next post goes live ${next.when}: ${title}. Open the calendar` };
}
