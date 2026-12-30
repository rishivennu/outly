/*
 * R1623: the wording and the arithmetic of the notices nobody's click raises (a late post, two posts on top of each
 * other, a gathered note, the evening summary). No database and no clock of its own, so every rule is unit-tested.
 */
import type { CentreTab, NotifyPrefs } from "../notify-core";

export const LATE_AFTER_MIN = 15;
/** Older than this it is not news any more: Home and Content already say it. */
export const LATE_UNTIL_MIN = 24 * 60;
export const CLASH_MIN = 10;
/** Gathered notes and the evening summary go out at 7 in the evening, the creator's own time. */
export const GATHER_HOUR = 19;
const SUNDAY = 0;

const n = (v: number) => Math.round(v).toLocaleString("en-US");
const s = (v: number) => (v === 1 ? "" : "s");
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Which gathered rhythms are due at this local hour and weekday. Sunday evening carries both. */
export function gatherDue(p: Pick<NotifyPrefs, "freq">, hour: number, weekday: number): { every: "daily" | "weekly"; days: number }[] {
  if (hour !== GATHER_HOUR) return [];
  const has = (e: string) => Object.values(p.freq).includes(e as "daily");
  return [...(has("daily") ? [{ every: "daily" as const, days: 1 }] : []), ...(weekday === SUNDAY && has("weekly") ? [{ every: "weekly" as const, days: 7 }] : [])];
}

const ABOUT: Record<CentreTab, string> = { all: "other", performance: "about your numbers", publishing: "about your posts", messages: "from your audience", account: "about your account" };
/** "5 updates today" and what they were about. Counts are rows that exist; nothing to count means no note. */
export function gatherCopy(every: "daily" | "weekly", by: { tab: string; n: number }[]) {
  const rows = by.filter((b) => b.n > 0).sort((a, b) => b.n - a.n);
  const total = rows.reduce((t, b) => t + b.n, 0);
  if (!total) return null;
  const name = (tab: string) => ABOUT[tab as CentreTab] ?? "other";
  return {
    title: `${n(total)} update${s(total)} ${every === "daily" ? "today" : "this week"}`,
    body: `${list(rows.slice(0, 3).map((b) => `${n(b.n)} ${name(b.tab)}`))}. Open your notifications to catch up.`,
  };
}

export interface DayGain {
  id: string;
  title: string;
  platform: string;
  views: number;
}
/** The evening summary: views the platforms added in the last 24 hours, and the post that brought most of them. */
export function summaryCopy(rows: DayGain[], before: number, gathered = 0) {
  const total = rows.reduce((t, r) => t + r.views, 0);
  if (total <= 0) return null;
  const best = rows.reduce((a, b) => (b.views > a.views ? b : a));
  // A percentage of a handful of views says nothing.
  const pct = before >= 50 ? Math.round(((total - before) / before) * 100) : null;
  const versus = pct === null || Math.abs(pct) < 5 ? "" : pct > 0 ? `${n(pct)}% more than the day before.` : `${n(-pct)}% fewer than the day before.`;
  const parts = versus ? [versus] : [];
  parts.push(rows.length > 1 ? `Most came from "${best.title}" on ${best.platform} (${n(best.views)}).` : `All from "${best.title}" on ${best.platform}.`);
  if (gathered > 0) parts.push(`${n(gathered)} more update${s(gathered)} in your notifications.`);
  return { title: `${n(total)} view${s(total)} in the last 24 hours`, body: parts.join(" "), bestId: best.id };
}

export interface Slot {
  id: string;
  at: number;
  format: string;
  batchId: string | null;
  splitGroup: string | null;
  accounts: string[];
}
/**
 * Two bookings on one account within CLASH_MIN. A batch, and one post split by platform, were booked together on
 * purpose; a story next to a post is normal. Returns the earliest clash of `p`, or null.
 */
export function clashOf(p: Slot, others: Slot[]): Slot | null {
  const hit = others.filter(
    (o) =>
      o.id !== p.id &&
      Math.abs(o.at - p.at) < CLASH_MIN * 60_000 &&
      !(p.batchId && p.batchId === o.batchId) &&
      !(p.splitGroup && p.splitGroup === o.splitGroup) &&
      (o.format === "story") === (p.format === "story") &&
      o.accounts.some((a) => p.accounts.includes(a)),
  );
  return hit.sort((a, b) => a.at - b.at)[0] ?? null;
}
export const clashKey = (a: Slot, b: Slot) => `clash:${[a, b].sort((x, y) => (x.id < y.id ? -1 : 1)).map((x) => `${x.id}@${Math.round(x.at / 60_000)}`).join(":")}`;

