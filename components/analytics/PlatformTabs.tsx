"use client";
import NextLink from "next/link";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown, CircleAlert, Clapperboard, Clock, LayoutDashboard, Link2, TrendingUp, Users } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { FIT_LABEL, useFitRow } from "@/lib/client/fit-row";
import { cn } from "@/lib/utils";
import { T } from "@/lib/motion/tokens";
import { AnimatedTabIndicator } from "@/components/ui/easy/AnimatedTabs";
import { activeTab, LIVE_HREF, LIVE_LABEL, platformTabs, viewHref, VIEWS, withView, type LinkState, type PlatformTab, type ViewId } from "@/lib/analytics/nav-core";
import { useLiveOn } from "@/lib/client/live-board";

const VIEW_ICON: Record<ViewId, ReactNode> = {
  overview: <LayoutDashboard className="h-4 w-4" aria-hidden="true" />,
  performance: <TrendingUp className="h-4 w-4" aria-hidden="true" />,
  audience: <Users className="h-4 w-4" aria-hidden="true" />,
  content: <Clapperboard className="h-4 w-4" aria-hidden="true" />,
  "best-time": <Clock className="h-4 w-4" aria-hidden="true" />,
};

type Tab = { key: string; href: string; label: string; icon: ReactNode; active: boolean; view: ViewId | null; platform?: Platform; state?: PlatformTab["state"] };

/**
 * R1629: the Live Counts tab's dot. It pulses only while this tab holds an open stream of new numbers (the page sets
 * that), so it never claims to be live when it is not. currentColor: lime on the bar, dark on the chosen lime pill.
 */
function LiveDot({ on }: { on: boolean }) {
  return (
    <span className="relative grid h-4 w-4 place-items-center" aria-hidden="true">
      {on && <span className="absolute h-2.5 w-2.5 animate-ping rounded-full bg-current opacity-60 motion-reduce:hidden" />}
      <span className="relative h-2 w-2 rounded-full bg-current" />
    </span>
  );
}

/** A linked platform whose accounts all need a sign-in again says so in words for screen readers and with an icon (never colour alone). */
function StateMark({ state, active }: { state?: PlatformTab["state"]; active?: boolean }) {
  if (state === "reconnect")
    return (
      <>
        <CircleAlert className={cn("h-3.5 w-3.5", !active && "text-warning-ink")} aria-hidden="true" />
        <span className="sr-only">, needs reconnect</span>
      </>
    );
  if (state === "none") return <span className="sr-only">, not connected</span>;
  return null;
}

/**
 * R1514: the views first (Overview, Performance, Audience, Content, Best time), then only the platforms this person
 * has linked, in a fixed priority order, then Links. The views are one page: on /analytics a view tab swaps the
 * section in place (history.pushState, no server trip) and the date range, account pick and numbers stay as they are.
 */
function useTabs(links: Partial<Record<Platform, LinkState>>) {
  const path = usePathname();
  const params = useSearchParams();
  const live = useLivePlatforms();
  const at = activeTab(path, params?.get("view") ?? null);
  const current = at?.kind === "platform" && (live as readonly string[]).includes(at.platform) ? (at.platform as Platform) : null;
  const liveOn = useLiveOn();
  const isLive = at?.kind === "live";
  const views: Tab[] = VIEWS.map((v) => ({ key: v.id, href: viewHref(v.id), label: v.label, icon: VIEW_ICON[v.id], active: at?.kind === "view" && at.id === v.id, view: v.id }));
  // R1629: Live Counts sits right after the Overview. It is its own page, so `view` is null and it never swaps in place.
  const liveTab: Tab = { key: "live", href: LIVE_HREF, label: LIVE_LABEL, icon: <span className={isLive ? undefined : "text-lime-ink"}><LiveDot on={liveOn} /></span>, active: isLive, view: null };
  const tabs: Tab[] = [views[0], liveTab, ...views.slice(1)];
  const plats: Tab[] = platformTabs(live, links, current).map((t) => ({ key: t.platform, href: t.href, label: PLATFORM_META[t.platform].name, icon: <PlatformOrb platform={t.platform} size={22} />, platform: t.platform, active: at?.kind === "platform" && at.platform === t.platform, view: null, state: t.state }));
  // R1458: tracked short links keep their own tab, after the platforms.
  const extra: Tab[] = [{ key: "links", href: "/analytics/links", label: "Links", icon: <Link2 className="h-4 w-4" aria-hidden="true" />, active: at?.kind === "links", view: null }];
  const onOverview = path === "/analytics";
  /** A view tab on the Overview page: change ?view= in place, so nothing reloads. */
  const swap = (t: Tab) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onOverview || !t.view || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    // Any other param (a spike alert's ?account=) stays in the address.
    if (!t.active) window.history.pushState(null, "", withView(window.location.search, t.view));
  };
  return { path, view: params?.get("view") ?? null, tabs, plats, extra, onOverview, swap };
}

/**
 * From 1280px up (R1624, R1625: a phone or a tablet has the menu button below): one row. The open section is a solid lime pill
 * with dark words and logo, sliding from the last one; the others are quiet words on nothing, with a light glass wash
 * under the mouse. Thin rules set the general sections apart from the platforms, and the platforms from Links.
 * R1625 (user, 12-30: "adjust this to the social nav bar size"): one track as wide and as tall (44px) as the profiles
 * bar below it, the sections sharing the width. A row too long for the page drops the closed platforms to their logos.
 * R1217: on a narrow screen the row runs edge to edge of the page frame (the gutter is padding inside the scroller, so
 * the first and last tab are never clipped), the scrollbar is hidden, the edge fade (useFitRow) says there is more only
 * when there is, and the open tab is scrolled into the middle whenever the route changes. The page never scrolls sideways.
 * No `gseg` here: that control's phone glass repaints the chosen pill, and this one is the brand lime everywhere.
 */
export function PlatformTabs({ links }: { links: Partial<Record<Platform, LinkState>> }) {
  const { path, view, tabs, plats, extra, onOverview, swap } = useTabs(links);
  const at = `${path}?${view ?? ""}`;
  const row = useFitRow<HTMLElement>(at, `${plats.map((t) => `${t.platform}:${t.state}`).join()}#${at}`, false);
  const item = (t: Tab) => {
    const L = onOverview && t.view ? NextLink : Link;
    return (
      <li key={t.href} className="shrink-0 grow">
        {/* 36px of pill in a 44px track; `before` makes the whole height the target. */}
        <L href={t.href} prefetch={false} onClick={swap(t)} title={t.platform ? t.label : undefined} aria-current={t.active ? "page" : undefined} className={cn("relative flex h-9 w-full items-center justify-center gap-2 whitespace-nowrap rounded-full px-3.5 text-sm before:absolute before:inset-x-0 before:-inset-y-1 transition-colors duration-200 motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", t.active ? "font-semibold text-lime-foreground" : "font-medium text-muted-foreground [@media(hover:hover)]:hover:bg-foreground/[0.06] [@media(hover:hover)]:hover:text-foreground")}>
          {/* R1288: EasyUI's shared-layout pill (springMorph), one layoutId across every view and platform. */}
          {t.active && <AnimatedTabIndicator layoutId="an-tab" className="bg-lime shadow-none" />}
          <span className="relative flex items-center gap-2">
            {/* On the lime pill a logo is the dark one, in both themes. */}
            {t.active && t.platform ? <PlatformOrb platform={t.platform} size={22} surface="light" /> : t.icon}
            {t.platform && !t.active ? <span className={FIT_LABEL}>{t.label}</span> : t.label}
            <StateMark state={t.state} active={t.active} />
          </span>
        </L>
      </li>
    );
  };
  const rule = (k: string) => <li key={k} aria-hidden="true" className="mx-1.5 h-5 w-px shrink-0 self-center bg-foreground/15" />;
  return (
    <nav ref={row} aria-label="Analytics views" data-route-tabs="" className="max-xl:hidden edge-fade group/fit -mx-[var(--frame-gutter)] overflow-x-auto overflow-y-hidden px-[var(--frame-gutter)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <ul className="flex h-11 w-max min-w-full items-center gap-0.5 rounded-full bg-secondary/50 px-1 hairline">
        {tabs.map(item)}
        {plats.length > 0 && rule("r1")}
        {plats.map(item)}
        {rule("r2")}
        {extra.map(item)}
      </ul>
    </nav>
  );
}

/**
 * Phones and tablets (under 1280px): the same tabs as one compact menu button, grouped, so the bar is a single 44px row
 * as wide as the profiles bar below it. From 640px the sections and the platforms stand side by side in the open menu.
 * Tablets since R1625 (user, 12-30: "for the tablets screen also use dropdowns"). R1624 had replaced the phone's with
 * the swiping row; back since R1625 (user, 12-30: "you have changed the analytics drop down for the mobile screen, so
 * roll back this change").
 */
export function AnalyticsMenu({ links }: { links: Partial<Record<Platform, LinkState>> }) {
  const { path, view, tabs, plats, extra, onOverview, swap } = useTabs(links);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const reduce = useReducedMotion();
  const all = [...tabs, ...plats, ...extra];
  const cur = all.find((t) => t.active) ?? tabs[0];
  useEffect(() => setOpen(false), [path, view]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const row = (t: Tab) => {
    const L = onOverview && t.view ? NextLink : Link;
    return (
      <li key={t.href}>
        <L
          href={t.href}
          prefetch={false}
          onClick={(e: MouseEvent<HTMLAnchorElement>) => {
            swap(t)(e);
            setOpen(false);
          }}
          aria-current={t.active ? "page" : undefined}
          className={cn("flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", t.active ? "bg-secondary text-foreground" : "text-muted-foreground active:bg-secondary/70 [@media(hover:hover)]:hover:bg-secondary/50 [@media(hover:hover)]:hover:text-foreground")}
        >
          {/* One width for the line icons and the logos, so every name starts at the same place. */}
          <span className="grid w-[22px] shrink-0 place-items-center">{t.icon}</span>
          <span className="flex-1">{t.label}</span>
          <StateMark state={t.state} />
          {t.active && <span className="h-1.5 w-1.5 rounded-full bg-lime" aria-hidden="true" />}
        </L>
      </li>
    );
  };
  const label = "px-3 pb-1 pt-2 text-xs font-semibold text-muted-foreground";
  return (
    <div ref={box} className="relative xl:hidden">
      <button ref={btn} type="button" aria-expanded={open} aria-controls="an-menu" onClick={() => setOpen((o) => !o)} className="glass flex h-11 w-full items-center gap-2.5 rounded-full px-4 text-[15px] font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <span className="sr-only">Analytics view: </span>
        {cur.icon}
        <span className="min-w-0 flex-1 truncate text-left">{cur.label}</span>
        <StateMark state={cur.state} />
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
      </button>
      {open && (
        <motion.nav
          id="an-menu"
          aria-label="Analytics views"
          initial={reduce ? false : { opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={T.glide}
          className="absolute inset-x-0 top-full z-40 mt-2 max-h-[70dvh] overflow-y-auto overscroll-contain rounded-[22px] bg-popover p-2 text-popover-foreground shadow-lg hairline"
        >
          <div className={cn(plats.length > 0 && "sm:grid sm:grid-cols-2 sm:gap-x-2")}>
            <div>
              <p className={label}>Analytics</p>
              <ul>{tabs.map(row)}</ul>
            </div>
            {plats.length > 0 && (
              <div>
                <p className={label}>Platforms</p>
                <ul>{plats.map(row)}</ul>
              </div>
            )}
          </div>
          <ul className="mt-1 border-t border-border/60 pt-1">{extra.map(row)}</ul>
        </motion.nav>
      )}
    </div>
  );
}

/**
 * The tab bar as the analytics layout renders it (1065): it stays mounted while the views and each platform swap
 * underneath, so its pill glides and the bar itself never reloads. R1514: compact (one row, less space above), with
 * the menu in place of the row under 1280px.
 */
export function AnalyticsTabsBar({ links }: { links: Partial<Record<Platform, LinkState>> }) {
  return (
    <div data-route-static="" className="an-tabs page-frame pt-5 lg:pt-7">
      <PlatformTabs links={links} />
      <AnalyticsMenu links={links} />
    </div>
  );
}
