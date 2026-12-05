"use client";
import { fmtHandle } from "@/lib/handle";
import { useCallback, useEffect, useMemo, useState } from "react";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { ArrowDownRight, ArrowRight, ArrowUpRight, CircleAlert, Link2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { api } from "@/lib/client/api";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { cn } from "@/lib/utils";
import { freshness } from "@/lib/analytics/core";
import type { Headline } from "@/lib/live/types";
import type { AccountCard, AccountsAnswer } from "@/lib/analytics/cards";
import { AnimatedNumber } from "@/components/shared/AnimatedNumber";
import type { NumberFormat, NumberTier } from "@/lib/motion/numbers";
import { canConnect, cardStats, connectHref, dashboardHref, hasNumber, missingNote, okDash, slotNote, splitTiles, windowNote, type LiveTile } from "./live-cards";

const dur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s` : `${s.toFixed(s < 10 ? 1 : 0)}s`);
const formatOfHeadline = (h: Headline): NumberFormat => (h.format === "duration" ? dur : h.format === "pct" ? "pct" : "compact");
/** R1383: the id is the tile's (one per account), so two accounts on one platform never share a remembered count. */
const Num = ({ at, h, tier }: { at: string; h: Headline; tier?: NumberTier }) => (
  <AnimatedNumber value={h.value} format={formatOfHeadline(h)} tier={tier} id={`strip:${at}:${h.key}`} />
);
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const brand = (p: Platform) => `hsl(var(${PLATFORM_META[p].colorVar}))`;

/**
 * 1140: one card per ACCOUNT, so a second Instagram profile is never hidden behind the first; each says when
 * Outlly last synced it, offers a refresh, and Reconnect when the platform stopped answering. R1383: it sits
 * under "By account" near the top of Analytics, as compact cards of one shape: connected accounts first,
 * platforms with nothing linked after them as smaller dashed cards. With an account picked in "By account"
 * (focus), only that account's card shows, like every other number on the page.
 */
export function LiveStrip({ connected, focus = null, focusPlatform = null }: { connected: Partial<Record<Platform, boolean>>; focus?: string | null; focusPlatform?: Platform | null }) {
  const [cards, setCards] = useState<AccountCard[] | null>(null);
  const [slots, setSlots] = useState<AccountsAnswer["slots"]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const live = useLivePlatforms();

  const loadAll = useCallback(async () => {
    setFailed(false);
    try {
      const r = await api<AccountsAnswer>("/api/analytics/accounts");
      setCards(r.accounts);
      setSlots(r.slots);
    } catch {
      setCards([]);
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  /** Refresh one account from its platform, not the whole page. */
  const refresh = useCallback(async (id: string) => {
    setBusy(id);
    try {
      const r = await api<{ accounts: AccountCard[] }>(`/api/analytics/accounts?account=${encodeURIComponent(id)}&fresh=1`);
      const one = r.accounts[0];
      if (one) setCards((xs) => (xs ?? []).map((c) => (c.accountId === one.accountId ? one : c)));
    } catch {
      /* the card keeps the numbers it had; the error is on the platform's side */
    } finally {
      setBusy(null);
    }
  }, []);

  /* Order from what is connected, never from what has loaded, so cards never jump. */
  const { on, off } = useMemo(() => splitTiles({ cards, slots, live, connected, focus, focusPlatform }), [cards, slots, live, connected, focus, focusPlatform]);
  const anyConnected = Object.values(connected).some(Boolean);
  if (!on.length && !off.length && !failed) return null;

  const showing = focus && on.length === 1 && on[0].card ? on[0].card : null;
  const desc = failed
    ? null
    : showing
      ? `Showing ${fmtHandle(showing.username)} only. Pick All accounts above for every account.`
      : on.length
        ? "Straight from each platform. Open an account for its full dashboard."
        : null;
  return (
    <section aria-labelledby="live-strip" className="ai-type glass mt-3 rounded-[28px] p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="live-strip" className="flex items-center gap-2 text-lg font-semibold">
          {on.some((t) => t.card) && <span className="live-dot" aria-hidden="true" />}
          Live from your accounts
        </h2>
        {desc && <p className="text-sm text-muted-foreground">{desc}</p>}
      </div>
      {failed ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <span className="flex items-center gap-2">
            <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /> Couldn&apos;t load your accounts right now.
          </span>
          <button type="button" onClick={() => void loadAll()} className={cn("inline-flex h-9 touch:h-11 items-center rounded-full px-3 font-medium text-foreground hairline hover:bg-secondary/70", ring)}>
            Try again
          </button>
        </div>
      ) : !on.length && !anyConnected ? (
        <ConnectNudge platforms={off.map((t) => t.platform)} />
      ) : (
        <>
          {on.length > 0 && (
            <ul aria-label="Connected accounts" className="grid grid-cols-1 gap-3 min-[460px]:grid-cols-2 lg:grid-cols-3">
              {on.map((t) => (
                <li key={t.key} className="min-w-0">
                  <Connected t={t} busy={busy === t.card?.accountId} onRefresh={refresh} />
                </li>
              ))}
            </ul>
          )}
          {off.length > 0 && (
            <ul aria-label="Platforms to connect" className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4", on.length > 0 && "mt-3")}>
              {off.map((t) => (
                <li key={t.key} className="min-w-0">
                  <Disconnected t={t} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** Nothing connected: one clear ask instead of a row of identical empty cards. */
function ConnectNudge({ platforms }: { platforms: Platform[] }) {
  const names = platforms.map((p) => PLATFORM_META[p].name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
      <span className="flex shrink-0 -space-x-2" aria-hidden="true">
        {platforms.map((p) => (
          <PlatformOrb key={p} platform={p} size={36} ring />
        ))}
      </span>
      <p className="min-w-0 flex-1 text-[15px] leading-relaxed text-muted-foreground">
        <span className="block font-semibold text-foreground">See live followers and views here.</span>
        Link {list} and their own numbers show up next to what you publish through Outlly.
      </p>
      <Button asChild variant="lime" className="shrink-0">
        <Link href="/accounts">
          <Link2 className="h-4 w-4" aria-hidden="true" /> Connect accounts
        </Link>
      </Button>
    </div>
  );
}

function Delta({ v, days }: { v: number | null | undefined; days: number }) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const up = v >= 0, Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("hidden shrink-0 items-center gap-0.5 rounded-full px-1.5 py-px text-[12px] font-semibold tabular sm:inline-flex", up ? "bg-lime/25 text-lime-ink" : "bg-destructive/10 text-destructive")}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {up ? "+" : "−"}{Math.abs(v).toFixed(Math.abs(v) < 10 ? 1 : 0)}%
      <span className="sr-only"> vs the previous {days} days</span>
    </span>
  );
}

/** One label and value row; a number the platform does not give reads "Not available", never 0. */
function Row({ at, h, days }: { at: string; h: Headline; days: number }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{h.label}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        {hasNumber(h) ? (
          <>
            <span className="font-semibold"><Num at={at} h={h} /></span>
            <Delta v={h.delta} days={days} />
          </>
        ) : (
          <span className="max-w-[9rem] truncate text-xs text-muted-foreground">{missingNote(h)}</span>
        )}
      </span>
    </div>
  );
}

/**
 * A connected account, top to bottom: logo, handle and platform (opens its dashboard); the follower or
 * subscriber count; views and reach for the platform's recent window; then sync status and the actions.
 */
function Connected({ t, busy, onRefresh }: { t: LiveTile; busy: boolean; onRefresh: (id: string) => void }) {
  const p = t.platform, name = PLATFORM_META[p].name;
  const ok = okDash(t);
  const stats = ok ? cardStats(ok) : null;
  const lead = stats?.followers;
  return (
    <div className="relative flex h-full flex-col overflow-hidden rounded-[20px] bg-background/60 p-3.5 hairline sm:p-4">
      <span className="absolute inset-x-0 top-0 h-[3px] opacity-80" style={{ background: brand(p) }} aria-hidden="true" />
      <Link href={dashboardHref(t)} className={cn("group -m-1.5 flex flex-1 flex-col rounded-[14px] p-1.5 transition-colors duration-150 [@media(hover:hover)]:hover:bg-secondary/50 motion-reduce:transition-none", ring)}>
        <div className="flex min-w-0 items-center gap-2.5">
          <PlatformOrb platform={p} size={28} />
          <span className="min-w-0 flex-1 leading-tight">
            {t.card ? (
              <span className="block truncate text-[15px] font-semibold">{fmtHandle(t.card.username)}</span>
            ) : (
              <span className="block h-4 w-24 max-w-full animate-pulse rounded bg-secondary motion-reduce:animate-none" aria-hidden="true" />
            )}
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">{name}</span>
          </span>
          <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" aria-hidden="true" />
          <span className="sr-only">, open the {name} dashboard</span>
        </div>
        {!t.card ? (
          <div className="mt-4 flex flex-col gap-2">
            <span className="sr-only">Loading</span>
            <span className="h-7 w-20 animate-pulse rounded-lg bg-secondary motion-reduce:animate-none" aria-hidden="true" />
            <span className="h-4 w-full animate-pulse rounded bg-secondary motion-reduce:animate-none" aria-hidden="true" />
          </div>
        ) : !ok || !stats || !lead ? (
          /* A calm notice, not alarm text: the icon and words carry it, and the card itself is the retry. */
          <div className="mt-4 flex items-start gap-2 text-sm text-muted-foreground">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="line-clamp-3">{!t.card.dash || t.card.dash.status === "error" ? "Couldn't load right now. Open it to try again." : t.card.dash.message ?? "No numbers from this account right now."}</span>
          </div>
        ) : (
          <div className="mt-3">
            <p className="text-2xl font-semibold leading-none tracking-tight">
              {hasNumber(lead) ? <Num at={t.key} h={lead} tier="main" /> : <span className="text-sm font-normal text-muted-foreground">Not available</span>}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{lead.label}</p>
            <div className="mt-3 border-t border-border/60 pt-2.5">
              {windowNote(stats, ok.rangeDays) && <p className="mb-1 truncate text-xs text-muted-foreground">{windowNote(stats, ok.rangeDays)}</p>}
              <div className="space-y-1">
                <Row at={t.key} h={stats.views} days={ok.rangeDays} />
                {stats.reach && <Row at={t.key} h={stats.reach} days={ok.rangeDays} />}
              </div>
            </div>
          </div>
        )}
      </Link>
      {t.card && <Foot card={t.card} platform={p} busy={busy} onRefresh={onRefresh} />}
    </div>
  );
}

/**
 * 1140: when Outlly last synced this account (never a guess: "Not synced yet" until the background job has
 * written something), a refresh for this one account, and Reconnect when the platform has stopped answering.
 * Buttons sit outside the card's link.
 */
function Foot({ card, platform, busy, onRefresh }: { card: AccountCard; platform: Platform; busy: boolean; onRefresh: (id: string) => void }) {
  const d = card.dash;
  const needsReconnect = card.status === "needs_reconnect" || d?.status === "needs_reconnect";
  const name = PLATFORM_META[platform].name;
  const f = freshness(card.lastSyncAt);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
      {/* With Reconnect showing, the sync status takes its own line so a narrow card never squeezes it out. */}
      <span className={cn("flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground", needsReconnect && "basis-full")}>
        {f.stale && <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        <span className="truncate">{f.label}</span>
      </span>
      {needsReconnect && (
        <Button asChild size="sm" variant="lime" className="ml-auto h-9 shrink-0 px-3 touch:h-11">
          <a href={`/api/accounts/${platform}/connect?returnTo=/analytics`}>Reconnect</a>
        </Button>
      )}
      <button
        type="button"
        onClick={() => onRefresh(card.accountId)}
        disabled={busy}
        aria-label={`Refresh ${fmtHandle(card.username)} on ${name}`}
        className={cn("inline-flex h-9 min-w-[44px] touch:h-11 shrink-0 items-center justify-center rounded-full hairline hover:bg-secondary/70 disabled:opacity-60", ring)}
      >
        <RefreshCw className={cn("h-4 w-4", busy && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
      </button>
    </div>
  );
}

/** A platform with nothing linked: smaller, dashed and quiet, so it never competes with a real account. */
function Disconnected({ t }: { t: LiveTile }) {
  const p = t.platform, name = PLATFORM_META[p].name;
  const href = connectHref(p, t.slot);
  const action = "inline-flex h-9 touch:h-11 shrink-0 items-center rounded-full px-3 text-xs font-semibold text-lime-ink hairline hover:bg-secondary/70";
  return (
    <div className="flex h-full flex-wrap items-center gap-x-2.5 gap-y-2 rounded-[16px] border border-dashed border-border p-2.5">
      <span className="flex min-w-[7.5rem] flex-1 items-center gap-2">
        <PlatformOrb platform={p} size={22} />
        <span className="min-w-0 leading-tight">
          <span className="block truncate text-sm font-medium">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">{slotNote(t.slot)}</span>
        </span>
      </span>
      {!canConnect(t.slot) ? null : href.startsWith("/api/") ? (
        <a href={href} className={cn(action, ring)}>
          Connect<span className="sr-only"> {name}</span>
        </a>
      ) : (
        <Link href={href} className={cn(action, ring)}>
          Connect<span className="sr-only"> {name}</span>
        </Link>
      )}
    </div>
  );
}
