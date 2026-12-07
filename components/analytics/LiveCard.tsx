"use client";
import { useEffect, useRef } from "react";
import { fmtHandle } from "@/lib/handle";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { ArrowDownRight, ArrowRight, ArrowUpRight, CircleAlert, RefreshCw } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { freshness } from "@/lib/analytics/core";
import type { Headline } from "@/lib/live/types";
import { AnimatedNumber } from "@/components/shared/AnimatedNumber";
import type { NumberFormat, NumberTier } from "@/lib/motion/numbers";
import { loadGsap } from "@/lib/motion/gsap-lazy";
import { cardName, cardSlots, dashboardHref, hasNumber, metricLabel, missingNote, needsReconnect, okDash, type LiveTile } from "./live-cards";

const dur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s` : `${s.toFixed(s < 10 ? 1 : 0)}s`);
const formatOfHeadline = (h: Headline): NumberFormat => (h.format === "duration" ? dur : h.format === "pct" ? "pct" : "compact");
/** R1383: the id is the tile's (one per account), so two accounts on one platform never share a remembered count. */
const Num = ({ at, h, tier }: { at: string; h: Headline; tier?: NumberTier }) => (
  <AnimatedNumber value={h.value} format={formatOfHeadline(h)} tier={tier} id={`strip:${at}:${h.key}`} />
);
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const bar = "block animate-pulse rounded-md bg-secondary motion-reduce:animate-none";

/**
 * R1403: the one "Live from your accounts" card. Every tile in the grid is this shell (connected, loading, error;
 * a platform with nothing linked is a LivePill under the grid), so all of them share one size and one structure: header, lead number, two secondary places, and
 * the footer at the bottom. The data decides what fills a place, never how big the card is (lv-card in globals.css).
 */
export function LiveCard({ t, busy, onRefresh }: { t: LiveTile; busy: boolean; onRefresh: (id: string) => void }) {
  const p = t.platform;
  const self = useRef<HTMLDivElement>(null);
  const dash = t.card?.dash;
  const seen = useRef(dash);
  /* New numbers after a refresh: one 180ms opacity dip on the card (no layout move) while the numbers roll. */
  useEffect(() => {
    if (seen.current === dash) return;
    const first = seen.current === undefined;
    seen.current = dash;
    const el = self.current;
    if (first || !el) return;
    let tl: { kill: () => void } | null = null, gone = false;
    void loadGsap()
      .then((gsap) => {
        if (gone) return;
        tl = gsap.timeline({ onComplete: () => gsap.set(el, { clearProps: "opacity" }) }).to(el, { opacity: 0.85, duration: 0.09, ease: "sine.out" }).to(el, { opacity: 1, duration: 0.09, ease: "sine.in" });
      })
      .catch(() => {});
    return () => { gone = true; tl?.kill(); el.style.removeProperty("opacity"); };
  }, [dash]);
  return (
    <div ref={self} className="lv-card glass group relative h-full overflow-hidden rounded-[22px]" data-p={p} style={{ ["--lv-c" as string]: `var(${PLATFORM_META[p].colorVar})` }}>
      <span className="lv-halo" aria-hidden="true" />
      <div className="lv-in relative flex h-full flex-col">{t.card ? <Connected t={t} busy={busy} onRefresh={onRefresh} /> : <Waiting t={t} />}</div>
    </div>
  );
}

function Head({ t, sub, arrow }: { t: LiveTile; sub: React.ReactNode; arrow?: boolean }) {
  return (
    <span className="lv-head flex h-10 min-w-0 items-center">
      <span className="lv-logo shrink-0" aria-hidden="true">
        <PlatformOrb platform={t.platform} size={28} className="!h-full !w-full" />
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[15px] font-medium leading-5">{PLATFORM_META[t.platform].name}</span>
        <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">{sub}</span>
      </span>
      {arrow && <ArrowRight className="lv-arrow shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" aria-hidden="true" />}
    </span>
  );
}

function Delta({ v, days }: { v: number | null | undefined; days: number }) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const up = v >= 0, Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("lv-delta inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[12px] font-semibold tabular", up ? "bg-lime/25 text-lime-ink" : "bg-destructive/10 text-destructive")}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {up ? "+" : "−"}{Math.abs(v).toFixed(Math.abs(v) < 10 ? 1 : 0)}%
      <span className="sr-only"> vs the previous {days} days</span>
    </span>
  );
}

/** A connected account: the whole card above the footer opens its dashboard (the link's ::after covers it). */
function Connected({ t, busy, onRefresh }: { t: LiveTile; busy: boolean; onRefresh: (id: string) => void }) {
  const card = t.card!, name = PLATFORM_META[t.platform].name, handle = fmtHandle(card.username);
  const ok = okDash(t);
  const slots = ok ? cardSlots(ok) : null;
  const shown = slots && (hasNumber(slots.lead) || slots.extra.some(hasNumber)) ? slots : null;
  const d = card.dash;
  return (
    <>
      <Link href={dashboardHref(t)} aria-label={cardName(name, handle)} className="lv-link rounded-xl touch:block touch:min-h-11">
        <Head t={t} sub={handle} arrow />
      </Link>
      {shown ? (
        <>
          <span className="mt-2.5 block">
            <span className="flex h-9 min-w-0 items-center gap-1.5">
              {hasNumber(shown.lead) ? (
                <span className="min-w-0 truncate text-[30px] font-semibold leading-9 tracking-tight tabular"><Num at={t.key} h={shown.lead} tier="main" /></span>
              ) : (
                <span className="truncate text-[13px] text-muted-foreground">{missingNote(shown.lead)}</span>
              )}
              {hasNumber(shown.lead) && <Delta v={shown.lead.delta} days={ok!.rangeDays} />}
            </span>
            <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">{metricLabel(shown.lead, ok!.rangeDays)}</span>
          </span>
          <span className="lv-extra mt-2.5 grid grid-cols-2 gap-3">
            {shown.extra.map((h, i) =>
              h ? (
                <span key={h.key} className="min-w-0">
                  <span className="flex h-[22px] items-center">
                    {hasNumber(h) ? (
                      <span className="truncate text-[17px] font-semibold leading-[22px] tracking-tight tabular"><Num at={t.key} h={h} /></span>
                    ) : (
                      <span className="truncate text-[12px] text-muted-foreground">{missingNote(h)}</span>
                    )}
                  </span>
                  <span className="lv-label line-clamp-2 block text-[12px] leading-[15px] text-muted-foreground">{metricLabel(h, ok!.rangeDays)}</span>
                </span>
              ) : (
                <span key={`blank${i}`} aria-hidden="true" />
              ),
            )}
          </span>
        </>
      ) : (
        /* A calm notice, not alarm text: the icon and words carry it, and the card itself is the retry. */
        <span className="mt-2.5 flex items-start gap-2 text-[13px] leading-[18px] text-muted-foreground">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="line-clamp-2">{needsReconnect(card) ? "Sign in again to see its numbers." : !d || d.status === "error" ? "Couldn't load right now. Open it to try again." : d.message ?? "No numbers from this account right now."}</span>
        </span>
      )}
      <Foot t={t} busy={busy} onRefresh={onRefresh} />
    </>
  );
}

/**
 * When Outlly last synced the account (never a guess: "Not synced yet" until the background job has written
 * something) and a refresh for this one account. Reconnect takes the sync text's place when the platform stopped
 * answering. Sits above the card's link, so its buttons get their own taps.
 */
function Foot({ t, busy, onRefresh }: { t: LiveTile; busy: boolean; onRefresh: (id: string) => void }) {
  const card = t.card!, name = PLATFORM_META[t.platform].name;
  const f = freshness(card.lastSyncAt);
  return (
    <div className="lv-foot relative z-[1] mt-auto flex items-center gap-2 border-t border-border/60 pt-2">
      {needsReconnect(card) ? (
        <a href={`/api/accounts/${t.platform}/connect?returnTo=/analytics`} className={cn("lv-reconnect inline-flex h-11 min-w-0 items-center", ring, "rounded-full")}>
          <span className="lime-bg inline-flex h-8 items-center rounded-full px-3 text-[13px] font-semibold">Reconnect<span className="sr-only"> {name}</span></span>
        </a>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-muted-foreground">
          {f.stale && <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          <span className="line-clamp-2 leading-[15px]">{f.label}</span>
        </span>
      )}
      <button
        type="button"
        onClick={() => onRefresh(card.accountId)}
        disabled={busy}
        aria-label={`Refresh ${fmtHandle(card.username)} on ${name}`}
        className={cn("ml-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hairline hover:bg-secondary/70 disabled:opacity-60", ring)}
      >
        <RefreshCw className={cn("h-4 w-4", busy && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
      </button>
    </div>
  );
}

/** A connected platform whose numbers are on their way: the same places, as skeleton bars. */
function Waiting({ t }: { t: LiveTile }) {
  return (
    <>
      <span className="sr-only">Loading {PLATFORM_META[t.platform].name}</span>
      <span aria-hidden="true" className="contents">
        <Head t={t} sub={<span className={cn(bar, "mt-1 h-3 w-16")} />} />
        <span className="mt-2.5 block">
          <span className="flex h-9 items-center"><span className={cn(bar, "h-7 w-20")} /></span>
          <span className="flex h-[18px] items-center"><span className={cn(bar, "h-3 w-16")} /></span>
        </span>
        <span className="mt-2.5 grid grid-cols-2 gap-3">
          {[0, 1].map((i) => (
            <span key={i} className="block h-[52px] pt-1"><span className={cn(bar, "h-4 w-10")} /><span className={cn(bar, "mt-2 h-3 w-14")} /></span>
          ))}
        </span>
        <span className="mt-auto flex items-center gap-2 border-t border-border/60 pt-2">
          <span className={cn(bar, "h-3 w-20 flex-1")} />
          <span className="block h-11 w-11 shrink-0 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" />
        </span>
      </span>
    </>
  );
}
