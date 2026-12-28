"use client";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, MoreHorizontal } from "lucide-react";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { fmt } from "@/components/shell/UserContext";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { avatarsOf, conflictWord, menuSpot, menuStep, type Grouped } from "@/lib/calendar/cards-core";
import { profileName } from "@/lib/calendar/quick-bar-core";
import type { ConflictKind } from "@/lib/schedule/calendar-core";
import type { CalendarAccount, CalendarPost } from "@/lib/calendar/load";
import { cn } from "@/lib/utils";

/** R1603: one card on the Calendar: a post, or the parts of a split item shown as one. */
export type CardItem = Grouped<CalendarPost>;

export type CardMenu = {
  onEdit: (p: CardItem) => void;
  onReschedule: (p: CardItem) => void;
  onDuplicate: (p: CardItem) => void;
  onDetails: (p: CardItem) => void;
  onDelete: (p: CardItem) => void;
  /** R1607: the Captions sheet (languages, preview, apply) for a draft or scheduled post. */
  onCaptions?: (p: CardItem) => void;
};
export type TouchBind = {
  /** Holds the page still under a held card only; registered on the card from the start, so iOS honours it. */
  ref: (el: HTMLElement | null) => void;
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: React.PointerEvent<HTMLElement>) => void;
  onClickCapture: (e: React.MouseEvent<HTMLElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLElement>) => void;
};

/**
 * What the Calendar adds to every card without threading it through each view: the accounts (for avatars), the
 * conflict marks, the overflow menu, select mode and the touch drag. A card outside the Calendar (PostSheet) has none.
 */
export type CardExtras = {
  accounts: readonly CalendarAccount[];
  conflictOf: (p: CardItem) => ConflictKind[] | undefined;
  menu: CardMenu | null;
  selecting: boolean;
  isSelected: (id: string) => boolean;
  onSelect: (p: CardItem) => void;
  touch: (p: CardItem) => TouchBind | undefined;
};
export const CardContext = createContext<CardExtras | null>(null);
export const useCardExtras = () => useContext(CardContext);

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Avatars({ post, accounts, size = "h-6 w-6", dark }: { post: CardItem; accounts: readonly CalendarAccount[]; size?: string; dark?: boolean }) {
  const list = avatarsOf(post, accounts);
  if (!list.length) return null;
  return (
    <span className="flex -space-x-1.5" aria-hidden="true">
      {list.map((a) => (
        <AccountAvatar key={a.id} src={a.avatar} name={profileName(a)} className={cn(size, "text-[10px] ring-2", dark ? "ring-black/60" : "ring-background")} />
      ))}
    </span>
  );
}

/** Words and an icon, never colour alone. */
export function ConflictMark({ kinds, dark, className }: { kinds: readonly ConflictKind[] | undefined; dark?: boolean; className?: string }) {
  const word = conflictWord(kinds);
  if (!word) return null;
  return (
    <span data-conflict="" className={cn("inline-flex min-w-0 items-center gap-1 text-xs font-semibold", dark ? "text-amber-200" : "text-warning-ink", className)}>
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{word}</span>
    </span>
  );
}

/** A split item's parts: each place and its own time. */
export const partsLabel = (p: CardItem, tz: string) =>
  p.parts && p.parts.length > 1
    ? p.parts.map((x) => `${x.platforms.map((pl) => (isPlatform(pl) ? PLATFORM_META[pl].name : pl)).join(" and ")} ${x.at ? fmt(x.at, tz, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "no time"}`).join(", ")
    : null;

export function PartsLine({ post, tz, dark }: { post: CardItem; tz: string; dark?: boolean }) {
  const line = partsLabel(post, tz);
  if (!line) return null;
  return <span className={cn("block min-w-0 truncate text-[11px] font-medium", dark ? "text-white/80" : "text-muted-foreground")}>{line}</span>;
}

/** The checkbox a card shows in select mode (the whole card toggles it). */
export function SelectTick({ on, dark }: { on: boolean; dark?: boolean }) {
  return (
    <span aria-hidden="true" className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-full border-2", on ? "border-[#B5FF00] bg-[#B5FF00] text-[#173A24]" : dark ? "border-white/80 bg-black/40" : "border-foreground/40 bg-background")}>
      {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
    </span>
  );
}

const editable = (p: CardItem) => p.status === "draft" || p.status === "scheduled";

/**
 * Edit, Reschedule, Duplicate, View details, Delete. R1603 QA: the list renders on document.body at a fixed spot by
 * the button, so a tile's rounded clip or a day column's scroll never cuts it off.
 */
export function PostMenu({ post, menu, title, dark, className }: { post: CardItem; menu: CardMenu; title: string; dark?: boolean; className?: string }) {
  const items: { key: string; label: string; run: (p: CardItem) => void; danger?: boolean }[] = [
    ...(editable(post) ? [{ key: "edit", label: "Edit", run: menu.onEdit }, { key: "move", label: post.status === "draft" && !post.scheduledAt ? "Schedule" : "Reschedule", run: menu.onReschedule }] : []),
    ...(editable(post) && menu.onCaptions ? [{ key: "captions", label: "Captions", run: menu.onCaptions }] : []),
    { key: "copy", label: "Duplicate", run: menu.onDuplicate },
    { key: "details", label: "View details", run: menu.onDetails },
    { key: "delete", label: "Delete", run: menu.onDelete, danger: true },
  ];
  const [open, setOpen] = useState(false);
  const [spot, setSpot] = useState<{ top: number; left: number } | null>(null);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const entries = () => [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setSpot(null);
    if (refocus) btn.current?.focus();
  }, []);
  const place = useCallback(() => {
    const b = btn.current?.getBoundingClientRect();
    const m = list.current;
    if (!b || !m) return;
    const s = menuSpot(b, { w: m.offsetWidth, h: m.offsetHeight }, { w: window.innerWidth, h: window.innerHeight });
    setSpot({ top: s.top, left: s.left });
  }, []);
  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !btn.current?.contains(t)) close(false);
    };
    document.addEventListener("pointerdown", away);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, close, place]);
  useEffect(() => {
    if (open && spot) entries()[0]?.focus({ preventScroll: true });
  }, [open, spot]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    const all = entries();
    const next = menuStep(all.indexOf(document.activeElement as HTMLElement), all.length, e.key);
    if (next == null) return;
    e.preventDefault();
    all[next]?.focus();
  };
  return (
    <div className={cn("relative", className)}>
      <button
        ref={btn}
        type="button"
        aria-label={`More actions for ${title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(e) => {
          if (open && e.key === "Escape") {
            e.stopPropagation();
            close(true);
          } else if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cn(
          "grid place-items-center rounded-full transition-colors duration-200 motion-reduce:transition-none",
          dark ? "relative h-8 w-8 bg-black/55 text-white backdrop-blur before:absolute before:-inset-1.5 before:content-[''] [@media(hover:hover)]:hover:bg-black/75" : "h-11 w-11 text-muted-foreground [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground",
          FOCUS,
        )}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={list}
            id={id}
            role="menu"
            aria-label={`Actions for ${title}`}
            onKeyDown={onKey}
            onPointerDown={(e) => e.stopPropagation()}
            style={{ top: spot?.top ?? 0, left: spot?.left ?? 0 }}
            className={cn("fixed z-[60] grid w-48 gap-0.5 rounded-2xl bg-popover p-1.5 text-popover-foreground shadow-xl hairline", spot ? "animate-in fade-in-0 zoom-in-95 motion-reduce:animate-none" : "opacity-0")}
          >
            {items.map((i) => (
              <button
                key={i.key}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close(true);
                  i.run(post);
                }}
                className={cn("flex min-h-11 w-full items-center rounded-xl px-3 text-left text-sm font-medium transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary focus-visible:bg-secondary", i.danger ? "text-destructive" : "text-foreground", FOCUS)}
              >
                {i.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
