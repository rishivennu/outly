"use client";
import { forwardRef, useEffect, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Link2 } from "lucide-react";
import { POP_PANEL } from "@/components/shared/PopMenu";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import type { TabScope } from "@/lib/inbox-core";

/**
 * 1093: the pieces both inbox tabs share. A mail-client layout: a dense list on the left, the open item on the right,
 * full screen on a phone. Nothing here talks to the server.
 */

export type InboxTab = "comments" | "messages";

/** What every pane gets from the page shell: the search text, the header's Refresh and the picked profiles. */
export type PaneProps = {
  /** R1624: the picked account ids this tab can show; empty = every one. */
  pick: readonly string[];
  onPick: (ids: string[]) => void;
  /** R1624: what this tab gives the profile bar: its accounts, what is wrong with them and the replies waiting. */
  onScope: (scope: TabScope) => void;
  query: string;
  refreshTick: number;
  /** 1114: this tick is the page bringing itself up to date (not the Refresh button): skip it after a fresh load. */
  refreshQuiet?: boolean;
  onBusy: (busy: boolean) => void;
};

/** On a phone the open item covers the page; the page underneath must not scroll behind it. */
export function useMobileLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const el = document.documentElement;
    const prev = el.style.overflow;
    const mq = window.matchMedia("(min-width: 1024px)");
    // Rotating a tablet past the breakpoint turns the overlay into a side pane, so the page scrolls again.
    const apply = () => {
      el.style.overflow = mq.matches ? prev : "hidden";
    };
    apply();
    mq.addEventListener("change", apply);
    return () => {
      mq.removeEventListener("change", apply);
      el.style.overflow = prev;
    };
  }, [on]);
}


/** Short relative time for a list row: "now", "4m", "3h", "2d", then a date. */
export function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** An open menu or picker (Radix): its Escape must not also close the item under it. */
export const popOpen = () => !!document.querySelector('[data-radix-popper-content-wrapper] [role="dialog"]');

/** The one thing to do from an empty list. */
export function EmptyAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="mx-auto mt-2 block min-h-[44px] rounded-full px-4 text-sm font-medium underline [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
      {children}
    </button>
  );
}

/** R1624: a profile whose items are not here yet: quiet rows instead of an empty message that may be wrong. */
export function ListSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label}>
      {[70, 55, 80, 62].map((w) => (
        <div key={w} aria-hidden="true" className="flex items-start gap-3 border-b border-border/70 px-[var(--frame-gutter)] py-3 lg:px-4">
          <span className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" />
          <span className="min-w-0 flex-1 space-y-2 pt-1">
            <span className="block h-3 w-1/3 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" />
            <span className="block h-3 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" style={{ width: `${w}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Typing in a field must never trigger list shortcuts. */
export function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

/** The lg breakpoint, where list and detail sit side by side. */
export const isWide = () => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches;

function hue(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}

export function initials(name: string) {
  const parts = name.replace(/^@/, "").trim().split(/[\s._-]+/).filter(Boolean);
  const a = parts[0]?.[0] ?? "?";
  const b = parts.length > 1 ? parts[parts.length - 1][0] : "";
  return (a + b).toUpperCase();
}

/** Tinted initials (ink on its own 16% tint, so contrast holds for every hue), or the real picture when there is one. */
export function PersonAvatar({ name, src, platform, size = 40, onBroken }: { name: string; src?: string | null; platform?: Platform; size?: number; onBroken?: () => void }) {
  return (
    <span className="relative block shrink-0" style={{ width: size, height: size }}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" onError={onBroken} referrerPolicy="no-referrer" className="rounded-full object-cover" style={{ width: size, height: size }} />
      ) : (
        <span aria-hidden="true" className="ib-av grid place-items-center rounded-full font-semibold" style={{ width: size, height: size, fontSize: Math.round(size * 0.34), ["--h" as string]: hue(name) }}>
          {initials(name)}
        </span>
      )}
      {platform && <PlatformOrb platform={platform} size={Math.max(14, Math.round(size * 0.42))} ring className="absolute -bottom-0.5 -right-1" />}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="mr-1 inline-grid min-w-[18px] place-items-center rounded-[5px] border border-border px-1 font-sans text-xs font-semibold leading-[16px] text-foreground/80">{children}</kbd>;
}

/** Comments / Messages. Real tabs: arrow keys move between them, the panel below is labelled by the selected one. */
export function InboxTabs({ tab, onPick, counts }: { tab: InboxTab; onPick: (t: InboxTab) => void; counts: Record<InboxTab, number> }) {
  return (
    <div role="tablist" aria-label="Inbox" className="gseg grid w-full grid-cols-2 rounded-xl bg-secondary p-0.5">
      {(["comments", "messages"] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          id={`inbox-tab-${t}`}
          aria-selected={tab === t}
          aria-controls={tab === t ? `inbox-panel-${t}` : undefined}
          tabIndex={tab === t ? 0 : -1}
          onClick={() => onPick(t)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              const next = t === "comments" ? "messages" : "comments";
              onPick(next);
              document.getElementById(`inbox-tab-${next}`)?.focus();
            }
          }}
          className={cn(
            "inline-flex min-h-11 items-center justify-center gap-2 rounded-[9px] text-[14px] touch:h-11 font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
            tab === t ? "bg-card text-foreground shadow-sm dark:bg-foreground/10" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t === "comments" ? "Comments" : "Messages"}
          {counts[t] > 0 && (
            <span className={cn("rounded-full px-1.5 text-xs font-bold leading-[17px]", tab === t ? "bg-lime text-lime-foreground" : "bg-foreground/10 text-foreground/80")}>
              {counts[t]}
              <span className="sr-only"> waiting</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * R1618 (user, 12-29: the reconnect banner took the top of the Inbox): the platforms that signed Outlly out, behind one
 * Reconnect button. One platform: a plain link. More: a small menu with each platform's logo, so the strip is one line.
 */
export function ReconnectMenu({ platforms, returnTo, className }: { platforms: readonly Platform[]; returnTo: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const href = (p: Platform) => `/api/accounts/${p}/connect?returnTo=${encodeURIComponent(returnTo)}`;
  if (!platforms.length) return null;
  if (platforms.length === 1)
    return (
      <a href={href(platforms[0])} className={cn(stripButton, className)}>
        <Link2 className="h-3.5 w-3.5" aria-hidden="true" /> Reconnect {PLATFORM_META[platforms[0]].name}
      </a>
    );
  const items = () => Array.from(panel.current?.querySelectorAll<HTMLAnchorElement>("[role=menuitem]") ?? []);
  const onKey = (e: React.KeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLAnchorElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: list.length - 1 }[e.key];
    if (to === undefined || !list.length) return;
    e.preventDefault();
    list[(to + list.length) % list.length]?.focus();
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-haspopup="menu" aria-label={`Reconnect ${platforms.length} platforms`} className={cn(stripButton, className)}>
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" /> Reconnect
          <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          data-lenis-prevent
          className={cn(POP_PANEL, "w-[min(88vw,15rem)]")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            items()[0]?.focus();
          }}
        >
          <div ref={panel} role="menu" aria-label="Reconnect a platform" onKeyDown={onKey}>
            {platforms.map((p) => (
              <a key={p} role="menuitem" href={href(p)} className="flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 text-[13.5px] font-medium transition-colors duration-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [@media(hover:hover)]:hover:bg-secondary/70">
                <PlatformOrb platform={p} size={20} />
                {PLATFORM_META[p].name}
              </a>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export type RowProps = {
  id: string;
  selected: boolean;
  needsReply: boolean;
  name: string;
  avatar: ReactNode;
  time: string;
  preview: string;
  context: ReactNode;
  tag?: ReactNode;
  label: string;
  onOpen: () => void;
  /** Phase 2: when given, the dot and the bold text mean "unread" instead of "needs a reply". */
  unread?: boolean;
  /** Hidden on the platform: greyed text plus the tag the caller passes, never colour alone. */
  muted?: boolean;
};

/** One dense row. Waiting rows carry a lime dot AND bold text AND a spoken "needs a reply", never colour alone. */
export const InboxRow = forwardRef<HTMLButtonElement, RowProps>(function InboxRow({ id, selected, needsReply, name, avatar, time, preview, context, tag, label, onOpen, unread, muted }, ref) {
  const strong = !muted && (unread ?? needsReply);
  return (
    <li>
      <button
        ref={ref}
        id={id}
        type="button"
        onClick={onOpen}
        aria-current={selected ? "true" : undefined}
        aria-label={label}
        className={cn(
          "relative flex w-full items-start gap-3 border-b border-border/70 px-[var(--frame-gutter)] py-3 text-left transition-colors lg:px-4 focus-visible:z-[1] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          selected ? "bg-secondary/80 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-lime" : "hover:bg-secondary/50",
        )}
      >
        {avatar}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={cn("truncate text-[14px]", strong ? "font-semibold text-foreground" : muted ? "font-medium text-muted-foreground" : "font-medium text-foreground/90")}>{name}</span>
            {tag}
            <span className="ml-auto shrink-0 text-[12px] tabular-nums text-muted-foreground">{time}</span>
            {strong && <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-lime" />}
          </span>
          <span className={cn("mt-0.5 block truncate text-[14px]", strong ? "text-foreground" : "text-muted-foreground", muted && "italic")}>{preview}</span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[12px] text-muted-foreground">{context}</span>
        </span>
      </button>
    </li>
  );
});

export function Tag({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "question" | "practice" }) {
  return (
    <span className={cn("shrink-0 rounded-full px-2 py-px text-xs font-semibold", tone === "question" ? "ib-tag-q" : "bg-secondary text-muted-foreground")}>{children}</span>
  );
}

/** One amber line for every connection problem, instead of a stack of red cards before any content. */
export function ConnectionStrip({ title, body, actions, details }: { title: ReactNode; body?: ReactNode; actions?: ReactNode; details?: ReactNode }) {
  return (
    // R1530: in the Home Screen app a quiet line, not a card: no fill or ring, regular weight, the text keeps its width.
    <div role="status" className="rounded-2xl bg-warning/10 px-4 py-2.5 text-[13px] ring-1 ring-inset ring-warning/25 pwa:bg-transparent pwa:px-1 pwa:py-0 pwa:ring-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pwa:gap-x-2">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-warning" />
        <p className="min-w-0 flex-1 pwa:flex-[1_1_12rem]">
          <span className="font-semibold pwa:font-medium">{title}</span>
          {body && <span className="hidden text-foreground/80 sm:inline"> {body}</span>}
        </p>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {details}
    </div>
  );
}

export const stripButton = "inline-flex min-h-[36px] touch:min-h-11 touch:min-w-11 items-center gap-1.5 rounded-xl bg-card px-3 text-[13px] font-medium text-foreground hairline transition hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring relative before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']";

export function joinNames(names: string[]) {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
