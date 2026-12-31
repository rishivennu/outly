"use client";
import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle, Bell, CalendarClock, Check, CheckCircle2, CreditCard, Flame, Gift, Handshake, Heart, Info, MessageCircle, Scissors, ShieldAlert, ShoppingBag, Sparkles, TrendingUp, Trophy, UserPlus, Unplug, Users, X,
} from "lucide-react";
import { PlatformLogo } from "@/components/brand/brands";
import { isPlatform } from "@/lib/domain";
import { useEdgeFade } from "@/lib/client/edge-fade";
import { TABS, grouped, noticeTime, swipeAct, type Notice } from "@/lib/client/notice-list";
import type { CentreTab } from "@/lib/notify-core";
import { cn } from "@/lib/utils";

const ICONS: Record<string, typeof Bell> = {
  milestone: TrendingUp, engagement_milestone: Heart, follower_milestone: UserPlus, follower_growth: Users, record: Trophy, trending: Flame, engagement_spike: Flame, daily_summary: TrendingUp, growth: Sparkles,
  post_live: CheckCircle2, post_failed: AlertTriangle, post_delayed: AlertTriangle, remind: CalendarClock, schedule_change: CalendarClock, schedule_conflict: CalendarClock,
  new_comment: MessageCircle, new_message: MessageCircle, reconnect: Unplug, token_expiring: Unplug, account_connected: CheckCircle2,
  clips_ready: Scissors, clip_failed: Scissors, editor_export: Scissors, sale: ShoppingBag, payout_update: CreditCard, payment_ok: CreditCard, payment_failed: CreditCard, renewal: CreditCard, plan_update: CreditCard, usage_limit: CreditCard,
  partner_update: Handshake, partner_offer: Handshake, partner_deadline: Handshake, security_alert: ShieldAlert, product_update: Gift,
  agent_approval: Sparkles, agent_done: Sparkles, agent_failed: Sparkles, agent_escalation: Sparkles, agent_stopped: Sparkles, agent_needs_info: Sparkles,
};
const TONE = { danger: "text-destructive", warn: "text-warning-ink", info: "text-foreground" } as const;

/** The post's own picture when there is one, else what happened as an icon; the platform sits on its corner. */
function Picture({ n, glass }: { n: Notice; glass?: boolean }) {
  const [broken, setBroken] = useState(false);
  const Icon = ICONS[n.kind] ?? (n.tone === "info" ? Info : AlertTriangle);
  return (
    <span className="relative h-11 w-11 shrink-0" aria-hidden="true">
      {n.thumb && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={n.thumb} alt="" width={44} height={44} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} className="h-11 w-11 rounded-[12px] bg-secondary object-cover" />
      ) : (
        <span className={cn("grid h-11 w-11 place-items-center rounded-[12px]", glass ? "bg-foreground/[0.08]" : "bg-secondary")}>
          <Icon className={cn("h-[19px] w-[19px]", TONE[n.tone])} />
        </span>
      )}
      {n.platform && isPlatform(n.platform) && (
        <span className="absolute -bottom-1 -right-1 grid h-[20px] w-[20px] place-items-center rounded-full bg-background ring-1 ring-border/70">
          <PlatformLogo platform={n.platform} className="h-[13px] w-[13px]" />
        </span>
      )}
    </span>
  );
}

/**
 * One notice, two short lines and what to do about it. On a touch screen it slides: left clears it, right marks it
 * read. The same two things are buttons for everyone else, so the slide is never the only way.
 */
export function NoticeRow({ n, onRead, onClear, onOpen, glass }: { n: Notice; /** R1631: on the phone's frosted screen: bigger type, and ink that reads over a blurred page. */ glass?: boolean; onRead: (id: string) => void; /** Left out when this person may not clear the list. */ onClear?: (id: string) => void; onOpen?: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; id: number; on: boolean } | null>(null);
  const moved = useRef(false);
  const [side, setSide] = useState<"clear" | "read" | null>(null);
  const at = (dx: number, ease: boolean) => {
    const el = card.current;
    if (!el) return;
    el.style.transition = ease ? "transform 220ms cubic-bezier(.22,1,.36,1)" : "none";
    el.style.transform = dx ? `translate3d(${dx}px,0,0)` : "";
  };
  const end = (dx: number) => {
    const act = swipeAct(dx, n.read);
    drag.current = null;
    if (act === "clear" && onClear) {
      at(-window.innerWidth, true);
      setTimeout(() => onClear(n.id), 180);
      return;
    }
    at(0, true);
    if (act === "read") onRead(n.id);
    setTimeout(() => setSide(null), 220);
  };
  const text = (
    <>
      <Picture n={n} glass={glass} />
      <span className="min-w-0 flex-1">
        <span className={cn("line-clamp-2 leading-snug [overflow-wrap:anywhere]", glass ? "text-[16px]" : "text-[14px]", n.read ? cn("font-medium", glass ? "text-foreground/70" : "text-muted-foreground") : "font-semibold")}>
          {!n.read && <span className="sr-only">Unread. </span>}
          {n.title}
        </span>
        <span className={cn("mt-0.5 line-clamp-2 leading-snug [overflow-wrap:anywhere]", glass ? "text-[14px] text-foreground/70" : "text-[13px] text-muted-foreground")}>{n.body}</span>
        <span className={cn("mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 max-[359px]:gap-x-2", glass ? "text-[13px] text-foreground/70" : "text-[12px] text-muted-foreground")}>
          {n.action && n.href && <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 max-[359px]:px-2 font-semibold text-foreground transition-colors group-hover:bg-foreground/15", glass ? "bg-foreground/[0.1]" : "bg-secondary")}>{n.action}</span>}
          <time className="whitespace-nowrap" dateTime={n.createdAt} suppressHydrationWarning>{noticeTime(n.createdAt)}</time>
        </span>
      </span>
    </>
  );
  const open = () => {
    if (!n.read) onRead(n.id);
    onOpen?.();
  };
  const cls = "group flex min-w-0 flex-1 gap-3 rounded-2xl p-3 max-[359px]:gap-2.5 max-[359px]:p-2 text-left outline-none hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  return (
    <li className="relative overflow-hidden rounded-2xl">
      {side && (
        <span aria-hidden="true" className={cn("absolute inset-0 flex items-center rounded-2xl px-4 text-[13px] font-semibold", side === "clear" ? "justify-end bg-secondary text-foreground" : "justify-start bg-lime text-lime-foreground")}>
          {side === "clear" ? "Dismiss" : "Mark read"}
        </span>
      )}
      <div
        ref={card}
        data-notice={n.id}
        className={cn("notice-row relative flex items-start rounded-2xl", side && "bg-card")}
        style={{ touchAction: "pan-y" }}
        onPointerDown={(e) => {
          moved.current = false;
          if (e.pointerType === "mouse") return;
          drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, on: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const dx = e.clientX - d.x;
          if (!d.on) {
            if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(e.clientY - d.y) * 1.3) return;
            d.on = true;
            moved.current = true;
            card.current?.setPointerCapture(e.pointerId);
          }
          // Nothing to do on that side: it gives a little and comes back.
          const stiff = dx > 0 ? n.read : !onClear;
          at(stiff ? dx / 5 : dx, false);
          setSide(stiff ? null : dx < 0 ? "clear" : "read");
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (d?.on) end(e.clientX - d.x);
          drag.current = null;
        }}
        onPointerCancel={() => {
          if (drag.current?.on) end(0);
          drag.current = null;
        }}
        onClickCapture={(e) => {
          if (!moved.current) return;
          moved.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {n.href ? (
          <Link href={n.href} draggable={false} onClick={open} className={cls}>{text}</Link>
        ) : (
          <button type="button" onClick={() => !n.read && onRead(n.id)} className={cls}>{text}</button>
        )}
        <span className="flex shrink-0 flex-col items-center pt-1">
          {onClear && <button type="button" aria-label={`Dismiss "${n.title}"`} title="Dismiss" onClick={() => onClear(n.id)} className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground/70 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>}
          {!n.read && (
            <button type="button" aria-label={`Mark "${n.title}" read`} title="Mark read" onClick={() => {
              // This button goes away with the tap: the keyboard stays on the notice it was about.
              card.current?.querySelector<HTMLElement>("a,button")?.focus({ preventScroll: true });
              onRead(n.id);
            }} className="group/dot grid h-11 w-11 place-items-center rounded-full text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-lime ring-1 ring-black/10 group-hover/dot:hidden dark:ring-0" />
              <Check className="hidden h-4 w-4 group-hover/dot:block" aria-hidden="true" />
            </button>
          )}
        </span>
      </div>
    </li>
  );
}

/** The filters, one row on every screen: it slides sideways on the narrowest phones and never wraps. */
export function NoticeFilters({ tab, onTab, className }: { tab: CentreTab; onTab: (t: CentreTab) => void; className?: string }) {
  const row = useEdgeFade<HTMLDivElement>(tab);
  return (
    <div ref={row} role="radiogroup" aria-label="Show" className={cn("edge-fade flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}>
      {TABS.map((t, i) => (
        <button
          key={t.id}
          type="button"
          role="radio"
          aria-checked={tab === t.id}
          tabIndex={tab === t.id ? 0 : -1}
          onClick={() => onTab(t.id)}
          onKeyDown={(e) => {
            const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!by) return;
            e.preventDefault();
            onTab(TABS[(i + by + TABS.length) % TABS.length].id);
            (e.currentTarget.parentElement?.children[(i + by + TABS.length) % TABS.length] as HTMLElement | undefined)?.focus();
          }}
          className="group/tab flex h-11 shrink-0 items-center outline-none max-lg:min-w-11 max-lg:justify-center"
        >
          <span className={cn("inline-flex h-8 items-center rounded-full px-2.5 text-[12.5px] font-semibold transition-colors group-focus-visible/tab:ring-2 group-focus-visible/tab:ring-ring", tab === t.id ? "bg-lime text-lime-foreground" : "text-muted-foreground group-hover/tab:bg-secondary group-hover/tab:text-foreground")}>{t.title}</span>
        </button>
      ))}
    </div>
  );
}

export function NoticeGroups({ items, onRead, onClear, onOpen, empty, glass }: { items: Notice[]; glass?: boolean; onRead: (id: string) => void; onClear?: (id: string) => void; onOpen?: () => void; empty: ReactNode }) {
  const days = grouped(items);
  if (!days.length) return <>{empty}</>;
  return (
    <>
      {days.map((g) => (
        <section key={g.day} aria-label={g.day}>
          <h3 className="px-3 pb-1 pt-3 text-[12px] font-semibold text-muted-foreground">{g.day}</h3>
          <ul className="flex flex-col gap-0.5">
            {g.items.map((n) => (
              <NoticeRow key={n.id} n={n} glass={glass} onRead={onRead} onClear={onClear} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
