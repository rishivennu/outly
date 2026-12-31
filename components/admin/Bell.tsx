"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { backgroundAlerts, idleFor, pollable } from "@/lib/client/idle";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, BellRing, Bell as BellIcon, CreditCard, Gauge, HardDrive, Handshake, Headset, KeyRound, LifeBuoy, MessageSquareHeart, Newspaper, Plug, Send, Settings2, ShieldAlert, ShieldCheck, ShoppingBag, Tag, Sparkles, Undo2, UserPlus, Volume2, VolumeX, X } from "lucide-react";
import { levelOf, ruleOf } from "@/lib/admin/notify-core";
import { ADMIN_EVENTS } from "./AdminPushBridge";
import { useToast } from "@/components/shared/Toast";
import { can, type AdminRole } from "@/lib/admin/perms";
import { cn } from "@/lib/utils";
import { FX, T } from "@/lib/motion/tokens";
import { Button } from "@/components/ui/button";
import { Tooltip } from "./ui";
import { GlassScreen, useGlassWidth } from "@/components/shell/GlassScreen";
import { chime, setSound, soundOn, SOUND_EVENT } from "@/lib/client/live-sound";
import { BadgeCount, BellShake, useArrivalShake } from "@/components/ui/easy/NotificationBell";

type Ev = { id: string; kind: string; title: string; body?: string | null; href?: string | null; createdAt: string; /** R1623: when it last happened, and how often (a grouped problem). */ at?: string; count?: number };
const when = (e: Ev) => e.at ?? e.createdAt;
const SEEN = "outly-admin-seen";
const BELL_LAST = "outly-bell-last";
const ICON: Record<string, typeof Tag> = {
  payment_failed: AlertTriangle, subscription_new: CreditCard, subscription_canceled: Undo2, refund: Undo2, store_refund: Undo2, store_sale: ShoppingBag, ticket_new: LifeBuoy, ticket_urgent: LifeBuoy, live_request: Headset, live_urgent: Headset,
  plan_changed: Tag, integration: Plug, behavior_analysis: Sparkles, signup: UserPlus, waitlist: UserPlus, feedback_new: MessageSquareHeart, partner: Handshake, partner_application: Handshake, security: ShieldAlert,
  ops_publish_failures: Send, ops_rate_limit: Gauge, ops_oauth: KeyRound, ops_storage: HardDrive, storage: HardDrive, ai_outage: Sparkles, watchdog_recovery: ShieldCheck,
};
const iconOf = (kind: string) => ICON[kind] ?? (kind.startsWith("blog.") ? Newspaper : kind.startsWith("watchdog_") ? ShieldAlert : BellIcon);
/** R1623: what is worth a push is worth a toast (lib/admin/notify-core.ts), so a new kind never needs a second list here. */
const loud = (kind: string) => !!ruleOf(kind).push;
const bad = (kind: string) => levelOf(kind) === "critical" || kind === "payment_failed";
/** Touch screens focus a tapped button, which would leave its focus-within tooltip standing; there the label is aria only. */
const TOUCH_TIP = "[@media(hover:none)]:[&>.admin-tip]:!hidden";

function ago(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** On the glass, the tools match the X beside them. */
const TOOL = "h-11 w-11 text-foreground/70 [&_svg]:h-5 [&_svg]:w-5";

type Pos = { top: number; right: number; width: number; maxHeight: number };

/** R1269: the same open and close times as the admin drawer (card in, menuExit out), grown from the bell's corner. */
const PANEL_FX = {
  initial: { opacity: 0, scale: 0.97 },
  animate: { opacity: 1, scale: 1, transition: T.card },
  exit: { opacity: 0, scale: 0.98, transition: T.menuExit },
};

/**
 * Real-time-ish alerts: polls every 30 s while someone is at the tab (no websocket server needed on Vercel), and
 * once a minute in a background tab for a live-chat specialist with desktop alerts on (R1208, backgroundAlerts).
 * New failed payments, subscriptions and tickets also pop a toast.
 *
 * 1142: the panel is portalled to <body> and fixed to the bell's own rectangle. It used to be an absolute child
 * of the sticky, backdrop-blurred top bar: a blurred ancestor stops the panel's own blur from reaching the page
 * (so it showed the page through it and looked torn loose), and the bar's stacking context capped its z-index.
 * Now it sits right under the bell, right edges aligned, moves only if the window resizes, never scrolls with the
 * page (its list scrolls inside it), and closes on a tap or click outside, Escape, a route change or the close button.
 */
export function Bell({ role }: { role: AdminRole }) {
  const [events, setEvents] = useState<Ev[]>([]);
  const [seen, setSeen] = useState<string>("");
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const since = useRef<string | null>(null);
  const toast = useToast();
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Pos | null>(null);
  const id = useId();
  const path = usePathname();
  const reduce = useReducedMotion();
  // R1631: under 1024px the list is the menu's frosted screen; from there up, the panel under the bell.
  const glass = useGlassWidth();
  const close = useCallback(() => setOpen(false), []);
  // Portals need <body>, which the server render does not have.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [sound, setSoundState] = useState(true);
  useEffect(() => {
    setSoundState(soundOn());
    const on = (e: Event) => setSoundState(!!(e as CustomEvent<boolean>).detail);
    window.addEventListener(SOUND_EVENT, on);
    return () => window.removeEventListener(SOUND_EVENT, on);
  }, []);

  const poll = useCallback(async () => {
    try {
      const r = await fetch(`/api/admin/events${since.current ? `?since=${encodeURIComponent(since.current)}` : ""}`, { cache: "no-store" });
      if (!r.ok) return;
      const j: { events: Ev[]; now: string; seenAt?: string | null } = await r.json();
      const first = since.current === null;
      since.current = j.now;
      if (first) setLoaded(true);
      // R1623: read on another device counts as read here. Only ever moves forward.
      if (j.seenAt) setSeen((s) => (j.seenAt! > s ? j.seenAt! : s));
      if (!j.events.length) return;
      setEvents((x) => [...j.events, ...x.filter((e) => !j.events.some((n) => n.id === e.id))].slice(0, 30));
      if (!first) for (const e of j.events.filter((e) => loud(e.kind)).slice(0, 2)) toast(e.title, bad(e.kind) ? "error" : "info");
      // R1184: a new Live Support request also chimes (when sound is on), wherever in the admin panel the specialist is.
      const live = first ? [] : j.events.filter((e) => e.kind === "live_request" || e.kind === "live_urgent");
      if (live.length) {
        const ids = live.map((e) => /[?&]s=([A-Za-z0-9_-]+)/.exec(e.href ?? "")?.[1] ?? e.id);
        chime(live.some((e) => e.kind === "live_urgent"), ids);
        // R1207: and a desktop alert from whichever admin page is open, when this window is not the one in front.
        // R1208: a background tab now checks too (backgroundAlerts), so this reaches someone working elsewhere.
        // Tag = the request, so the Live Support console's own alert and this one never stack up twice.
        if (typeof Notification !== "undefined" && Notification.permission === "granted" && (document.visibilityState !== "visible" || !document.hasFocus()))
          for (const [i, e] of live.slice(0, 2).entries())
            try {
              const n = new Notification(e.title, { body: e.body || "A customer is waiting for a support specialist.", tag: `live-${ids[i]}` });
              n.onclick = () => {
                window.focus();
                if (e.href) window.location.assign(e.href);
                n.close();
              };
            } catch {}
      }
    } catch {}
  }, [toast]);

  useEffect(() => {
    setSeen(localStorage.getItem(SEEN) ?? "");
    let at = Date.now();
    // R1208: every admin tab writes when it last checked, so background checks are once a minute for the whole
    // browser, not once a minute per tab (and nothing in the background while a tab someone uses is checking).
    const shared = () => {
      try {
        return Number(localStorage.getItem(BELL_LAST)) || 0;
      } catch {
        return 0;
      }
    };
    const run = () => {
      at = Date.now();
      try {
        localStorage.setItem(BELL_LAST, String(at));
      } catch {}
      void poll();
    };
    run();
    // 1150: every 30 s while someone is at the tab. R1208: otherwise once a minute, for desktop alerts only.
    const live = can(role, "live");
    const perm = () => (typeof Notification === "undefined" ? null : Notification.permission);
    const t = setInterval(() => (pollable() || backgroundAlerts(live, Date.now() - Math.max(at, shared()), idleFor(), perm())) && run(), 30_000);
    // Coming back to the tab checks at once, unless this tab checked in the last 10 s (quick tab flipping).
    const v = () => document.visibilityState === "visible" && Date.now() - at > 10_000 && run();
    document.addEventListener("visibilitychange", v);
    // R1623: a push reached this browser, so there is something new: show it now instead of up to 30 s later.
    const p = () => Date.now() - at > 2_000 && run();
    window.addEventListener(ADMIN_EVENTS, p);
    return () => {
      clearInterval(t);
      window.removeEventListener(ADMIN_EVENTS, p);
      document.removeEventListener("visibilitychange", v);
    };
  }, [poll, role]);

  // Anchor: right edge lined up with the bell, 8px under it. On a phone it spans the screen less 12px each side and
  // stops 12px above the bottom (and the home indicator), so it is never clipped and its list scrolls inside.
  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const width = Math.min(380, vw - 24);
    const right = Math.max(12, Math.min(vw - r.right, vw - width - 12));
    const top = Math.round(r.bottom + 8);
    setPos({ top, right: Math.round(right), width, maxHeight: Math.max(220, vh - top - 12) });
  }, []);

  useLayoutEffect(() => {
    if (!open || glass) return;
    place();
    window.addEventListener("resize", place);
    // The bar is sticky, so scrolling never moves the bell; this only matters if something above it changes height.
    window.addEventListener("scroll", place, { passive: true });
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place);
    };
  }, [open, glass, place]);

  useEffect(() => {
    if (!open || glass) return; // Radix does all of this for the glass
    panel.current?.focus({ preventScroll: true });
    const close = (back: boolean) => {
      setOpen(false);
      if (back) btn.current?.focus();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(true);
    // pointerdown covers mouse, pen and touch (mousedown fires late or not at all after a tap on some phones).
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !btn.current?.contains(t)) close(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, glass]);

  useEffect(() => setOpen(false), [path]);

  const unread = events.filter((e) => when(e) > seen).length;
  // R1288: the bell rocks when the unread count rises after the first check (never for what was already waiting).
  const shake = useArrivalShake(unread, loaded);
  const markSeen = () => {
    const top = events.map(when).sort().at(-1) ?? new Date().toISOString();
    try {
      localStorage.setItem(SEEN, top);
    } catch {}
    setSeen(top);
    void fetch("/api/admin/events", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ seenAt: top }) }).catch(() => {});
  };

  const tools = (
    <>
      {can(role, "live") && (
        <Tooltip text={sound ? "Sound on" : "Sound off"} side="bottom" className={cn("ml-auto flex shrink-0", TOUCH_TIP)}>
          <Button type="button" variant="ghost" size={glass ? null : "icon"} className={cn(glass && TOOL)} aria-pressed={sound} aria-label={sound ? "Live chat sound on. Turn it off" : "Live chat sound off. Turn it on"} onClick={() => setSound(!sound)}>
            {sound ? <Volume2 className="h-4 w-4" aria-hidden /> : <VolumeX className="h-4 w-4" aria-hidden />}
          </Button>
        </Tooltip>
      )}
      <Tooltip text="Alert settings" side="bottom" className={cn("flex shrink-0", !can(role, "live") && "ml-auto", TOUCH_TIP)}>
        <Button asChild variant="ghost" size={glass ? null : "icon"} className={cn(glass && TOOL)}>
          <Link href="/admin/alerts" aria-label="Alert settings and devices" onClick={() => setOpen(false)}>
            <Settings2 className="h-4 w-4" aria-hidden />
          </Link>
        </Button>
      </Tooltip>
    </>
  );
  const rows = (
    <>
      {events.length === 0 && <li className={cn("px-3 py-8 text-center", glass ? "text-[16px] leading-relaxed text-foreground/70" : "text-[13px] text-muted-foreground")}>Nothing yet. New creators, payments, tickets and problems show up here{role === "support" ? " (tickets for your role)" : ""}.</li>}
      {events.map((e) => {
        const Icon = iconOf(e.kind);
        const alarm = bad(e.kind);
        const inner = (
          <span className={cn("flex gap-3 rounded-2xl transition-colors [@media(hover:hover)]:hover:bg-foreground/[0.05]", glass ? "p-3 active:bg-foreground/[0.09]" : "px-2.5 py-2.5", when(e) > seen && "bg-lime/[0.07]")}>
            <span className={cn("grid shrink-0 place-items-center rounded-full", glass ? "h-10 w-10" : "mt-0.5 h-8 w-8", alarm ? "bg-destructive/15 text-destructive" : "bg-lime/15 text-lime-ink")}>
              <Icon className={glass ? "h-[18px] w-[18px]" : "h-4 w-4"} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium leading-snug [overflow-wrap:anywhere]", glass ? "text-[16px]" : "text-[13.5px]")}>
                {e.title}
                {(e.count ?? 1) > 1 && <span className={cn("inline-flex h-5 items-center rounded-full px-2 font-semibold tabular", glass ? "bg-foreground/[0.1] text-[12.5px] text-foreground/80" : "bg-secondary text-[11.5px] text-muted-foreground")}>{e.count} times</span>}
              </span>
              {e.body && <span className={cn("mt-0.5 line-clamp-2 leading-snug [overflow-wrap:anywhere]", glass ? "text-[14px] text-foreground/70" : "text-[12px] text-muted-foreground")}>{e.body}</span>}
            </span>
            <span className={cn("shrink-0", glass ? "pt-0.5 text-[13px] text-foreground/70" : "text-[11px] text-muted-foreground")}>{ago(when(e))}</span>
          </span>
        );
        return <li key={e.id}>{e.href ? <Link href={e.href} onClick={() => setOpen(false)} className="block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">{inner}</Link> : inner}</li>;
      })}
    </>
  );

  return (
    <>
      <Tooltip text="Notifications" side="bottom" className={cn("flex", TOUCH_TIP)}>
        <Button
          ref={btn}
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => {
            setOpen((o) => !o);
            if (!open) setTimeout(markSeen, 1200);
          }}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? `${id}-panel` : undefined}
          aria-label={unread ? `Notifications, ${unread} new` : "Notifications"}
          className={cn("text-foreground", open && "bg-secondary")}
        >
          <BellShake shake={shake}>{unread ? <BellRing className="h-[19px] w-[19px]" /> : <BellIcon className="h-[19px] w-[19px]" />}</BellShake>
          {unread > 0 && <span className="absolute right-[5px] top-[5px] grid h-[17px] min-w-[17px] place-items-center rounded-full bg-lime px-[3px] text-[10px] font-bold leading-none text-[hsl(var(--lime-foreground))] ring-2 ring-background"><BadgeCount value={unread > 9 ? "9+" : unread} /></span>}
        </Button>
      </Tooltip>
      {mounted &&
        createPortal(
          <AnimatePresence>
            {open && !glass && pos && (
              <motion.div
                ref={panel}
                id={`${id}-panel`}
                key="admin-bell"
                {...(reduce ? FX.fade : PANEL_FX)}
                style={{ top: pos.top, right: pos.right, width: pos.width, maxHeight: Math.min(560, pos.maxHeight) }}
                data-lenis-prevent
                tabIndex={-1}
                role="dialog"
                aria-labelledby={`${id}-h`}
                className="admin-layer glass-strong fixed z-[var(--admin-z-popover)] flex origin-top-right flex-col overflow-hidden rounded-[22px] shadow-2xl outline-none"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border/60 py-1.5 pl-4 pr-1.5">
                  <div className="min-w-0">
                    <h2 id={`${id}-h`} className="font-display text-[15px] font-semibold">Alerts</h2>
                    <p className="text-[11.5px] text-muted-foreground">Checked every 30 seconds</p>
                  </div>
                  {tools}
                  <Tooltip text="Close" side="bottom" className={cn("flex shrink-0", TOUCH_TIP)}>
                    <Button type="button" variant="ghost" size="icon" aria-label="Close notifications" onClick={() => { setOpen(false); btn.current?.focus(); }}>
                      <X className="h-4 w-4" aria-hidden />
                    </Button>
                  </Tooltip>
                </div>
                <ul data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
                  {rows}
                </ul>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
      <GlassScreen open={open && glass} onClose={close} id={glass ? `${id}-panel` : undefined} title="Notifications" closeLabel="Close notifications" admin="classic" returnFocus={btn} head={{ note: "Checked every 30 s", actions: tools }}>
        <ul className="flex flex-col gap-0.5 pt-2">{rows}</ul>
      </GlassScreen>
    </>
  );
}
