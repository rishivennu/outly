"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, Settings2, X } from "lucide-react";
import { api } from "@/lib/client/api";
import { setBadge } from "@/lib/client/push";
import { applyClear, applyRead, inTab, type Notice, type NoticeList } from "@/lib/client/notice-list";
import type { CentreTab } from "@/lib/notify-core";
import { GlassScreen } from "./GlassScreen";
import { NoticeFilters, NoticeGroups } from "./NoticeRows";
import { NOTICES_EVENT } from "./PushBridge";
import { useMaybeUser } from "./UserContext";
import { cn } from "@/lib/utils";
import { PANEL } from "@/lib/motion/fluid";
import { usePanelPresence } from "@/lib/motion/useFluid";
import { BadgeCount, BellShake, useArrivalShake } from "@/components/ui/easy/NotificationBell";

/**
 * Notices bell: failed posts, accounts that need a reconnect, tokens about to end, goal nudges.
 * The list resolves itself on the server once a problem is fixed. On a computer it is a non-modal
 * panel: Escape or a click outside closes it and focus goes back to the bell. R1631: from the phone and tablet bars
 * (placement "below") it is the menu's full-screen frosted glass instead (GlassScreen).
 */
/* The sidebar and the mobile top bar each mount a bell (one is hidden by CSS). Share one request between them. */
let inflight: { at: number; p: Promise<NoticeList> } | null = null;
/**
 * R1297: the bell loads on every navigation; within SHARE_MS of the last answer it reuses it instead of asking again,
 * so moving through five studio screens in half a minute costs one request, not five. A push (NOTICES_EVENT), a tab
 * coming back and a failed mark-read all pass `fresh`, so nothing a person is waiting for is ever served from memory.
 */
export const SHARE_MS = 30_000;
function fetchNotices(fresh = false): Promise<NoticeList> {
  if (!fresh && inflight && Date.now() - inflight.at < SHARE_MS) return inflight.p;
  const p = api<NoticeList>("/api/notices");
  inflight = { at: Date.now(), p };
  p.catch(() => (inflight = null));
  return p;
}

/**
 * `wrap` puts the bell button inside something, the rail's hover label (R1466): it gets the button itself, as the bell
 * renders a fragment (button and panel). A wrapped bell drops its title, so it never shows two labels.
 */
export function NoticesBell({ placement = "side", className, wrap }: { placement?: "side" | "below" | "above"; className?: string; wrap?: (trigger: React.ReactElement) => React.ReactNode }) {
  const path = usePathname();
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notice[] | null>(null);
  const [unread, setUnread] = useState(0);
  // Inside somebody else's studio the list is the owner's: a teammate reads it, only the owner clears it.
  const mine = !useMaybeUser()?.workspace;
  // What is on screen right now: a second tap must build on the first, not on what the last render knew.
  const cur = useRef<NoticeList>({ notices: [], unread: 0 });
  const show = useCallback((l: NoticeList) => {
    cur.current = l;
    setItems(l.notices);
    setUnread(l.unread);
  }, []);
  const [tab, setTab] = useState<CentreTab>("all");
  const [pos, setPos] = useState<React.CSSProperties>({});
  const glass = placement === "below";
  const close = useCallback(() => setOpen(false), []);
  // R1255: rises from the rail bell (bottom left); leaves in half the time. R1290: "above" rises from the desktop
  // dock's bell (bottom centre).
  const shown = usePanelPresence(open && !glass, panel, PANEL.rise, placement === "above" ? "50% 100%" : "0% 100%");

  const load = useCallback((fresh?: boolean) => {
    fetchNotices(fresh === true)
      .then(show)
      .catch(() => setItems((x) => x ?? []));
  }, [show]);

  useEffect(() => {
    load();
  }, [load, path]);
  useEffect(() => {
    const onFocus = () => document.visibilityState === "visible" && load(true);
    // 1118: a push just arrived (or a notification was tapped and marked read): reload past the shared request.
    const onPush = () => load(true);
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener(NOTICES_EVENT, onPush);
    return () => {
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener(NOTICES_EVENT, onPush);
    };
  }, [load]);
  // The installed app's icon shows the same unread count as the bell.
  useEffect(() => {
    if (items !== null) setBadge(unread);
  }, [items, unread]);

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const w = Math.min(384, window.innerWidth - 24);
    // R1464: beside the rail, not beside the bell: in the open rail the bell sits in a row of icons, so its own right
    // edge would put the panel over the rail.
    if (placement === "side") setPos({ left: Math.min((btn.current?.closest(".rail")?.getBoundingClientRect().right ?? r.right) + 12, window.innerWidth - w - 12), bottom: Math.max(12, window.innerHeight - r.bottom), width: w });
    else {
      // Over the dock, centred on the bell and kept on screen; it never covers the dock itself.
      const left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 12));
      const dock = btn.current?.closest(".dock")?.getBoundingClientRect();
      const top = dock && dock.height > 0 ? dock.top : r.top;
      setPos({ left, bottom: window.innerHeight - top + 12, width: w, maxHeight: Math.max(200, Math.min(560, top - 24)) });
    }
  }, [placement]);

  useLayoutEffect(() => {
    if (!open || glass) return;
    place();
    panel.current?.focus();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, glass, place]);

  useEffect(() => {
    if (!open || glass) return; // Radix does this for the glass
    const close = (back = true) => {
      setOpen(false);
      if (back) btn.current?.focus();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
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

  // The row changes the moment it is tapped; a save that fails puts back what the server has.
  const act = (method: "PATCH" | "DELETE", ids: string[] | "all") => {
    const before = cur.current;
    show((method === "PATCH" ? applyRead : applyClear)(before, ids));
    inflight = null;
    void api("/api/notices", { method, json: ids === "all" ? { all: true } : { ids } })
      .catch(() => {
        show(before);
        load(true);
      })
      // An answer asked for before the save landed still has the old state: the next page load asks again.
      .finally(() => (inflight = null));
  };
  const read = (id: string) => act("PATCH", [id]);
  // The row that had focus is gone: the list keeps it, so a keyboard never falls back to the top of the page.
  const clear = (id: string) => {
    act("DELETE", [id]);
    panel.current?.focus({ preventScroll: true });
  };
  const seen = (items ?? []).filter((n) => inTab(n, tab));

  const label = unread ? `Notifications, ${unread} unread` : "Notifications";
  // R1288: a rising count (a push, or a reload that found more) rocks the bell; the first load never does.
  const shake = useArrivalShake(unread, items !== null);
  const trigger = (
    <button
      ref={btn}
      type="button"
      aria-label={label}
      title={wrap ? undefined : "Notifications"}
      aria-expanded={open}
      aria-controls={open ? `${id}-panel` : undefined}
      onClick={() => setOpen((v) => !v)}
      className={cn("ripple-host relative grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground", open && "bg-secondary text-foreground", className)}
    >
      <BellShake shake={shake}><Bell className="h-[18px] w-[18px]" aria-hidden="true" /></BellShake>
      {unread > 0 && (
        <span aria-hidden="true" className="absolute right-1.5 top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[10.5px] font-bold leading-none text-destructive-foreground">
          <BadgeCount value={unread > 9 ? "9+" : unread} />
        </span>
      )}
    </button>
  );
  const tools = (
    <>
      {unread > 0 && (
        <button type="button" onClick={() => act("PATCH", "all")} className={cn("h-11 shrink-0 whitespace-nowrap rounded-full px-2.5 font-medium", glass ? "text-[14px] text-foreground/80 active:bg-foreground/[0.09]" : "text-[13px] text-muted-foreground hover:bg-secondary hover:text-foreground")}>
          <span className="max-[359px]:hidden">Mark all read</span><span className="hidden max-[359px]:inline">Read all</span>
        </button>
      )}
      <Link href="/settings/notifications" aria-label="Notification settings" title="Settings" onClick={() => setOpen(false)} className={glass ? "mtop-btn" : "grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground"}>
        <Settings2 className="h-4 w-4" aria-hidden="true" />
      </Link>
    </>
  );
  const list = (
    <>
      {items === null ? (
        <p className={cn("p-4", glass ? "text-[16px] text-foreground/70" : "text-sm text-muted-foreground")}>Loading</p>
      ) : (
        <NoticeGroups
          glass={glass}
          items={seen}
          onRead={read}
          onClear={mine ? clear : undefined}
          onOpen={() => setOpen(false)}
          empty={<p className={cn("p-4 leading-relaxed", glass ? "text-[16px] text-foreground/70" : "text-sm text-muted-foreground")}>{tab === "all" ? "Nothing needs you right now. Milestones, problems and replies show up here first." : "Nothing here right now."}</p>}
        />
      )}
      {items !== null && items.length > 0 && (
        <Link href="/settings/notifications#nf-history" onClick={() => setOpen(false)} className={cn("mt-1 flex items-center justify-center rounded-2xl font-medium", glass ? "h-12 text-[15px] text-foreground/80 active:bg-foreground/[0.09]" : "mx-1.5 h-11 text-[13px] text-muted-foreground hover:bg-secondary hover:text-foreground")}>
          See everything
        </Link>
      )}
    </>
  );
  return (
    <>
      {wrap ? wrap(trigger) : trigger}
      {glass && (
        <GlassScreen
          open={open}
          onClose={close}
          id={`${id}-panel`}
          title="Notifications"
          closeLabel="Close notifications"
          panel={panel}
          returnFocus={btn}
          head={{ actions: tools, below: <NoticeFilters tab={tab} onTab={setTab} className="shrink-0 px-3 pb-1" /> }}
        >
          {list}
        </GlassScreen>
      )}
      {shown &&
        createPortal(
          <div
            ref={panel}
            id={`${id}-panel`}
            role="dialog"
            aria-labelledby={`${id}-h`}
            tabIndex={-1}
            style={pos}
            data-lenis-prevent
            className="notice-panel glass-strong fixed z-[70] flex max-h-[min(520px,calc(100dvh-24px))] flex-col overflow-hidden rounded-[24px] shadow-2xl outline-none"
          >
            <div className="flex items-center justify-between gap-1 pl-4 pr-2 pt-2">
              <h2 id={`${id}-h`} className="min-w-0 truncate text-[16px] font-semibold tracking-tight">Notifications</h2>
              <div className="flex shrink-0 items-center">
                {tools}
                <button type="button" aria-label="Close notifications" onClick={() => { setOpen(false); btn.current?.focus(); }} className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground">
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <NoticeFilters tab={tab} onTab={setTab} className="shrink-0 border-b border-border/60 px-2 pb-1" />
            <div className="min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-1.5 pb-2 [scrollbar-color:hsl(var(--foreground)/0.3)_transparent] [scrollbar-width:thin]">
              {list}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
