"use client";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { motion } from "framer-motion";
import * as Tooltip from "@radix-ui/react-tooltip";
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { NEXT_THEME, THEME_OPTIONS, useTheme } from "@/components/shared/ThemeToggle";
import { OrbAvatar } from "@/components/brand/OrbAvatar";
import { OutllyLogoIcon, OutllyWordmark } from "@/components/brand/OutllyBrand";
import { AnimIcon, useIconPlay } from "@/components/icons/animated";
import { HoverLink } from "./HoverLink";
import { Magnetic } from "@/components/ui/motion/Magnetic";
import { NoticesBell } from "./NoticesBell";
import { NavStyleSwitch } from "./NavStyleSwitch";
import { SignOutButton } from "./SignOutButton";
import { openPalette } from "./CommandPalette";
import { AccountMenu, useWho } from "./AccountMenu";
import { ANIM, RAIL_KEY, TOUR, isActive, studioItems, workspaceItems } from "./nav-items";
import { useFeatures } from "./Features";
import { T } from "@/lib/motion/tokens";
import { useHoverPill } from "@/lib/motion/useFluid";

/** R1255: the rows the shared hover pill flows between (the logo, the profile and New post keep their own hover). */
const HOVER_ITEMS = ".rail-row:not(.rail-logo, .rail-me, .rail-new), .rail-bell";

const RailOpen = createContext(false);

/**
 * Label on hover or focus while the rail is icons only; nothing once the labels are showing. R1464: `always` is for the
 * footer's icon buttons, which stay icons in the open rail too: there the label shows above the button.
 */
function Tip({ label, always = false, children }: { label: string; always?: boolean; children: React.ReactNode }) {
  const expanded = useContext(RailOpen);
  const [open, setOpen] = useState(false);
  const above = always && expanded;
  return (
    <Tooltip.Root open={open && (always || !expanded)} onOpenChange={setOpen}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side={above ? "top" : "right"} sideOffset={above ? 8 : 14} className="rail-tip">
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function Row({ href, label, active }: { href: string; label: string; active: boolean }) {
  const ic = useIconPlay();
  return (
    <Tip label={label}>
      <HoverLink href={href} data-tour={TOUR[href]} aria-current={active ? "page" : undefined} {...ic.handlers} className="rail-row">
        {active && <motion.span layoutId="rail-pill" className="rail-pill" transition={T.nav} />}
        <span className="rail-ic">
          <AnimIcon name={ANIM[href] ?? "home"} size={20} iconRef={ic.ref} />
        </span>
        <span className="rail-label">{label}</span>
      </HoverLink>
    </Tip>
  );
}

/**
 * Marks the rail's scroll box with data-scrolling while it moves and for a moment after (1064), so its slim
 * scrollbar (.nav-scroll, shown only while the rail is open) can show a little more in use and fade when idle.
 */
function useScrolling() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const on = () => {
      if (!el.hasAttribute("data-scrolling")) el.setAttribute("data-scrolling", "");
      if (t) clearTimeout(t);
      t = setTimeout(() => el.removeAttribute("data-scrolling"), 800);
    };
    el.addEventListener("scroll", on, { passive: true });
    return () => {
      el.removeEventListener("scroll", on);
      if (t) clearTimeout(t);
    };
  }, []);
  return ref;
}

/**
 * Theme in the rail (1103). One 44px button showing the current theme, which cycles Light > Dark > System (the
 * tooltip names it). R1464: it sits in the footer's row of icons; the account menu keeps the three-way switch.
 */
function RailTheme() {
  const { choice, set } = useTheme();
  const cur = THEME_OPTIONS.find((o) => o.value === choice) ?? THEME_OPTIONS[1];
  const nxt = THEME_OPTIONS.find((o) => o.value === NEXT_THEME[choice])!;
  return (
    <Tip label={`Theme: ${cur.label}`} always>
      <button type="button" onClick={() => set(nxt.value)} aria-label={`Theme: ${cur.label}. Switch to ${nxt.label}`} className="rail-row rail-theme-cycle">
        <span className="rail-ic">
          <cur.Icon className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
        </span>
      </button>
    </Tip>
  );
}

/**
 * R1464: keeps the page you are on in sight. Opening a page low in the list (a link, a reload, the palette) used to
 * leave its lime row below the rail's edge; now the list scrolls just far enough to show it, at once (no motion).
 */
function useActiveInView(box: React.RefObject<HTMLDivElement | null>, path: string | null) {
  useEffect(() => {
    const el = box.current;
    const row = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !row) return;
    const b = el.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    // 32px clear of the faded edge, the same room as the rows' scroll-margin.
    if (r.top < b.top + 8) el.scrollTop -= b.top + 32 - r.top;
    else if (r.bottom > b.bottom - 8) el.scrollTop += r.bottom - b.bottom + 32;
  }, [box, path]);
}

/**
 * The studio sidebar (1100; every dashboard style since 1103): a slim rail, fully rounded, icons only. A lime circle marks where you
 * are and glides between sections; the profile sits in a light circle near the bottom and opens the account
 * menu; logout is last. The toggle widens it to show labels, and the page column takes back the space when it
 * narrows. The choice is kept per device (localStorage) and applied before paint, so navigating never jumps.
 *
 * Brand colours only, following the page theme (1103): a light glass rail with ink icons in light, the ink rail
 * with cream icons in dark, a lime selection in both. Outlly website is in the account menu. It replaced the classic
 * sidebar in 1103, with the same links, order and tour targets.
 *
 * R1464: the footer is two rows, not five. A row of icons (notices, theme, dock style, log out; only notices while
 * the rail is icons only, the rest are in the account menu) and the profile. Billing, My Partnerships and Help
 * centre live in the account menu, so the sections above fit with far less scrolling.
 */
export function PulseRail() {
  const path = usePathname();
  const who = useWho();
  const [open, setOpen] = useState(false);
  const plus = useIconPlay();
  const out = useIconPlay();
  const settle = useRef(0);
  const scroller = useScrolling();
  useActiveInView(scroller, path);
  const features = useFeatures();
  const aside = useRef<HTMLElement>(null);
  const hoverPill = useRef<HTMLSpanElement>(null);
  useHoverPill(aside, hoverPill, { items: HOVER_ITEMS, clip: ".rail-mid" });
  // Before paint (the head script already set the width), so the toggle icon and tooltips never lag a frame.
  useLayoutEffect(() => setOpen(document.documentElement.getAttribute("data-rail") === "open"), []);
  useEffect(() => () => window.clearTimeout(settle.current), []);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) document.documentElement.setAttribute("data-rail", "open");
    else document.documentElement.removeAttribute("data-rail");
    try {
      localStorage.setItem(RAIL_KEY, next ? "open" : "closed");
    } catch {}
    // Charts and tables that measure themselves re-fit once the width has settled.
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => window.dispatchEvent(new Event("resize")), 360);
  };
  const studio = studioItems(features).filter((m) => m.href !== "/create");
  const lower = workspaceItems(who.teammate);
  return (
    <RailOpen.Provider value={open}>
      <Tooltip.Provider delayDuration={150} skipDelayDuration={400}>
        <div className="rail-wrap sticky top-0 hidden h-dvh shrink-0 p-3 lg:block">
          <aside ref={aside} id="pulse-rail" data-route-order="" data-shell="pulse" aria-label="Primary" className="rail lg-glass">
            <span ref={hoverPill} className="nav-hover" aria-hidden="true" />
            <div className="rail-top">
              <HoverLink href="/home" className="rail-row rail-logo" aria-label="Outlly dashboard">
                {/* R1502: a solid black disc (the glass behind the rail no longer shows through), so the lime rocket in both themes. */}
                <span className="rail-disc">
                  <OutllyLogoIcon size={22} tone="dark" />
                </span>
                <OutllyWordmark className="rail-label rail-word" />
              </HoverLink>
              {/* R1464: open, the top packs into two rows (logo with this beside it, New post with Search beside it),
                  so these two are icons in both states and keep their tooltip. */}
              <Tip label={open ? "Collapse sidebar" : "Expand sidebar"} always>
                <button type="button" onClick={toggle} aria-expanded={open} aria-controls="pulse-rail" aria-label={open ? "Collapse sidebar" : "Expand sidebar"} className="rail-row">
                  <span className="rail-ic">{open ? <PanelLeftClose className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" /> : <PanelLeftOpen className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />}</span>
                  <span className="rail-label">Collapse</span>
                </button>
              </Tip>
              {/* R1293: a slight pull toward the pointer on the one primary action. Outside Tip, so the tooltip still
                  clones the link itself (its aria-describedby lands on the focusable element). */}
              <Magnetic className="block w-full shrink-0">
                <Tip label="New post">
                  <HoverLink href="/create" data-tour="new-post" aria-current={isActive(path, "/create") ? "page" : undefined} {...plus.handlers} className="rail-row rail-new">
                    {isActive(path, "/create") && <motion.span layoutId="rail-pill" className="rail-pill" transition={T.nav} />}
                    <span className="rail-ic">
                      <AnimIcon name="plus" size={20} iconRef={plus.ref} />
                    </span>
                    <span className="rail-label">New post</span>
                  </HoverLink>
                </Tip>
              </Magnetic>
              <Tip label="Search" always>
                <button type="button" onClick={openPalette} aria-label="Search or jump" aria-keyshortcuts="Control+K Meta+K" className="rail-row">
                  <span className="rail-ic">
                    <Search className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className="rail-label">Search</span>
                </button>
              </Tip>
            </div>

            <div ref={scroller} data-lenis-prevent className="rail-mid nav-scroll">
              <nav className="rail-group" aria-label="Studio">
                <p className="rail-sec" aria-hidden="true">Studio</p>
                {studio.map(({ href, label }) => <Row key={href} href={href} label={label} active={isActive(path, href)} />)}
              </nav>
              {lower.length > 0 && (
                <>
                  <div className="rail-sep" aria-hidden="true" />
                  <div className="rail-group" role="group" aria-label="Workspace">
                    <p className="rail-sec" aria-hidden="true">Workspace</p>
                    {lower.map(({ href, label }) => <Row key={href} href={href} label={label} active={isActive(path, href)} />)}
                  </div>
                </>
              )}
            </div>

            <div className="rail-bottom">
              {/* R1464: one row of icons. Collapsed, only notices shows; theme, dock style and log out are in the account menu. */}
              <div className="rail-tools" role="group" aria-label="Notices and quick settings">
                <NoticesBell placement="side" className="rail-bell" wrap={(b) => <Tip label="Notices" always>{b}</Tip>} />
                <RailTheme />
                {/* R1291: sidebar or dock in one tap; renders nothing when the admin set it for everyone. */}
                <NavStyleSwitch variant="rail" wrap={(b) => <Tip label="Change dock style" always>{b}</Tip>} />
                <Tip label="Log out" always>
                  <SignOutButton {...out.handlers} aria-label="Log out" className="rail-row rail-out">
                    <span className="rail-ic">
                      <AnimIcon name="logout" size={20} iconRef={out.ref} />
                    </span>
                    <span className="rail-label">Log out</span>
                  </SignOutButton>
                </Tip>
              </div>
              <AccountMenu>
                <button type="button" data-tour="account" aria-label={`Account menu, ${who.name}`} className="rail-row rail-me">
                  <span className="rail-avatar">
                    <OrbAvatar avatar={who.avatar} seed={who.email} size={34} />
                  </span>
                  <span className="rail-label min-w-0">
                    <span className="block truncate text-[14px] font-semibold text-foreground">{who.name}</span>
                    <span className="block truncate text-xs font-normal text-muted-foreground">{who.sub}</span>
                  </span>
                </button>
              </AccountMenu>
            </div>
          </aside>
        </div>
      </Tooltip.Provider>
    </RailOpen.Provider>
  );
}
