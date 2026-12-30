"use client";
/*
 * R1290: the macOS style dock, ported from motion-primitives (npx motion-primitives add dock) and rebuilt on Outlly's
 * rules. Icons grow as the pointer nears them, the label rises above the one under the pointer or keyboard focus, and
 * the panel sits on the liquid glass the sheets use.
 * Differences from the original, on purpose:
 *  - an item is a real <a> (next/link) or <button>, never a div with role=button, so Tab, Enter and screen readers work;
 *  - every item is at least 44px at rest (the touch target rule);
 *  - prefers-reduced-motion: no magnification at all, labels appear with a plain fade;
 *  - R1626: one frame loop for the whole dock, and it only moves and scales (lib/motion/dock.ts has the numbers and the
 *    reason). Places are measured once when the pointer arrives, never while it moves, and the bar keeps its size.
 * Positioning (fixed, centred, safe-area) belongs to the caller: see components/shell/StudioDock.tsx and the admin dock.
 * R1292: the destination you are on sits on a solid lime fill (.nav-fill, dark ink) that glides between items on T.nav;
 * the dot under the icon is gone and idle icons are quiet grey (text-foreground/60, the one --nav-idle rule).
 */
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject, type MouseEvent as ReactMouseEvent } from "react";
import { cn } from "@/lib/utils";
import { DOCK_FX, dockFollow, dockPose } from "@/lib/motion/dock";
import { T } from "@/lib/motion/tokens";
import { useMagnet } from "./Magnetic";

const REST = 44;

type Ctx = { still: boolean; fillId: string };
const DockContext = createContext<Ctx | null>(null);

function useDockCtx() {
  const c = useContext(DockContext);
  if (!c) throw new Error("DockItem must sit inside a Dock");
  return c;
}

/** The magnification. A mouse or pen over the bar wakes one rAF loop; it stops when everything has come to rest. */
function useMagnify(ref: RefObject<HTMLElement | null>, off: boolean) {
  useEffect(() => {
    const nav = ref.current;
    if (!nav || off) return;
    // An item's tile and its icon grow and step aside; a separator and a control with its own button only step aside.
    type Part = { el: HTMLElement; icon: HTMLElement | null; c: number; put: string };
    let parts: Part[] = [];
    let left = 0;
    let first = 0;
    let last = 0;
    let raf = 0;
    let then = 0;
    let over = false;
    let aim = 0;
    let x = 0;
    let p = 0;
    // offsetLeft is the place at rest, whatever is moved or scaled right now.
    const measure = () => {
      left = nav.getBoundingClientRect().left;
      const old = new Map(parts.map((q) => [q.el, q.put]));
      parts = [...nav.querySelectorAll<HTMLElement>(".dock-btn, .dock-slot, .dock-sep")].map((el) => {
        const icon = el.querySelector<HTMLElement>(".dock-ic");
        const box = icon ? (el.parentElement as HTMLElement) : el;
        return { el, icon, c: box.offsetLeft + box.offsetWidth / 2, put: old.get(el) ?? "" };
      });
      first = parts[0]?.c ?? 0;
      last = parts[parts.length - 1]?.c ?? 0;
    };
    const paint = () => {
      for (const q of parts) {
        const { near, shift } = dockPose(q.c, x, first, last);
        const k = q.icon ? near * p : 0;
        const dx = shift * p;
        const flat = k < 0.002 && Math.abs(dx) < 0.05;
        const put = flat ? "" : `translateX(${dx.toFixed(2)}px)${k ? ` scale(${(1 + (DOCK_FX.tile - 1) * k).toFixed(4)})` : ""}`;
        if (put === q.put) continue;
        q.put = put;
        q.el.style.transform = put;
        if (q.icon) q.icon.style.transform = flat ? "" : `scale(${(1 + (DOCK_FX.icon - 1) * k).toFixed(4)})`;
      }
    };
    const frame = (now: number) => {
      const dt = then ? Math.min(50, now - then) : 16;
      x = dockFollow(x, aim, dt, DOCK_FX.follow);
      p = dockFollow(p, over ? 1 : 0, dt, over ? DOCK_FX.grow : DOCK_FX.shrink);
      const done = Math.abs(p - (over ? 1 : 0)) < 0.004 && Math.abs(x - aim) < 0.1;
      if (done) p = over ? 1 : 0;
      paint();
      then = done ? 0 : now;
      raf = done ? 0 : requestAnimationFrame(frame);
    };
    const wake = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (!over) {
        over = true;
        measure();
        if (!p) x = e.clientX - left;
      }
      aim = e.clientX - left;
      wake();
    };
    const onLeave = () => {
      over = false;
      wake();
    };
    // An item that comes or goes under the pointer (a feature switched on, a window made narrower) moves the places.
    const ro = new ResizeObserver(() => over && measure());
    ro.observe(nav);
    nav.addEventListener("pointermove", onMove, { passive: true });
    nav.addEventListener("pointerleave", onLeave, { passive: true });
    return () => {
      ro.disconnect();
      nav.removeEventListener("pointermove", onMove);
      nav.removeEventListener("pointerleave", onLeave);
      cancelAnimationFrame(raf);
      p = 0;
      paint();
    };
  }, [ref, off]);
}

export type DockProps = {
  children: ReactNode;
  /** Accessible name of the toolbar, for example "Primary". */
  label: string;
  className?: string;
};

/** The panel. Children are DockItem and DockSeparator. */
export function Dock({ children, label, className }: DockProps) {
  const ref = useRef<HTMLElement>(null);
  const still = !!useReducedMotion();
  // One shared-layout id per dock, so the lime fill glides from the old item to the new one (not between two docks).
  const fillId = useId();
  useMagnify(ref, still);
  return (
    <nav
      ref={ref}
      aria-label={label}
      className={cn("lg-glass dock flex items-end gap-1 rounded-[24px] px-2 pb-2 pt-2", className)}
      style={{ height: REST + 16 }}
    >
      <DockContext.Provider value={{ still, fillId }}>{children}</DockContext.Provider>
    </nav>
  );
}

export type DockItemProps = {
  /** Shown above the icon on hover and focus, and read by screen readers. */
  label: string;
  children: ReactNode;
  href?: string;
  onClick?: (e: ReactMouseEvent<HTMLElement>) => void;
  /** The destination you are on: a solid lime fill under a dark icon. Links also get aria-current="page". */
  active?: boolean;
  /** A small count or dot in the corner (unread notices, pending approvals). */
  badge?: ReactNode;
  className?: string;
  /** Extra attributes for the link or button (aria-haspopup, aria-expanded, data-*). */
  attrs?: Record<string, string | boolean | undefined>;
  prefetch?: boolean;
  /** Pulls a little toward the pointer, for the one primary action in the dock. */
  magnetic?: boolean;
};

/** One icon in the dock: a link when `href` is given, otherwise a button. */
export function DockItem({ label, children, href, onClick, active, badge, className, attrs, prefetch, magnetic }: DockItemProps) {
  const { still, fillId } = useDockCtx();
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const tipId = useId();
  const magnet = useMagnet(ref, { off: !magnetic || still });

  // A page that scrolls out from under the pointer must not leave a label standing.
  useEffect(() => {
    if (!hover) return;
    const off = () => setHover(false);
    window.addEventListener("scroll", off, { passive: true });
    return () => window.removeEventListener("scroll", off);
  }, [hover]);

  const show = hover || focus;
  const inner = (
    <>
      {active && <motion.span layoutId={still ? undefined : fillId} transition={T.nav} aria-hidden="true" className="dock-fill nav-fill absolute inset-0 rounded-[16px]" />}
      <span className="dock-ic relative grid place-items-center h-[22px] w-[22px] [&>svg]:h-full [&>svg]:w-full" aria-hidden="true">
        {children}
      </span>
      {badge != null && badge !== false && (
        <span className={cn("dock-badge absolute -right-0.5 -top-0.5 grid min-h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-[10.5px] font-semibold leading-none ring-2", active ? "bg-lime-foreground text-lime ring-lime" : "bg-lime text-lime-foreground ring-[hsl(var(--glass-solid))]")}>
          {badge}
        </span>
      )}
    </>
  );
  const common = {
    className: cn(
      "dock-btn relative grid h-full w-full origin-bottom place-items-center rounded-[16px] text-foreground/60 outline-none transition-colors duration-nav ease-out motion-reduce:transition-none hover:bg-foreground/[0.08] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
      active && "text-lime-foreground hover:bg-transparent hover:text-lime-foreground",
      className,
    ),
    "aria-label": label,
    "aria-describedby": show ? tipId : undefined,
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
    onFocus: () => setFocus(true),
    onBlur: () => setFocus(false),
    onClick,
    ...attrs,
  };
  return (
    <motion.div ref={ref} style={{ width: REST, height: REST, x: magnet.x, y: magnet.y }} {...magnet.handlers} className="dock-item relative flex shrink-0 items-end justify-center">
      <AnimatePresence>
        {show && (
          <motion.span
            id={tipId}
            role="tooltip"
            initial={still ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0, transition: T.menu }}
            exit={still ? { opacity: 0, transition: T.fade } : { opacity: 0, y: 4, transition: T.menuExit }}
            className="dock-tip pointer-events-none absolute bottom-full left-1/2 mb-4 w-max max-w-[16rem] -translate-x-1/2 rounded-[12px] bg-foreground px-2.5 py-1.5 text-[12.5px] font-medium text-background shadow-md"
          >
            {label}
          </motion.span>
        )}
      </AnimatePresence>
      {href ? (
        <Link href={href} prefetch={prefetch} aria-current={active ? "page" : undefined} {...common}>
          {inner}
        </Link>
      ) : (
        <button type="button" {...common}>
          {inner}
        </button>
      )}
    </motion.div>
  );
}

/** A thin vertical rule between groups. */
export function DockSeparator() {
  return <span role="separator" aria-orientation="vertical" className="dock-sep mx-1 h-7 w-px shrink-0 self-center bg-foreground/[0.12]" />;
}
