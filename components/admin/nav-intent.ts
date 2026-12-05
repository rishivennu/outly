"use client";
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { useSearchParams } from "next/navigation";

export type NavGoal = { path: string; key: string };

/** One spelling of an address, the one usePathname and useSearchParams give: no trailing slash, the query re-encoded. */
const bare = (pathname: string) => pathname.replace(/(?!^)\/+$/, "");
function addr(u: URL) {
  const q = new URLSearchParams(u.search).toString();
  return q ? `${bare(u.pathname)}?${q}` : bare(u.pathname);
}

/**
 * Pure (unit tested): the page a click on a link is heading for, or null when it is not a move inside the console
 * (another origin, outside /admin, a new tab, a download, or the address already on screen, however it is spelled).
 */
export function goalOf(href: string, here: string, origin: string, o: { target?: string; download?: boolean } = {}): NavGoal | null {
  if (!href || o.download || (o.target && o.target !== "_self")) return null;
  let u: URL;
  let h: URL;
  try {
    h = new URL(here, origin);
    u = new URL(href, h);
  } catch {
    return null;
  }
  if (u.origin !== origin || !/^\/admin(\/|$)/.test(u.pathname)) return null;
  const key = addr(u);
  return key === addr(h) ? null : { path: bare(u.pathname), key };
}

/**
 * R1378: a move between admin pages keeps the page that is on screen until the next one is ready, so the tap itself
 * has to answer. A plain click on a link inside the console is remembered as the goal: the nav marks that entry at
 * once (`navPath`) and the page is flagged `pending` (globals.css dims it and runs a line under the top bar once the
 * wait passes a fifth of a second). The goal is dropped the moment the address changes, and after 10 s whatever
 * happened, so a cancelled or failed move never leaves the page dimmed.
 */
export function useNavIntent(path: string) {
  const qs = useSearchParams()?.toString() ?? "";
  const here = qs ? `${path}?${qs}` : path;
  const [goal, setGoal] = useState<NavGoal | null>(null);
  useEffect(() => setGoal(null), [here]);
  useEffect(() => {
    if (!goal) return;
    const t = window.setTimeout(() => setGoal(null), 10_000);
    return () => window.clearTimeout(t);
  }, [goal]);
  // Capture phase: next/link cancels the click's default to route it, so by the bubble phase every link looks cancelled.
  const onClickCapture = useCallback((e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a) return;
    setGoal(goalOf(a.getAttribute("href") ?? "", location.pathname + location.search, location.origin, { target: a.target, download: a.hasAttribute("download") }));
  }, []);
  const pending = !!goal && goal.key !== here;
  return { navPath: pending ? goal.path : path, pending, onClickCapture };
}

/** Pure (unit tested): a finished request that can end a wait: a page's data (Next's ?_rsc= fetch) or a script file of the build. */
export function nudgeWorthy(name: string, initiator: string): boolean {
  if (initiator === "fetch") return /[?&]_rsc=/.test(name);
  return initiator === "script" && name.includes("/_next/static/chunks/");
}

/** How long after page data or a script file arrives, and the slowing beat while a tapped move is still pending (ms). */
export const NUDGE_AFTER = 50;
export const NUDGE_WHILE = [600, 900, 1500, 2000, 2500];

/**
 * R1378: keeping the old page until the next one is ready makes every move a React transition that waits. The React
 * that ships with this Next drops a wake-up that arrives while it is in the middle of rendering such a transition: a
 * streamed piece or a script file that lands between "not ready" and "tell me when it is" answers at once, inside the
 * render, and is thrown away. Nothing else wakes the transition. Measured on the first tap from the overview: 3 moves
 * in 7 sat on the old page until the 10 s timeout above, each ending on exactly that in-render wake-up.
 *
 * Any commit makes React try its waiting work again, so this draws nothing and re-renders itself: 50 ms after page
 * data or a script file of the build finishes arriving (which also covers router.push, filters and Refresh), and on a
 * slowing beat while a tapped move is still pending. A wake-up that was not needed costs one empty render.
 */
export function MoveNudge({ on }: { on: boolean }) {
  const [, poke] = useState(0);
  useEffect(() => {
    if (typeof PerformanceObserver === "undefined") return;
    let t = 0;
    let po: PerformanceObserver | null = null;
    try {
      po = new PerformanceObserver((list) => {
        if (t || !list.getEntries().some((e) => nudgeWorthy(e.name, (e as PerformanceResourceTiming).initiatorType))) return;
        t = window.setTimeout(() => {
          t = 0;
          poke((n) => n + 1);
        }, NUDGE_AFTER);
      });
      po.observe({ type: "resource" });
    } catch {
      /* no resource timing here: the beat below still runs */
    }
    return () => {
      window.clearTimeout(t);
      po?.disconnect();
    };
  }, []);
  useEffect(() => {
    if (!on) return;
    let i = 0;
    let t = 0;
    const arm = () => {
      t = window.setTimeout(() => {
        poke((n) => n + 1);
        if (++i < NUDGE_WHILE.length) arm();
      }, NUDGE_WHILE[i]);
    };
    arm();
    return () => window.clearTimeout(t);
  }, [on]);
  return null;
}
