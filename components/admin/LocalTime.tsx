"use client";
import { useSyncExternalStore } from "react";

const never = () => () => {};

/**
 * R1379: a clock time on the reader's own clock ("02:17 PM"). The server runs in UTC and cannot know the reader's
 * time zone, so a time printed into the server HTML disagreed with the browser's first render. React then threw the
 * page's server HTML away and built the page again (error 418) on every load of Overview, Users, Waitlist and
 * AI Intelligence Management. Here the server HTML and the render that hydrates it both say `until`, and the time
 * takes its place in the next render. Anything React creates in the browser (a tab switch, a refresh) shows the
 * time at once.
 */
export function LocalTime({ at, seconds = false, until = "just now" }: { at: Date; seconds?: boolean; until?: string }) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  if (!inBrowser || Number.isNaN(at.getTime())) return <>{until}</>;
  return <>{at.toLocaleTimeString([], seconds ? { hour: "2-digit", minute: "2-digit", second: "2-digit" } : { hour: "2-digit", minute: "2-digit" })}</>;
}

/**
 * R1529: a calendar date ("17 Dec 2026") on the reader's own clock. The server HTML and the render that hydrates it
 * both print the UTC date, so they always agree (no error 418); the browser's own date takes its place in the next
 * render. The two differ only for times near midnight, so the text almost never visibly changes.
 */
export function LocalDate({ at, opts }: { at: Date | string; opts: Intl.DateTimeFormatOptions }) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  const d = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return null;
  return <>{d.toLocaleDateString("en-GB", inBrowser ? opts : { ...opts, timeZone: "UTC" })}</>;
}
