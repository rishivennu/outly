import { fmtHandle } from "../handle";
import { PLATFORM_META, isPlatform } from "../domain";

/**
 * R1615: Home's status line under the greeting. "Next post Tue 8:00 AM" left people guessing (next post of what?
 * which week?), so it now reads as a sentence with the day spelled out the way people say it: "today", "tomorrow",
 * then the weekday and date, all in the user's own time zone.
 *
 * R1616: a day often holds several posts (a video to YouTube at 8, the same one to Instagram, a Reel at 6). The line
 * now knows every one going out on the next post's day, per account: "3 posts go live today", then each in turn,
 * "8:00 AM @bizwithrishi Grocery bags" (components/dashboard/NextPostLine.tsx steps through them).
 */
export type NextPostItem = { platform: string; handle: string; time: string; title: string };
export type NextPostLine = { when: string; title: string; day: string; dayKey: string; total: number; items: NextPostItem[] };

/** Never more than this many go to the page; the count in the sentence still covers the whole day. */
export const NEXT_ITEMS_MAX = 8;
/**
 * How long each of the day's posts stays on the line before the next one rises in. R1616 shipped 2 s; R1617: the user
 * asked for a slower line, so each post now holds for 4 s, long enough to read its time, account and title.
 */
export const NEXT_ROTATE_MS = 4000;

export const dayKeyOf = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const timeOf = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
const daysFrom = (at: Date, now: Date, timeZone: string) => Math.round((Date.parse(dayKeyOf(at, timeZone)) - Date.parse(dayKeyOf(now, timeZone))) / 86_400_000);

/** "today at 8:00 AM", "tomorrow at 8:00 AM", or "Tue, Dec 30 at 8:00 AM". */
export function nextPostWhen(at: Date, timeZone: string, now: Date = new Date()): string {
  const time = timeOf(at, timeZone);
  const day = nextPostDay(at, timeZone, now);
  return day.startsWith("on ") ? `${day.slice(3)} at ${time}` : `${day} at ${time}`;
}

/** "today", "tomorrow", or "on Tue, Dec 30". */
export function nextPostDay(at: Date, timeZone: string, now: Date = new Date()): string {
  const days = daysFrom(at, now, timeZone);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return `on ${new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(at)}`;
}

export type NextPostRow = {
  title: string | null;
  scheduledAt: Date | null;
  targets: { platform: string; socialAccountId: string | null; socialAccount: { username: string } | null }[];
};

/**
 * The line's data from the soonest scheduled posts (oldest first, as the Home query returns them): the next post's
 * day in the user's zone, and every delivery booked that day, one per account, soonest first. `accountIds` is the
 * viewer's reach (a picked profile, or a member's accounts); null is every account. A post whose accounts are all out
 * of reach still counts once, by its title alone, so the count never says fewer than the calendar.
 */
export function nextPostLine(rows: NextPostRow[], timeZone: string, accountIds: readonly string[] | null, now: Date = new Date()): NextPostLine | null {
  const booked = rows.filter((r): r is NextPostRow & { scheduledAt: Date } => r.scheduledAt instanceof Date);
  const first = booked[0];
  if (!first) return null;
  const key = dayKeyOf(first.scheduledAt, timeZone);
  const sameDay = booked.filter((r) => dayKeyOf(r.scheduledAt, timeZone) === key).sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  const items: NextPostItem[] = [];
  for (const r of sameDay) {
    const title = (r.title ?? "").trim() || "Untitled post";
    const time = timeOf(r.scheduledAt, timeZone);
    const seen = r.targets.filter((t) => accountIds === null || (t.socialAccountId !== null && accountIds.includes(t.socialAccountId)));
    if (!seen.length) items.push({ platform: "", handle: "", time, title });
    for (const t of seen) items.push({ platform: t.platform, handle: fmtHandle(t.socialAccount?.username), time, title });
  }
  return {
    when: nextPostWhen(first.scheduledAt, timeZone, now),
    title: (first.title ?? "").trim() || "Untitled post",
    day: nextPostDay(first.scheduledAt, timeZone, now),
    dayKey: key,
    total: items.length,
    items: items.slice(0, NEXT_ITEMS_MAX),
  };
}

const platformName = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : "");

/** One post, said in full for a screen reader: "8:00 AM, Instagram @bizwithrishi, Grocery bags". */
export function nextItemLabel(i: NextPostItem, withTime: boolean): string {
  const where = [platformName(i.platform), i.handle].filter(Boolean).join(" ");
  return [withTime ? i.time : "", where, i.title].filter(Boolean).join(", ");
}

/**
 * What the line says, and where a tap goes. One post: "Your next post goes live today at 8:00 AM", then where it goes.
 * Several that day: "3 posts go live today", then each with its own time. A tap opens that day in the calendar; with
 * nothing booked the line offers the composer.
 */
export function nextPostCopy(next: NextPostLine | null): { lead: string; detail: string; href: string; label: string; items: NextPostItem[]; timed: boolean } {
  if (!next) return { lead: "No posts scheduled", detail: "Schedule one", href: "/create", label: "No posts scheduled. Schedule one", items: [], timed: false };
  const title = next.title.trim() || "Untitled post";
  const href = next.dayKey ? `/calendar?day=${next.dayKey}` : "/calendar";
  const items = next.items.length ? next.items : [{ platform: "", handle: "", time: "", title }];
  if (next.total <= 1) {
    const lead = `Your next post goes live ${next.when}`;
    return { lead, detail: title, href, label: `${lead}: ${nextItemLabel(items[0]!, false)}. Open the calendar`, items: items.slice(0, 1), timed: false };
  }
  const lead = `${next.total} posts go live ${next.day}`;
  const more = next.total > items.length ? `; and ${next.total - items.length} more` : "";
  return { lead, detail: title, href, label: `${lead}: ${items.map((i) => nextItemLabel(i, true)).join("; ")}${more}. Open that day in the calendar`, items, timed: true };
}
