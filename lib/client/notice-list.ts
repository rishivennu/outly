/*
 * R1623: the shape of a notice in the browser and the small sums behind the lists (the bell and Settings > History).
 * Pure, so the grouping, the filters and the counts are unit-tested.
 */
import { CENTRE_TABS, centreTabOf, type CentreTab } from "@/lib/notify-core";

export type Notice = {
  id: string;
  kind: string;
  tone: "danger" | "warn" | "info";
  title: string;
  body: string;
  href: string | null;
  action: string | null;
  read: boolean;
  createdAt: string;
  platform?: string | null;
  postId?: string | null;
  thumb?: string | null;
};
export type NoticeList = { notices: Notice[]; unread: number };

export const inTab = (n: Pick<Notice, "kind">, tab: CentreTab) => tab === "all" || centreTabOf(n.kind) === tab;
export const TABS = CENTRE_TABS.map(({ id, title }) => ({ id, title }));

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export type DayGroup = "Today" | "Yesterday" | "Earlier";
/** Calendar days on this device, not blocks of 24 hours: 23:50 last night is Yesterday at 00:10. */
export function dayGroup(iso: string, now = new Date()): DayGroup {
  const back = Math.round((dayOf(now) - dayOf(new Date(iso))) / 864e5);
  return back <= 0 ? "Today" : back === 1 ? "Yesterday" : "Earlier";
}
/** Newest first inside each day, days in order, empty ones left out. */
export function grouped(list: Notice[], now = new Date()): { day: DayGroup; items: Notice[] }[] {
  const sorted = [...list].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return (["Today", "Yesterday", "Earlier"] as const).map((day) => ({ day, items: sorted.filter((n) => dayGroup(n.createdAt, now) === day) })).filter((g) => g.items.length > 0);
}

export function noticeTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const m = Math.round((now.getTime() - at.getTime()) / 60_000);
  if (m < 1) return "Just now";
  if (m < 60) return `${m} min ago`;
  const g = dayGroup(iso, now);
  if (g === "Today") return `${Math.round(m / 60)} h ago`;
  if (g === "Yesterday") return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(at);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at);
}

const hit = (ids: string[] | "all", n: Notice) => ids === "all" || ids.includes(n.id);
/** What the list and the count become the moment somebody taps, before the server has answered. */
export function applyRead(l: NoticeList, ids: string[] | "all"): NoticeList {
  const gone = l.notices.filter((n) => hit(ids, n) && !n.read).length;
  return { notices: l.notices.map((n) => (hit(ids, n) ? { ...n, read: true } : n)), unread: ids === "all" ? 0 : Math.max(0, l.unread - gone) };
}
export function applyClear(l: NoticeList, ids: string[] | "all"): NoticeList {
  const gone = l.notices.filter((n) => hit(ids, n) && !n.read).length;
  return { notices: l.notices.filter((n) => !hit(ids, n)), unread: ids === "all" ? 0 : Math.max(0, l.unread - gone) };
}

/** How far a row must travel before letting go acts on it. */
export const SWIPE_AT = 84;
export const swipeAct = (dx: number, read: boolean): "clear" | "read" | null => (dx <= -SWIPE_AT ? "clear" : dx >= SWIPE_AT && !read ? "read" : null);
