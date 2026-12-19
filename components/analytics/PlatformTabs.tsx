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
import { useEdgeFade } from "@/lib/client/edge-fade";
import { cn } from "@/lib/utils";
import { T } from "@/lib/motion/tokens";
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
function StateMark({ state }: { state?: PlatformTab["state"] }) {
  if (state === "reconnect")
    return (
      <>
        <CircleAlert className="h-3.5 w-3.5 text-warning-ink" aria-hidden="true" />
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
  const plats: Tab[] = platformTabs(live, links, current).map((t) => ({ key: t.platform, href: t.href, label: PLATFORM_META[t.platform].name, icon: <PlatformOrb platform={t.platform} size={22} />, active: at?.kind === "platform" && at.platform === t.platform, view: null, state: t.state }));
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
 * Desktop and tablet: one compact row, sideways scrolling when it runs out of room. R1217: on a narrow screen the row
 * runs edge to edge of the page frame (the gutter is padding inside the scroller, so the first and last tab are never
 * clipped), the scrollbar is hidden, the edge fade (useEdgeFade) says there is more only when there is, and the chosen
 * tab is scrolled into the middle whenever the route changes. The page itself never scrolls sideways.
 */
export function PlatformTabs({ links }: { links: Partial<Record<Platform, LinkState>> }) {
  const { path, view, tabs, plats, extra, onOverview, swap } = useTabs(links);
  const row = useEdgeFade<HTMLElement>(`${path}?${view ?? ""}`);
  const item = (t: Tab) => {
    const L = onOverview && t.view ? NextLink : Link;
    return (
      <li key={t.href} className="shrink-0">
        <L href={t.href} prefetch={false} onClick={swap(t)} aria-current={t.active ? "page" : undefined} className={cn("relative flex h-10 touch:h-11 items-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", t.active ? "text-foreground" : "text-muted-foreground [@media(hover:hover)]:hover:bg-foreground/[0.04] [@media(hover:hover)]:hover:text-foreground")}>
          {/* R1288: EasyUI's shared-layout pill (springMorph), one layoutId across every view and platform. */}
          {t.active && <AnimatedTabIndicator layoutId="an-tab" className="gseg-pane hairline" />}
          <span className="relative flex items-center gap-2">
            {t.icon}
            {t.label}
            <StateMark state={t.state} />
          </span>
        </L>
      </li>
    );
  };
  const rule = (k: string) => <li key={k} aria-hidden="true" className="mx-1 h-5 w-px shrink-0 self-center bg-border" />;
  return (
    <div className="hidden sm:block">
      <nav ref={row} aria-label="Analytics views" data-route-tabs="" className="edge-fade -mx-[var(--frame-gutter)] overflow-x-auto overflow-y-hidden px-[var(--frame-gutter)] py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <ul className="gseg flex w-max gap-1 rounded-full bg-secondary/60 p-1 hairline">
          {tabs.map(item)}
          {plats.length > 0 && rule("r1")}
          {plats.map(item)}
          {rule("r2")}
          {extra.map(item)}
        </ul>
      </nav>
    </div>
  );
}

/** Phones: the same tabs as one compact menu button, grouped, so the bar is a single 44px row. */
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
          className={cn("flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", t.active ? "bg-secondary text-foreground" : "text-muted-foreground active:bg-secondary/70")}
        >
          {t.icon}
          <span className="flex-1">{t.label}</span>
          <StateMark state={t.state} />
          {t.active && <span className="h-1.5 w-1.5 rounded-full bg-lime" aria-hidden="true" />}
        </L>
      </li>
    );
  };
  const label = "px-3 pb-1 pt-2 text-xs font-semibold text-muted-foreground";
  return (
    <div ref={box} className="relative sm:hidden">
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
          <p className={label}>Analytics</p>
          <ul>{tabs.map(row)}</ul>
          {plats.length > 0 && (
            <>
              <p className={label}>Platforms</p>
              <ul>{plats.map(row)}</ul>
            </>
          )}
          <ul className="mt-1 border-t border-border/60 pt-1">{extra.map(row)}</ul>
        </motion.nav>
      )}
    </div>
  );
}

/**
 * Accounts that need a sign-in again: said once, under the tabs, on every Analytics view (also the empty screen),
 * even when another account on that platform still works. Not on a platform's own dashboard when every account
 * there is lost (that page already says it in full). Never inside a collapsible section.
 */
export function AnalyticsAlerts({ links, lost: counts = {} }: { links: Partial<Record<Platform, LinkState>>; lost?: Partial<Record<Platform, number>> }) {
  const path = usePathname();
  const live = useLivePlatforms();
  const lost = platformTabs(live, links)
    .filter((t) => (t.state === "reconnect" && path !== t.href) || (t.state === "connected" && (counts[t.platform] ?? 0) > 0))
    .map((t) => ({ t, n: counts[t.platform] ?? 1, partial: t.state === "connected" }));
  if (!lost.length) return null;
  const names = lost.map(({ t, n, partial }) => (partial ? `${n === 1 ? "One" : n} ${PLATFORM_META[t.platform].name} ${n === 1 ? "account" : "accounts"}` : PLATFORM_META[t.platform].name));
  const many = lost.length > 1 || lost.some((x) => x.partial && x.n > 1);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  return (
    <div role="status" className="page-frame">
      {/* R1530: in the Home Screen app it is one quiet line (no card): "X: sign in again · Reconnect". */}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-warning/10 px-4 py-1.5 text-sm pwa:mt-2 pwa:gap-x-2 pwa:bg-transparent pwa:px-1 pwa:py-0 pwa:text-[13px]">
        <CircleAlert className="h-4 w-4 shrink-0 text-warning-ink pwa:h-3.5 pwa:w-3.5" aria-hidden="true" />
        <p className="min-w-0 flex-1 py-1.5">
          <span className="pwa:hidden">
            {list} {many ? "need" : "needs"} you to sign in again before {many ? "their" : "its"} numbers update.
          </span>
          <span className="hidden text-muted-foreground pwa:inline">
            {list}: sign in again to update {many ? "their" : "its"} numbers.
          </span>
        </p>
        <Link href="/accounts" className="inline-flex min-h-11 items-center font-semibold text-lime-ink underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          Reconnect<span className="sr-only"> {list}</span>
        </Link>
      </div>
    </div>
  );
}

/**
 * The tab bar as the analytics layout renders it (1065): it stays mounted while the views and each platform swap
 * underneath, so its pill glides and the bar itself never reloads. R1514: compact (one row, less space above), with
 * the phone menu in place of the row under 640px.
 */
export function AnalyticsTabsBar({ links }: { links: Partial<Record<Platform, LinkState>> }) {
  return (
    <div data-route-static="" className="an-tabs page-frame pt-5 lg:pt-7">
      <PlatformTabs links={links} />
      <AnalyticsMenu links={links} />
    </div>
  );
}
