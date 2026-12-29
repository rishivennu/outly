"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import { ArrowRight, ArrowUpRight, Check, ChevronDown, CircleAlert, Clock, LoaderCircle, Radio, Unplug } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { fmtHandle } from "@/lib/handle";
import { DEST_LABEL, barView, destNote, destState, fetchSending, liveLabel, notifyOnce, onSendingWake, sendSummary, updatedLabel, type DestState, type LivePost } from "@/lib/client/sending";
import { cn } from "@/lib/utils";
import { pollable } from "@/lib/client/idle";

/**
 * The sending pill (10-16g): a small Live Activity that follows you around the studio while a post sends.
 * "2 of 3 live", the platforms with a status dot each, a tap back to the posting screen.
 * Hidden on the posting screen of the same post, which already says all of this in full.
 *
 * 1139: it also wakes on a push arriving on this device (the service worker messages every open page), when
 * the tab comes back and on focus, and checks again every IDLE_MS while the tab is visible. That is how a post
 * started on the laptop appears on the phone without a reload. Nothing is polled while the tab is hidden.
 *
 * R1487: the Everywhere status bar. The glowing pill became a compact ink bar that sits in the header band (on a phone
 * it takes the top bar's title slot): "Everywhere", what the destinations are doing, their official marks with a
 * status dot each, and "2/2 Live" from the real target rows. Two controls: the left part still opens the posting
 * screen (unchanged), the count opens the details, every destination with its own state (Live, Publishing, Pending,
 * Disconnected, Failed), its account, a link to the live post or a reconnect, and the other posts still sending.
 * Opening the details asks the server again and says so while it does. No outer glow; the only light is the dot.
 * Under 1024px it is rendered into the visible top bar's [data-status-slot] (MobileTopBar, AppNavBar), so it folds
 * away and comes back with the bar and sits under any banner above it; where there is no such bar it floats as before.
 */
type Row = LivePost;
const FAST = 4000;
const SLOW = 10_000;
const IDLE_MS = 90_000; // R1297: 45 s -> 90 s; only for a send started on another device, and only while pollable()
// R1617: the bar is for a send in progress. One that settles while you watch stays 3 s so its result can be read; one
// already finished when this page first hears of it never shows at all.
const SHOW_DONE_MS = 3000;
/** Marks on the bar before the rest fold into "+N" (three fit a phone's title slot). */
const MARKS = 3;

const STATE_ICON: Record<DestState, typeof Check> = { live: Check, publishing: LoaderCircle, pending: Clock, disconnected: Unplug, failed: CircleAlert };

/** The status slot on screen: the phone or app top bar's, else the desktop page column's header row; null if none is. */
function useHeaderSlot(pathname: string | null) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const pick = useCallback(() => setSlot([...document.querySelectorAll<HTMLElement>("[data-status-slot]")].find((el) => el.getClientRects().length > 0) ?? null), []);
  useEffect(() => {
    pick();
    const wide = window.matchMedia("(min-width: 1024px)");
    wide.addEventListener("change", pick);
    const late = window.setTimeout(pick, 400); // a route whose bar mounts after this one renders
    return () => {
      wide.removeEventListener("change", pick);
      window.clearTimeout(late);
    };
  }, [pathname, pick]);
  // A slot that left the page without a route change (its bar re-rendered): on the next render, the one on screen now.
  const gone = !!slot && !slot.isConnected;
  useEffect(() => {
    if (gone) pick();
  }, [gone, pick]);
  return gone ? null : slot;
}

export function SendingPill() {
  const pathname = usePathname();
  const [rows, setRows] = useState<Row[]>([]);
  const [here, setHere] = useState<string | null>(null);
  const [polling, setPolling] = useState(true);
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [missed, setMissed] = useState(false);
  const seen = useRef<Record<string, string>>({}); // post id -> last summary text, to spot a settle
  const doneAt = useRef<Record<string, number>>({});
  const started = useRef(Date.now());
  const pinned = useRef<string | null>(null); // R1487: the post whose details are open stays on screen until they close
  const slot = useHeaderSlot(pathname);

  // Which post is on screen right now (the posting screen reads ?post=).
  useEffect(() => {
    const read = () => setHere(new URLSearchParams(window.location.search).get("post"));
    read();
    const id = setInterval(read, 1000);
    return () => clearInterval(id);
  }, [pathname]);

  useEffect(() => setOpen(false), [pathname]);

  const check = useCallback(async () => {
    if (document.hidden) return;
    try {
      const posts = await fetchSending();
      const now = Date.now();
      for (const p of posts) {
        const s = sendSummary(p.targets);
        const was = seen.current[p.id];
        // Settled while we were watching: tell the browser too, if they opted in.
        if (was !== undefined && !s.active && was !== s.text) {
          doneAt.current[p.id] = now;
          const onIt = new URLSearchParams(window.location.search).get("post") === p.id;
          if (document.hidden || !onIt) notifyOnce(p.id, s.tone === "live" ? "You're live" : "Needs a hand", `"${p.title}": ${s.text}.`, `/create?post=${p.id}`);
        }
        if (!s.active && doneAt.current[p.id] === undefined) doneAt.current[p.id] = was === undefined ? now - SHOW_DONE_MS : now;
        seen.current[p.id] = s.text;
      }
      setRows(posts);
      setMissed(false);
      const anyActive = posts.some((p) => sendSummary(p.targets).active);
      const anyFresh = posts.some((p) => now - (doneAt.current[p.id] ?? 0) < SHOW_DONE_MS);
      setPolling(anyActive || anyFresh);
    } catch {
      /* signed out or offline: try again on the next wake */
      setMissed(true);
    }
  }, []);

  useEffect(() => {
    void check();
    return onSendingWake(() => {
      setPolling(true);
      void check();
    });
  }, [check]);

  // While something is moving, every few seconds. Otherwise a quiet heartbeat, so a send started on another
  // device shows up here even if this one has notifications off.
  useEffect(() => {
    const every = polling ? (Date.now() - started.current > 120_000 ? SLOW : FAST) : IDLE_MS;
    // 1150: the quiet heartbeat waits for someone to be there; a send in progress keeps its fast poll.
    const id = setInterval(() => (polling || pollable()) && void check(), every);
    return () => clearInterval(id);
  }, [polling, check]);

  // Phones: the top bar stays while its open details are (header-scroll.ts keeps a bar with aria-expanded shown); should it
  // fold anyway, the details close with it instead of following it off the screen.
  useEffect(() => {
    const top = open ? slot?.closest<HTMLElement>("[data-mtop]") : null;
    if (!top) return;
    const mo = new MutationObserver(() => top.hasAttribute("data-folded") && setOpen(false));
    mo.observe(top, { attributes: true, attributeFilter: ["data-folded"] });
    return () => mo.disconnect();
  }, [open, slot]);

  const now = Date.now();
  // R1487: a post with no destinations has nothing to count or list.
  const show = rows.filter((p) => p.targets.length > 0 && p.id !== here && (sendSummary(p.targets).active || now - (doneAt.current[p.id] ?? 0) < SHOW_DONE_MS || (open && p.id === pinned.current)));
  // The post the details were open on left the list (the server let it go, or this is now its posting screen): they
  // close, so the next bar starts closed and opening it checks again, instead of showing up open on another post.
  const stale = open && !show.some((x) => x.id === pinned.current);
  useEffect(() => {
    if (stale) setOpen(false);
  }, [stale]);
  const p = show.find((x) => open && x.id === pinned.current) ?? show[0];
  if (!p) return null;
  const s = sendSummary(p.targets);
  const v = barView(p.targets, p.status);
  const more = show.length - 1;
  const others = show.filter((x) => x.id !== p.id);
  const href = `/create?post=${p.id}`;
  const marks = p.targets.filter((t) => isPlatform(t.platform));
  const seenAt = updatedLabel(p.updatedAt);

  const toggle = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    pinned.current = p.id;
    // Opening the details asks again, so what they list is current, and they say so while they wait.
    setChecking(true);
    void check().finally(() => setChecking(false));
  };

  const bar = (
    <>
      <Popover.Root open={open && !stale} onOpenChange={toggle}>
        <Popover.Anchor asChild>
          <div className={cn("sp-bar pointer-events-auto", `sp-${s.tone}`)} data-testid="sending-pill" data-tone={s.tone}>
            <Link
              href={href}
              className="sp-seg sp-go"
              aria-label={`${p.title}: ${p.targets.map((t) => `${isPlatform(t.platform) ? PLATFORM_META[t.platform].name : t.platform} ${liveLabel(t, p.status)}`).join(", ")}. Open the posting screen.`}
            >
              <span className="sp-ic" aria-hidden="true">
                <Radio className="h-4 w-4" strokeWidth={2} />
              </span>
              <span className="sp-text" aria-hidden="true">
                <span className="sp-name">Everywhere</span>
                <span className="sp-sub">{v.sub}</span>
              </span>
              <span className="sp-orbs" aria-hidden="true">
                {marks.slice(0, MARKS).map((t) =>
                  isPlatform(t.platform) ? (
                    <span key={t.id} className="sp-orb">
                      <PlatformOrb platform={t.platform} size={20} ring surface="dark" />
                      <span className={cn("sp-st", `sp-st-${destState(t, p.status)}`)} />
                    </span>
                  ) : null,
                )}
                {/* Narrow phones keep one mark and count the rest; the second count only shows there (globals.css). */}
                {marks.length > MARKS && <span className="sp-orb-more sp-om-wide">+{marks.length - MARKS}</span>}
                {marks.length > 1 && <span className="sp-orb-more sp-om-narrow">+{marks.length - 1}</span>}
              </span>
            </Link>
            <Popover.Trigger asChild>
              <button type="button" className={cn("sp-seg sp-open", `sp-t-${v.dot}`)} aria-label={`Destination statuses: ${v.live} of ${v.total} live${more > 0 ? `, ${more} more ${more === 1 ? "post" : "posts"} sending` : ""}`}>
                <span className="sp-count" aria-hidden="true">
                  <span className={cn("sp-dot", s.active && "sp-dot-pulse")} />
                  <span>
                    <span className="tabular-nums">{v.count}</span> Live
                  </span>
                </span>
                {more > 0 && <span className="sp-more" aria-hidden="true">+{more} more</span>}
                <ChevronDown className="sp-chev h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </Popover.Trigger>
          </div>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content side="bottom" align="center" sideOffset={8} collisionPadding={12} className="sp-pop" aria-label="Everywhere: where this post is going">
            <div className="sp-pop-head">
              <div className="min-w-0">
                <p className="sp-pop-eyebrow">Everywhere</p>
                <p className="sp-pop-title" title={p.title}>{p.title}</p>
              </div>
              <span className={cn("sp-count sp-count-lg", `sp-t-${v.dot}`)}>
                <span className={cn("sp-dot", s.active && "sp-dot-pulse")} aria-hidden="true" />
                <span>
                  <span className="tabular-nums">{v.count}</span> Live
                </span>
              </span>
            </div>
            <p className="sp-pop-sum">{s.text}.</p>
            <p className="sp-pop-meta" role="status" aria-live="polite">
              {checking ? (
                <>
                  <LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" /> Checking each destination
                </>
              ) : missed ? (
                "Couldn't check just now. This is the last update."
              ) : (
                (seenAt ?? "")
              )}
            </p>
            <ul className="sp-list" aria-label="Destinations" aria-busy={checking || undefined}>
              {p.targets.map((t) => {
                const st = destState(t, p.status);
                const pl = isPlatform(t.platform) ? t.platform : null;
                const name = pl ? PLATFORM_META[pl].name : t.platform;
                const who = t.account ? fmtHandle(t.account.username) || t.account.name : null;
                // With a Reconnect link on the row, "Reconnect to send" would say it twice.
                const note = st === "disconnected" && pl ? null : destNote(t, p.status);
                const Icon = STATE_ICON[st];
                return (
                  <li key={t.id} className="sp-row" data-state={st}>
                    {pl ? <PlatformOrb platform={pl} size={28} surface="dark" /> : <span className="sp-row-blank" aria-hidden="true" />}
                    <span className="min-w-0 flex-1">
                      <span className="sp-row-name">
                        <span className="truncate">{name}</span>
                        {t.practice && <span className="sp-tag">Practice</span>}
                      </span>
                      {who && <span className="sp-row-sub">{who}</span>}
                      {note && <span className="sp-row-note">{note}</span>}
                    </span>
                    <span className={cn("sp-badge", `sp-b-${st}`)}>
                      <Icon className={cn("h-3.5 w-3.5", st === "publishing" && "motion-safe:animate-spin")} aria-hidden="true" />
                      <span className="sp-badge-text">{DEST_LABEL[st]}</span>
                    </span>
                    {st === "live" && t.url && (
                      <a href={t.url} target="_blank" rel="noopener noreferrer" className="sp-row-act" aria-label={`See it on ${name} (opens in a new tab)`}>
                        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                      </a>
                    )}
                    {st === "disconnected" && pl && (
                      <a href={`/api/accounts/${pl}/connect?returnTo=${encodeURIComponent(href)}`} className="sp-row-link">
                        Reconnect<span className="sr-only"> {name}</span>
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
            {others.length > 0 && (
              <div className="sp-also">
                <p className="sp-pop-eyebrow">Also sending</p>
                <ul>
                  {others.map((o) => {
                    const ov = barView(o.targets, o.status);
                    const oText = sendSummary(o.targets).text;
                    return (
                      <li key={o.id}>
                        <Link href={`/create?post=${o.id}`} onClick={() => setOpen(false)} className="sp-also-row">
                          <span className="min-w-0 flex-1 truncate">{o.title}</span>
                          <span className="sr-only">: {oText}</span>
                          <span className={cn("sp-count", `sp-t-${ov.dot}`)} aria-hidden="true">
                            <span className="sp-dot" aria-hidden="true" />
                            <span>
                              <span className="tabular-nums">{ov.count}</span> Live
                            </span>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <Link href={href} onClick={() => setOpen(false)} className="sp-pop-go">
              Open posting screen <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <span className="sr-only" aria-live="polite">
        {s.text}
        {more > 0 && ` +${more} more`}
      </span>
    </>
  );
  if (slot) return createPortal(bar, slot);
  return <div className="sp-wrap pointer-events-none fixed inset-x-0 z-40 flex justify-center">{bar}</div>;
}
