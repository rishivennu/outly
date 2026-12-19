"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { FOLD_COOKIE, isOpen, serializeFolds, type FoldMap } from "@/lib/analytics/fold-core";

/**
 * R1514 collapsible Analytics sections. One provider in analytics/layout.tsx holds every open or closed choice; it
 * starts from the cookie the server read, so the page is drawn the way it was left, and it stays mounted while the
 * tabs swap the views under it. A closed section keeps its content mounted (its numbers, sort and scroll are still
 * there when it opens again) but inert, so it is out of the tab order and the accessibility tree. The height eases
 * on the CSS grid rows (no JS per frame) and does not move at all with reduced motion.
 */
type Ctx = { map: FoldMap; set: (id: string, open: boolean) => void };
const FoldCtx = createContext<Ctx | null>(null);

function writeCookie(m: FoldMap) {
  try {
    const secure = location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${FOLD_COOKIE}=${encodeURIComponent(serializeFolds(m))}; path=/analytics; max-age=31536000; samesite=lax${secure}`;
  } catch {
    /* cookies off: the choice lasts for this visit */
  }
}

export function FoldProvider({ initial, children }: { initial: FoldMap; children: ReactNode }) {
  const [map, setMap] = useState<FoldMap>(initial);
  const touched = useRef(false);
  const set = useCallback((id: string, open: boolean) => {
    touched.current = true;
    setMap((m) => {
      // The newest choice goes last, so a full cookie drops the oldest one first.
      const next = { ...m };
      delete next[id];
      next[id] = open;
      return next;
    });
  }, []);
  useEffect(() => {
    if (touched.current) writeCookie(map);
  }, [map]);
  return <FoldCtx.Provider value={{ map, set }}>{children}</FoldCtx.Provider>;
}

export interface Fold {
  /** The DOM id of the body, for aria-controls. */
  bodyId: string;
  open: boolean;
  /** True while the height is easing; the body clips its overflow only then (and while closed). */
  moving: boolean;
  toggle: () => void;
}

/** One section's open state. `anchor`: a link to #anchor opens it for this visit (without saving) and scrolls to it. */
export function useFold(id: string, opts: { defaultOpen?: boolean; anchor?: string } = {}): Fold {
  const ctx = useContext(FoldCtx);
  const [local, setLocal] = useState<boolean | null>(null);
  const [moving, setMoving] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const saved = ctx ? isOpen(ctx.map, id, opts.defaultOpen) : (opts.defaultOpen ?? true);
  const open = local ?? saved;
  const { anchor } = opts;
  useEffect(() => {
    if (!anchor) return;
    let t: number | undefined;
    // On arrival with #anchor, and again whenever a link on this page changes the hash to it.
    const check = () => {
      if (location.hash !== `#${anchor}`) return;
      setLocal(true);
      window.clearTimeout(t);
      t = window.setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 60);
    };
    check();
    window.addEventListener("hashchange", check);
    return () => {
      window.removeEventListener("hashchange", check);
      window.clearTimeout(t);
    };
  }, [anchor]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const toggle = useCallback(() => {
    const next = !open;
    setLocal(null);
    if (ctx) ctx.set(id, next);
    else setLocal(next);
    setMoving(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMoving(false), 340);
  }, [ctx, id, open]);
  return { bodyId: `fold-${id.replace(/[^a-z0-9-]/g, "-")}`, open, moving, toggle };
}

const ring = "focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring";

/**
 * The section title as its own toggle: a real button inside the heading (so headings still list every section), whose
 * hit area stretches over the whole header row (the row is `relative`; controls in it sit above with `relative z-[1]`).
 */
export function FoldTitle({ fold, as: H = "h2", id, className, children, describedBy }: { fold: Fold; as?: "h2" | "h3"; id?: string; className?: string; children: ReactNode; describedBy?: string }) {
  return (
    <H id={id} className={className}>
      {/* R1514 fix: data-no-press keeps usePressFx off this button. Its press sets `scale` on the button, which would
          make the button the containing block for its own ::after, snapping the row-wide hit area back to the title
          text mid-click, so a click on the chevron or the empty row never reached the toggle. */}
      <button type="button" data-no-press aria-expanded={fold.open} aria-controls={fold.bodyId} aria-describedby={describedBy} onClick={fold.toggle} className={cn("text-left after:absolute after:inset-0 after:rounded-2xl after:content-['']", ring)}>
        {children}
      </button>
    </H>
  );
}

/** The chevron: drawn only (the title button is the control), turned up while open. */
export function FoldChevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("pointer-events-none grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors [@media(hover:hover)]:group-hover:bg-secondary/70 [@media(hover:hover)]:group-hover:text-foreground", className)}>
      <ChevronDown className={cn("h-[18px] w-[18px] transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none", open && "rotate-180")} />
    </span>
  );
}

/** `grow`: while open the body takes the card's spare height, so a chart can fill a card stretched by its row. */
export function FoldBody({ fold, children, className, grow = false }: { fold: Fold; children: ReactNode; className?: string; grow?: boolean }) {
  return (
    <div
      id={fold.bodyId}
      inert={!fold.open}
      data-open={fold.open ? "true" : "false"}
      className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none", fold.open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0", grow && fold.open && "flex-1")}
    >
      <div className={cn("min-h-0 min-w-0", fold.open && !fold.moving ? "overflow-visible" : "overflow-hidden", className)}>{children}</div>
    </div>
  );
}

/**
 * One analytical card with a collapsible body. The title and short description stay in view when it is closed;
 * `actions` (a sort or a metric switch) only show while it is open. `notice` (above the body) and `footnote` (below it) are
 * never folded away: warnings, lost connections and "not reported" lines must stay visible whatever the section's
 * state. `empty`: the card has no data yet, so it does not fold at all and its message (the children) always shows.
 * A closed card keeps to its own height instead of stretching with the row it sits in.
 */
export function FoldCard({ id, title, description, actions, notice, footnote, children, className, as = "h3", titleId, defaultOpen, anchor, style, lazy = false, empty = false }: { id: string; title: ReactNode; description?: ReactNode; actions?: ReactNode; notice?: ReactNode; footnote?: ReactNode; children: ReactNode; className?: string; as?: "h2" | "h3"; titleId?: string; defaultOpen?: boolean; anchor?: string; style?: React.CSSProperties; lazy?: boolean; empty?: boolean }) {
  const fold = useFold(id, { defaultOpen, anchor });
  const f: Fold = empty ? { ...fold, open: true, moving: false } : fold;
  const H = as;
  // `lazy`: a heavy body (the follower globe) is first drawn when the card first opens, then kept while it is closed.
  const [seen, setSeen] = useState(f.open);
  useEffect(() => {
    if (f.open) setSeen(true);
  }, [f.open]);
  const tid = titleId ?? `${f.bodyId}-t`;
  const did = description ? `${f.bodyId}-d` : undefined;
  return (
    <section id={anchor} aria-labelledby={tid} data-fold={id} data-empty={empty ? "" : undefined} className={cn("glass flex min-w-0 flex-col rounded-[24px] p-5 sm:p-6", anchor && "scroll-mt-24", !f.open && "self-start", className)} style={style}>
      {/* R1528: the header wraps. The title keeps at least 14rem, so on a phone a pill switch drops to its own row under
          the title instead of squeezing the title into a one-word column. The chevron is pinned top right (pr-9 keeps
          its room), so it stays beside the title whichever row the switch is on. */}
      <div className={cn("group relative flex min-h-11 flex-wrap items-start gap-3", !empty && "pr-9")}>
        <div className="min-w-0 flex-[1_1_14rem]">
          {empty ? (
            <H id={tid} className="text-base font-semibold leading-snug sm:text-lg">
              {title}
            </H>
          ) : (
            <FoldTitle fold={f} as={as} id={tid} describedBy={did} className="text-base font-semibold leading-snug sm:text-lg">
              {title}
            </FoldTitle>
          )}
          {description && (
            <p id={did} className="mt-0.5 text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {actions && f.open && <div className="relative z-[1] flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">{actions}</div>}
        {!empty && <FoldChevron open={f.open} className="absolute -right-1.5 -top-0.5" />}
      </div>
      {notice}
      {empty ? (
        <div className="flex flex-1 flex-col pt-4">{children}</div>
      ) : (
        <FoldBody fold={f} grow className="flex flex-1 flex-col">
          <div className="flex flex-1 flex-col pt-4">{!lazy || seen || f.open ? children : null}</div>
        </FoldBody>
      )}
      {footnote}
    </section>
  );
}

/**
 * A group of cards (Overview, Performance, Audience...). On the Overview every group folds on its own; a view that
 * shows one group alone (`collapsible={false}`) keeps it open with a plain heading. `notice` shows under the heading
 * while the group is closed, so a closed group still says what is missing (a platform not connected). A `hidden`
 * group (another view is open) draws nothing inside, so its charts are not measured at zero width.
 */
export function FoldGroup({ id, title, description, icon, collapsible = true, children, className, hidden, notice }: { id: string; title: string; description?: string; icon: ReactNode; collapsible?: boolean; children: ReactNode; className?: string; hidden?: boolean; notice?: ReactNode }) {
  const f = useFold(id);
  const tid = `grp-${id}`;
  const did = description ? `${tid}-d` : undefined;
  const head = "text-[17px] font-semibold leading-tight tracking-tight sm:text-lg";
  return (
    <section aria-labelledby={tid} data-group={id} hidden={hidden} className={cn("an-group mt-7 first:mt-5", className)}>
      {/* R1530: a view shown on its own (Performance, Audience...) already has its name in the view menu above, so in the
          Home Screen app this heading is for screen readers only. */}
      <div className={cn("group relative flex min-h-11 items-center gap-3 rounded-2xl py-1", !collapsible && "pwa:sr-only")}>
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-secondary/70 text-foreground [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          {collapsible ? (
            <FoldTitle fold={f} as="h2" id={tid} describedBy={did} className={head}>
              {title}
            </FoldTitle>
          ) : (
            <h2 id={tid} className={head}>
              {title}
            </h2>
          )}
          {description && (
            <p id={did} className="mt-0.5 truncate text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {collapsible && <FoldChevron open={f.open} />}
      </div>
      {collapsible && !f.open && notice}
      {hidden ? null : collapsible ? (
        <FoldBody fold={f}>
          <div className="pt-3">{children}</div>
        </FoldBody>
      ) : (
        <div className="pt-3">{children}</div>
      )}
    </section>
  );
}
