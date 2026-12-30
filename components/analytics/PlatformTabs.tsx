"use client";
import NextLink from "next/link";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { usePathname, useSearchParams } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";
import { CircleAlert, Clapperboard, Clock, LayoutDashboard, Link2, TrendingUp, Users } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { useEdgeFade } from "@/lib/client/edge-fade";
import { cn } from "@/lib/utils";
import { AnimatedTabIndicator } from "@/components/ui/easy/AnimatedTabs";
import { activeTab, platformTabs, viewHref, VIEWS, withView, type LinkState, type PlatformTab, type ViewId } from "@/lib/analytics/nav-core";

const VIEW_ICON: Record<ViewId, ReactNode> = {
  overview: <LayoutDashboard className="h-4 w-4" aria-hidden="true" />,
  performance: <TrendingUp className="h-4 w-4" aria-hidden="true" />,
  audience: <Users className="h-4 w-4" aria-hidden="true" />,
  content: <Clapperboard className="h-4 w-4" aria-hidden="true" />,
  "best-time": <Clock className="h-4 w-4" aria-hidden="true" />,
};

type Tab = { key: string; href: string; label: string; icon: ReactNode; active: boolean; view: ViewId | null; state?: PlatformTab["state"] };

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
  const tabs: Tab[] = VIEWS.map((v) => ({ key: v.id, href: viewHref(v.id), label: v.label, icon: VIEW_ICON[v.id], active: at?.kind === "view" && at.id === v.id, view: v.id }));
  const plats: Tab[] = platformTabs(live, links, current).map((t) => ({ key: t.platform, href: t.href, label: PLATFORM_META[t.platform].name, icon: <PlatformOrb platform={t.platform} size={22} surface={t.platform === current ? "light" : undefined} />, active: at?.kind === "platform" && at.platform === t.platform, view: null, state: t.state }));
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
 * One row on every screen (R1624: phones too, where it used to be a menu button). The open section is a solid lime pill
 * with dark words and logo, sliding from the last one; the others are quiet words on nothing, with a light glass wash
 * under the mouse. Thin rules set the general sections apart from the platforms, and the platforms from Links.
 * R1217: on a narrow screen the row runs edge to edge of the page frame (the gutter is padding inside the scroller, so
 * the first and last tab are never clipped), the scrollbar is hidden, the edge fade (useEdgeFade) says there is more only
 * when there is, and the open tab is scrolled into the middle whenever the route changes. The page never scrolls sideways.
 * No `gseg` here: that control's phone glass repaints the chosen pill, and this one is the brand lime everywhere.
 */
export function PlatformTabs({ links }: { links: Partial<Record<Platform, LinkState>> }) {
  const { path, view, tabs, plats, extra, onOverview, swap } = useTabs(links);
  const row = useEdgeFade<HTMLElement>(`${path}?${view ?? ""}`);
  const item = (t: Tab) => {
    const L = onOverview && t.view ? NextLink : Link;
    return (
      <li key={t.href} className="shrink-0">
        <L href={t.href} prefetch={false} onClick={swap(t)} aria-current={t.active ? "page" : undefined} className={cn("relative flex h-10 touch:h-11 items-center gap-2 whitespace-nowrap rounded-full px-3.5 text-sm transition-colors duration-200 motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", t.active ? "font-semibold text-lime-foreground" : "font-medium text-muted-foreground [@media(hover:hover)]:hover:bg-foreground/[0.06] [@media(hover:hover)]:hover:text-foreground")}>
          {/* R1288: EasyUI's shared-layout pill (springMorph), one layoutId across every view and platform. */}
          {t.active && <AnimatedTabIndicator layoutId="an-tab" className="bg-lime shadow-none" />}
          <span className="relative flex items-center gap-2">
            {t.icon}
            {t.label}
            <StateMark state={t.state} active={t.active} />
          </span>
        </L>
      </li>
    );
  };
  const rule = (k: string) => <li key={k} aria-hidden="true" className="mx-1.5 h-5 w-px shrink-0 self-center bg-foreground/15" />;
  return (
    <nav ref={row} aria-label="Analytics views" data-route-tabs="" className="edge-fade -mx-[var(--frame-gutter)] overflow-x-auto overflow-y-hidden px-[var(--frame-gutter)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <ul className="flex w-max gap-0.5">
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
 * The tab bar as the analytics layout renders it (1065): it stays mounted while the views and each platform swap
 * underneath, so its pill glides and the bar itself never reloads. R1514: compact (one row, less space above).
 */
export function AnalyticsTabsBar({ links }: { links: Partial<Record<Platform, LinkState>> }) {
  return (
    <div data-route-static="" className="an-tabs page-frame pt-5 lg:pt-7">
      <PlatformTabs links={links} />
    </div>
  );
}
