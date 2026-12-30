"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Images, LayoutGrid, Repeat2, Vault, type LucideIcon } from "lucide-react";
import { useFeatures } from "@/components/shell/Features";
import { useUserKey } from "@/components/shell/UserContext";
import { readTab, tabKey } from "@/lib/client/tab-state";
import { activeContentTab, contentTabs, VAULT_VIEW, vaultViewHref, type ContentTabId } from "@/lib/content-tabs";
import { cn } from "@/lib/utils";

const ICON: Record<ContentTabId, LucideIcon> = { posts: LayoutGrid, library: Images, vault: Vault, repeats: Repeat2 };
// One track across the page: segments that fill a phone's width (scrolling sideways if Repeats makes four), equal ones
// from 640px, so it is as wide and as tall (44px) as the profiles bar under it (R1625, user 12-30): the pill in it is 36px, and
// `before` makes the whole height the target. The open tab is the brand lime with deep green ink (10:1); the rest are quiet until hovered.
const TRACK = "glass scrollbar-none flex w-full gap-1 overflow-x-auto rounded-full p-1 hairline sm:h-11 sm:items-center sm:overflow-visible sm:p-[3px]";
const TAB = "inline-flex h-11 flex-auto shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full px-3.5 text-[13px] font-semibold transition-[color,background-color,box-shadow] duration-200 ease-out motion-reduce:transition-none sm:relative sm:h-9 sm:flex-1 sm:px-5 sm:text-sm sm:before:absolute sm:before:inset-x-0 sm:before:-inset-y-1 sm:before:content-['']";
const ON = "bg-[#B5FF00] text-[#173A24] shadow-[inset_0_1px_0_rgba(255,255,255,0.5),inset_0_0_0_1px_rgba(23,58,36,0.14),0_4px_14px_-6px_rgba(181,255,0,0.75)] forced-colors:underline";
const OFF = "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground";
// The ring sits inside the track's 4px padding (offset 0), so the sideways scroll on a phone never clips it.
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring";

/** Scroll the track sideways (never the page) until `tab` is fully in it, centred when it has to move. */
function reveal(track: HTMLElement | null, tab: HTMLElement | null) {
  if (!track || !tab || track.scrollWidth <= track.clientWidth) return;
  const left = tab.getBoundingClientRect().left - track.getBoundingClientRect().left + track.scrollLeft;
  if (left < track.scrollLeft || left + tab.offsetWidth > track.scrollLeft + track.clientWidth) track.scrollLeft = Math.max(0, left - (track.clientWidth - tab.offsetWidth) / 2);
}

/**
 * R1497: Posts, Media Library and Content Vault as one tab bar, under the heading of each of those pages, so the
 * three are equally easy to reach and the open one is always marked. Real links (a refresh or a shared address
 * opens the same tab), with aria-current on the page you are on. Repeats joins while its switch is on. The vault
 * link reopens the view you left it on (its filters and accounts). `still`: the same bar drawn in a route loader,
 * not clickable, so the bar holds its place while the next tab loads.
 */
export function ContentTabs({ still = false, className }: { still?: boolean; className?: string }) {
  const pathname = usePathname();
  const { recycling } = useFeatures();
  const who = useUserKey();
  const active = activeContentTab(pathname);
  // Read after mount: the server has no tab memory, so the first render (and hydration) uses the plain link.
  const [vault, setVault] = useState<string | null>(null);
  useEffect(() => {
    const key = tabKey(who, VAULT_VIEW);
    setVault(key && !still && active !== "vault" ? vaultViewHref(readTab(key)) : null);
  }, [who, active, still]);
  const tabs = contentTabs(recycling);
  // With four tabs on a phone the track scrolls: the open tab, and any tab the keyboard moves to, comes into view.
  const track = useRef<HTMLDivElement>(null);
  useEffect(() => reveal(track.current, track.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? null), [active, tabs.length]);

  if (still)
    return (
      <div aria-hidden="true" className={cn("flex w-full", className)}>
        <div className={TRACK}>
          {tabs.map((t) => {
            const Icon = ICON[t.id];
            return (
              <span key={t.id} className={cn(TAB, t.id === active ? ON : "text-muted-foreground")}>
                <Icon className="hidden h-4 w-4 sm:block" />
                {t.label}
              </span>
            );
          })}
        </div>
      </div>
    );

  return (
    <nav aria-label="Content sections" data-content-tabs className={cn("flex w-full", className)}>
      <div ref={track} className={TRACK}>
        {tabs.map((t) => {
          const on = t.id === active;
          const Icon = ICON[t.id];
          return (
            <Link
              key={t.id}
              href={t.id === "vault" && vault ? vault : t.href}
              aria-current={on ? "page" : undefined}
              data-content-tab={t.id}
              // The open tab stays put: a click there would only reload what is already on screen.
              onClick={(e) => {
                if (on && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) e.preventDefault();
              }}
              onFocus={(e) => reveal(track.current, e.currentTarget)}
              className={cn(TAB, FOCUS, on ? ON : OFF)}
            >
              <Icon className="hidden h-4 w-4 sm:block" aria-hidden="true" />
              {t.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/**
 * R1497: the band every Content tab opens on (first drawn for Posts in 1104): the eyebrow and heading, the section
 * tabs right under the heading, then the page's own lines. One band, so the tabs sit in the same place on each page.
 * R1504: a workspace header, not a landing hero. Left-aligned and compact: the eyebrow, the heading, the page's one
 * or two lines (`lede`), then the tabs, so the page's own controls and cards start high on the screen. `aside` sits
 * to the right of the heading and its lines on a desktop (the Posts collage and its Make something new).
 * R1625: the tabs are a row of their own under both, across the whole page.
 */
export function ContentHeader({ eyebrow, title, lede, aside, children }: { eyebrow: string; title: React.ReactNode; lede?: React.ReactNode; aside?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="frame-bleed relative -mt-8 overflow-x-clip pb-2 pt-6 lg:-mt-14 lg:pt-8">
      {/* R1609: the glow is one light on the page, not a band. Clipped to the header it stopped in a line under the
          phone's see-through top bar and another under the tabs (user 12-28). It now starts 128px higher, behind
          the bar, and .band-glow fades it out before the header ends (and before the rail on a desktop). */}
      <div className="band-glow pointer-events-none absolute inset-x-0 -top-32 bottom-0 overflow-hidden" aria-hidden="true">
        <div className="absolute left-[-6%] top-[-42px] h-[280px] w-[min(720px,80%)] rounded-full bg-accent/15 blur-[90px] dark:bg-accent/20" />
      </div>
      <div className="relative flex items-center justify-between gap-x-10">
        <div className="min-w-0 flex-1">
          <p className="eyebrow mb-2 pwa:hidden">{eyebrow}</p>
          <h1 className="display st-title fade-title tracking-[-0.045em]">{title}</h1>
          {lede}
        </div>
        {aside}
      </div>
      <ContentTabs className="relative mt-4" />
      {children}
    </header>
  );
}
