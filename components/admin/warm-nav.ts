"use client";
import { useEffect, useMemo, useRef, type FocusEvent, type PointerEvent } from "react";
import { useRouter } from "next/navigation";
import { canPreload } from "@/lib/client/preload";
import { coolPages, onRouterRefresh, saveData, warmPage } from "@/lib/client/warm";
import { onIdle } from "@/lib/client/when-idle";
import { goalOf } from "./nav-intent";

/*
 * R1632: the console asks for a page before the click, not after it. A move used to start its request on the click, so
 * every tab cost a full trip to the server with nothing on the way. Now the page is asked for when the pointer settles
 * on its link, when a finger or button goes down, or when the keyboard rests on it; and the few pages the phone bar
 * leads to are fetched one at a time once the open page is idle. Next's router hands the click that same request.
 *
 * The menu's own links carry prefetch={false}. The console has no loading screens, so Next's preview of a link brings
 * nothing to show; it only cost the server one request per visible link after every load and refresh, five at a time,
 * with the page somebody really asked for waiting behind them.
 *
 * Only the console's own menu pages are asked for (their loaders only read), never a filter, a record or an export.
 */

/** The pointer has to settle this long, so crossing the sidebar on the way to one entry does not ask for ten. */
export const DWELL_MS = 65;
/** A page shown from a copy older than this is brought up to date in place, right after it shows. */
export const KEEP_MS = 30_000;
/** The background round: first page this long after a move, then one per gap; the same page at most once a minute. */
export const FIRST_MS = 1500;
export const GAP_MS = 900;
export const AGAIN_MS = 60_000;

/** Pure (unit tested): the menu page a link leads to, or null when it is not one worth asking for ahead of the click. */
export function warmTarget(href: string, here: string, origin: string, pages: ReadonlySet<string>, o: { target?: string; download?: boolean } = {}): string | null {
  const goal = goalOf(href, here, origin, o);
  return goal && goal.key === goal.path && pages.has(goal.path) ? goal.path : null;
}

/** Pure (unit tested): which of the background pages to ask for now, in order. */
export function warmRound(list: readonly string[], path: string, asked: ReadonlyMap<string, number>, now: number): string[] {
  return list.filter((p) => p !== path && now - (asked.get(p) ?? -Infinity) >= AGAIN_MS);
}

type Copy = { kind: string; lastUsedTime: number | null; url: { pathname: string } };
/**
 * Pure (unit tested): drop the router's copy of a page when it would answer "already have it" to a real request and then
 * fetch again on the click anyway: a link preview (never the full page), or the page the visit started on, which Next
 * notes down as fetched for 5 minutes but only shows again for the first 30 seconds. A copy still good to show stays.
 */
export function dropHollow(cache: Map<string, Copy> | undefined, path: string, now: number) {
  if (!cache) return;
  for (const [k, c] of cache) if (c.url.pathname === path && c.kind === "auto" && !(c.lastUsedTime && now - c.lastUsedTime < KEEP_MS - 5000)) cache.delete(k);
}

/** `pages`: every menu page this role may open. `keep`: the ones to have ready without being asked (the phone bar's). */
export function useWarmNav(path: string, pages: readonly string[], keep: readonly string[]) {
  const router = useRouter();
  const set = useMemo(() => new Set(pages), [pages]);
  // When each page's copy was asked for (dropped when a refresh empties the router's cache), and the background round's own record.
  const held = useRef(new Map<string, number>());
  const asked = useRef(new Map<string, number>());
  const over = useRef<{ a: Element | null; t: number }>({ a: null, t: 0 });

  // Next's own copies, read through the module the router keeps them in (it is already on every page, so this fetches nothing).
  const copies = useRef<() => Map<string, Copy> | undefined>(() => undefined);
  useEffect(() => {
    import("next/dist/client/components/app-router-instance").then(
      (m) => (copies.current = () => m.getCurrentAppRouterState()?.prefetchCache as unknown as Map<string, Copy> | undefined),
      () => {},
    );
  }, []);

  const ask = useRef((_: string) => {});
  ask.current = (p: string) => {
    if (saveData()) return;
    const at = held.current.get(p);
    if (at !== undefined && Date.now() - at < KEEP_MS) return;
    // The router keeps a copy for 5 minutes and does not fetch again while it has one: keep the time of the first.
    if (at === undefined || Date.now() - at > 5 * 60_000) held.current.set(p, Date.now());
    try {
      dropHollow(copies.current(), p, Date.now());
    } catch {
      /* the router keeps its copies some other way: the request below is still a head start for most pages */
    }
    warmPage(router, p);
  };

  useEffect(
    () =>
      onRouterRefresh(router, () => {
        held.current.clear();
        coolPages();
      }),
    [router],
  );

  // Shown from an older copy: what is on screen is brought up to date in place, once the entrance has started.
  useEffect(() => {
    const at = held.current.get(path);
    if (at === undefined || Date.now() - at < KEEP_MS) return;
    const t = window.setTimeout(() => {
      held.current.delete(path);
      router.refresh();
    }, 400);
    return () => window.clearTimeout(t);
  }, [path, router]);

  useEffect(() => {
    if (!keep.length || !canPreload()) return;
    let off = false;
    let stop = () => {};
    const list = [...keep];
    const later = (ms: number) => {
      const t = window.setTimeout(() => {
        stop = onIdle(step);
      }, ms);
      stop = () => window.clearTimeout(t);
    };
    const step = () => {
      if (off || document.visibilityState === "hidden") return;
      const next = warmRound(list, path, asked.current, Date.now())[0];
      if (!next) return;
      asked.current.set(next, Date.now());
      ask.current(next);
      later(GAP_MS);
    };
    later(FIRST_MS);
    return () => {
      off = true;
      stop();
    };
  }, [path, keep]);

  useEffect(() => () => window.clearTimeout(over.current.t), []);

  return useMemo(() => {
    const pageOf = (a: Element | null) => (a ? warmTarget(a.getAttribute("href") ?? "", location.pathname + location.search, location.origin, set, { target: (a as HTMLAnchorElement).target, download: a.hasAttribute("download") }) : null);
    const link = (e: { target: EventTarget }) => (e.target as Element | null)?.closest?.("a[href]") ?? null;
    const settle = (a: Element | null, still: (a: Element) => boolean) => {
      if (a === over.current.a) return;
      window.clearTimeout(over.current.t);
      over.current.a = a;
      const p = pageOf(a);
      if (a && p) over.current.t = window.setTimeout(() => still(a) && ask.current(p), DWELL_MS);
    };
    return {
      onPointerOverCapture: (e: PointerEvent) => {
        if (e.pointerType !== "touch") settle(link(e), (a) => a.matches(":hover"));
      },
      onPointerDownCapture: (e: PointerEvent) => {
        if (e.button !== 0) return;
        const p = pageOf(link(e));
        if (p) ask.current(p);
      },
      onFocusCapture: (e: FocusEvent) => settle(link(e), (a) => a === document.activeElement),
    };
  }, [set]);
}
