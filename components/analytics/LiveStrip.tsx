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
import type { Headline, Series } from "@/lib/live/types";
import type { AccountCard, AccountsAnswer } from "@/lib/analytics/cards";
import { AnimatedNumber } from "@/components/shared/AnimatedNumber";
import type { NumberFormat, NumberTier } from "@/lib/motion/numbers";
import { bentoSpans, canConnect, cardNumbers, connectHref, connectLine, dashboardHref, hasNumber, loneOnPhone, metricLabel, missingNote, okDash, pillOnPhone, splitTiles, trendFor, type LiveTile } from "./live-cards";

const dur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s` : `${s.toFixed(s < 10 ? 1 : 0)}s`);
const formatOfHeadline = (h: Headline): NumberFormat => (h.format === "duration" ? dur : h.format === "pct" ? "pct" : "compact");
/** R1383: the id is the tile's (one per account), so two accounts on one platform never share a remembered count. */
const Num = ({ at, h, tier }: { at: string; h: Headline; tier?: NumberTier }) => (
  <AnimatedNumber value={h.value} format={formatOfHeadline(h)} tier={tier} id={`strip:${at}:${h.key}`} />
);
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const CARD = "glass group relative flex h-full flex-col overflow-hidden rounded-[24px] transition-transform duration-300 ease-out [@media(hover:hover)]:hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:[@media(hover:hover)]:hover:translate-y-0";
/** A number the platform does not give: its own note when it has one (YouTube's all-time views), else "Not available", never 0. */
const NA = ({ h }: { h: Headline }) => <span className="text-sm font-normal text-muted-foreground">{missingNote(h)}</span>;

/**
 * "Your accounts right now" (1140, the bento restored in R1390): one card per ACCOUNT, so a second Instagram profile
 * is never hidden behind the first. The first account is the feature card (follower count, its change, a trend line
 * and up to three more numbers); the next four sit beside it as a 2x2 of compact cards; platforms with nothing linked
 * follow as cards of the same family with a Connect action, the last row stretched (lv-grid in globals.css).
 * Each account card says when Outlly last synced it, offers a refresh, and Reconnect when the platform stopped
 * answering. With an account picked in "By account" (focus), only that account's card shows, full width.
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

  /* Order from what is connected, never from what has loaded, so the feature card never jumps. */
  const { on, off } = useMemo(() => splitTiles({ cards, slots, live, connected, focus, focusPlatform }), [cards, slots, live, connected, focus, focusPlatform]);
  const anyConnected = Object.values(connected).some(Boolean);
  if (!on.length && !off.length && !failed) return null;

  const tiles = [...on, ...off];
  const spans = bentoSpans(tiles.length - 1);
  const loading = cards === null;
  const nudge = !failed && !on.length && !anyConnected;
  const showing = focus && on.length === 1 && on[0].card ? on[0].card : null;
  const desc = failed || nudge
    ? null
    : showing
      ? `Showing ${fmtHandle(showing.username)} only. Pick All accounts above for every account.`
      : "Followers and views straight from each platform, one card per account. Open one for its full dashboard.";
  return (
    <section aria-labelledby="live-strip" className="ai-type lv-wrap mb-6 mt-8">
      <div className="min-w-0 max-w-2xl">
        <p className="ai-kicker flex items-center gap-2 text-sm font-semibold">
          {on.some((t) => t.card) && <span className="live-dot" aria-hidden="true" />}
          Live from your accounts
        </p>
        <h2 id="live-strip" className="mt-1 text-[clamp(1.4rem,2.2vw,1.75rem)] font-semibold leading-tight tracking-tight">
          {nudge ? "Connect your accounts" : "Your accounts right now"}
        </h2>
        {desc && <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{desc}</p>}
      </div>
      {failed ? (
        <div className="glass mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[24px] p-5 text-sm text-muted-foreground">
          <span className="flex items-center gap-2">
            <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /> Couldn&apos;t load your accounts right now.
          </span>
          <button type="button" onClick={() => void loadAll()} className={cn("inline-flex h-9 touch:h-11 items-center rounded-full px-3 font-medium text-foreground hairline hover:bg-secondary/70", ring)}>
            Try again
          </button>
        </div>
      ) : nudge ? (
        <ConnectNudge platforms={off.map((t) => t.platform)} />
      ) : (
        <ul aria-label="Your accounts" className="lv-grid mt-5">
          {tiles.map((t, i) => {
            const at = i === 0 ? null : spans[i - 1];
            const pill = pillOnPhone(t, i);
            const small = <Small t={t} loading={loading} busy={busy === t.card?.accountId} onRefresh={refresh} />;
            return (
              <li key={t.key} className={cn("lv-tile", i === 0 && "lv-lead")} data-solo={i === 0 && tiles.length === 1 ? "" : undefined} data-span={at?.span} data-tall={at?.tall ? "" : undefined} data-wide={at?.wide ? "" : undefined} data-slot={pill ? "" : undefined} data-lone={loneOnPhone(i, on.length) ? "" : undefined}>
                {i === 0 ? (
                  <Feature t={t} loading={loading} busy={busy === t.card?.accountId} onRefresh={refresh} />
                ) : pill ? (
                  <>
                    {/* The card on a wider section, the pill on a phone; the hidden one is display: none, so out of the tab order. */}
                    <div className="lv-card-form h-full">{small}</div>
                    <SlotPill t={t} loading={loading} />
                  </>
                ) : (
                  small
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Nothing connected: one clear ask instead of a row of identical empty cards. */
function ConnectNudge({ platforms }: { platforms: Platform[] }) {
  const names = platforms.map((p) => PLATFORM_META[p].name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
  return (
    <div className="glass mt-5 flex flex-col gap-5 rounded-[24px] p-5 sm:flex-row sm:items-center sm:p-6">
      <span className="flex shrink-0 -space-x-2" aria-hidden="true">
        {platforms.map((p) => (
          <PlatformOrb key={p} platform={p} size={40} ring />
        ))}
      </span>
      <p className="min-w-0 flex-1 text-[15px] leading-relaxed text-muted-foreground">
        <span className="block font-semibold text-foreground">See live followers and views here.</span>
        Link {list} and their own numbers show up next to what you publish through Outlly.
      </p>
      <Button asChild variant="lime" size="lg" className="shrink-0">
        <Link href="/accounts">
          <Link2 className="h-5 w-5" aria-hidden="true" /> Connect accounts
        </Link>
      </Button>
    </div>
  );
}

/** The platform's colour as a soft glow in the top right corner (a radial gradient, no blur filter to paint). */
function Halo({ p, big, at }: { p: Platform; big?: boolean; at?: string }) {
  return (
    <span
      className={cn("lv-halo", at ?? (big ? "lv-halo-big -right-24 -top-28 h-80 w-80" : "-right-16 -top-20 h-52 w-52"))}
      style={{ ["--lv-c" as string]: `var(${PLATFORM_META[p].colorVar})` }}
      aria-hidden="true"
    />
  );
}

/** Logo, platform name and handle; the arrow says the card opens that account's dashboard. */
function Top({ t, big }: { t: LiveTile; big?: boolean }) {
  const p = t.platform, name = PLATFORM_META[p].name;
  return (
    <span className="relative flex min-w-0 items-center gap-2.5">
      <PlatformOrb platform={p} size={big ? 34 : 26} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[15px] font-medium">{name}</span>
        {t.card && <span className="mt-0.5 block truncate text-sm text-muted-foreground">{fmtHandle(t.card.username)}</span>}
      </span>
      <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" aria-hidden="true" />
      <span className="sr-only">, open the {name} dashboard</span>
    </span>
  );
}

/** Loading (a "wait:" place held for a connected platform), nothing linked, or an account that gave no numbers. */
function State({ t, big }: { t: LiveTile; big?: boolean }) {
  if (t.key.startsWith("wait:"))
    return (
      <span className={cn("relative mt-auto flex flex-col gap-3", big ? "pt-6" : "pt-4")}>
        <span className="sr-only">Loading</span>
        <span className={cn("animate-pulse rounded-lg bg-secondary motion-reduce:animate-none", big ? "h-14 w-40" : "h-8 w-24")} aria-hidden="true" />
        <span className={cn("w-full animate-pulse rounded-lg bg-secondary motion-reduce:animate-none", big ? "h-16" : "h-4")} aria-hidden="true" />
      </span>
    );
  if (!t.card) return <span className="relative mt-auto block pt-4 text-sm text-muted-foreground">{connectLine(PLATFORM_META[t.platform].name, t.slot)}</span>;
  const d = t.card.dash;
  /* A calm notice, not alarm text: the icon and words carry it, and the card itself is the retry. */
  return (
    <span className="relative mt-auto flex items-start gap-2 pt-4 text-sm text-muted-foreground">
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="line-clamp-3">{!d || d.status === "error" ? "Couldn't load right now. Open it to try again." : d.message ?? "No numbers from this account right now."}</span>
    </span>
  );
}

function Delta({ v, days }: { v: number | null | undefined; days: number }) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const up = v >= 0, Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[13px] font-semibold tabular", up ? "bg-lime/25 text-lime-ink" : "bg-destructive/10 text-destructive")}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {up ? "+" : "−"}{Math.abs(v).toFixed(Math.abs(v) < 10 ? 1 : 0)}%
      <span className="sr-only"> vs the previous {days} days</span>
    </span>
  );
}

/** Decorative trend line; the numbers it stands for are on the card as text. Named when it is not the big number's own. */
function Spark({ s, lead }: { s: Series | null; lead: Headline }) {
  if (!s) return null;
  const vs = s.points.map((x) => x.value), lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1;
  const W = 320, H = 72;
  const xy = vs.map((v, j) => [(j / (vs.length - 1)) * W, H - 4 - ((v - lo) / span) * (H - 12)] as const);
  const line = xy.map(([x, y], j) => `${j ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return (
    <span className="relative mt-5 block">
      {s.key !== lead.key && <span className="mb-1 block text-xs text-muted-foreground">{s.label}</span>}
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[72px] w-full text-foreground" aria-hidden="true">
        <path d={`${line} L${W} ${H} L0 ${H} Z`} fill="currentColor" opacity={0.07} />
        <path d={line} fill="none" stroke="currentColor" strokeOpacity={0.7} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/**
 * 1140: the row under an account's numbers. When Outlly last synced it (never a guess: "Not synced yet" until the
 * background job has written something), a refresh for this one account, and Reconnect when the platform has stopped
 * answering. A platform with nothing linked gets its Connect action here instead. Buttons sit outside the card's link.
 */
function Foot({ t, loading, busy, onRefresh, big }: { t: LiveTile; loading: boolean; busy: boolean; onRefresh: (id: string) => void; big?: boolean }) {
  const platform = t.platform, name = PLATFORM_META[platform].name;
  const card = t.card;
  if (!card) {
    if (t.key.startsWith("wait:")) return null;
    const href = connectHref(platform, t.slot);
    /* While the answer loads, a placeholder holds the button's place, so the right action appears without a jump. */
    if (loading) return <div className="relative mt-4 border-t border-border/60 pt-3"><span className="block h-9 w-32 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" aria-hidden="true" /></div>;
    return !canConnect(t.slot) ? null : (
      <div className="relative mt-4 border-t border-border/60 pt-3">
        <Button asChild size="sm" variant="lime" className="px-4">
          {href.startsWith("/api/") ? <a href={href}>Connect {name}</a> : <Link href={href}>Connect {name}</Link>}
        </Button>
      </div>
    );
  }
  const d = card.dash;
  const needsReconnect = card.status === "needs_reconnect" || d?.status === "needs_reconnect";
  const f = freshness(card.lastSyncAt);
  return (
    <div className="relative mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/60 pt-3">
      {/* With Reconnect showing, the sync status takes its own line so a narrow card never squeezes it out. */}
      <span className={cn("flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground", needsReconnect && "basis-full")}>
        {f.stale && <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        <span className="truncate">{f.label}</span>
      </span>
      {needsReconnect && (
        <Button asChild size="sm" variant="lime" className="shrink-0 px-3">
          <a href={`/api/accounts/${platform}/connect?returnTo=/analytics`}>Reconnect</a>
        </Button>
      )}
      <button
        type="button"
        onClick={() => onRefresh(card.accountId)}
        disabled={busy}
        aria-label={`Refresh ${fmtHandle(card.username)} on ${name}`}
        className={cn("ml-auto inline-flex h-9 min-w-[44px] touch:h-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium hairline hover:bg-secondary/70 disabled:opacity-60", ring)}
      >
        <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
        <span className={cn(!big && "max-[479px]:hidden")}>Refresh</span>
      </button>
    </div>
  );
}

/** The first account: its follower count large, the change, a trend line, then up to three more of its numbers. */
function Feature({ t, loading, busy, onRefresh }: { t: LiveTile; loading: boolean; busy: boolean; onRefresh: (id: string) => void }) {
  const ok = okDash(t);
  const [lead, ...rest] = ok ? cardNumbers(ok, 4) : [];
  return (
    <div className={cn(CARD, "min-h-[300px] p-5 sm:p-6")}>
      <Halo p={t.platform} big />
      <Link href={dashboardHref(t)} className={cn("relative flex flex-1 flex-col rounded-xl", ring)}>
        <Top t={t} big />
        {!ok || !lead ? (
          <State t={t} big />
        ) : (
          <span className="relative mt-auto block pt-6">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[clamp(2.4rem,4.4vw,3.4rem)] font-semibold leading-none tracking-tight">{hasNumber(lead) ? <Num at={t.key} h={lead} tier="main" /> : <NA h={lead} />}</span>
              <Delta v={lead.delta} days={ok.rangeDays} />
            </span>
            <span className="mt-1.5 block text-sm text-muted-foreground">{metricLabel(lead, ok.rangeDays)}</span>
            <Spark s={trendFor(ok, lead.key)} lead={lead} />
            {rest.length > 0 && (
              <span className="mt-5 grid grid-cols-3 gap-3 border-t border-border/60 pt-4">
                {rest.map((h) => (
                  <span key={h.key} className="min-w-0">
                    <span className="block truncate text-lg font-semibold tracking-tight"><Num at={t.key} h={h} /></span>
                    <span className="line-clamp-2 block text-sm leading-snug text-muted-foreground">{metricLabel(h, ok.rangeDays)}</span>
                  </span>
                ))}
              </span>
            )}
          </span>
        )}
      </Link>
      <Foot t={t} loading={loading} busy={busy} onRefresh={onRefresh} big />
    </div>
  );
}

/**
 * R1391: a platform with nothing linked, on a phone. One slim pill instead of a full card (logo, name, "Not connected",
 * Connect at the end), so three of them take about a third of the room and the real numbers keep the screen. The
 * button reads "Connect" beside the name; its accessible name is still "Connect X". Shown by .lv-pill in globals.css.
 */
function SlotPill({ t, loading }: { t: LiveTile; loading: boolean }) {
  const name = PLATFORM_META[t.platform].name, can = canConnect(t.slot), href = connectHref(t.platform, t.slot);
  const label = <>Connect<span className="sr-only"> {name}</span></>;
  return (
    <div className="lv-pill glass relative items-center gap-3 overflow-hidden rounded-full py-1.5 pl-3 pr-1.5">
      <Halo p={t.platform} at="-left-12 top-1/2 h-32 w-32 -translate-y-1/2" />
      <PlatformOrb platform={t.platform} size={28} className="relative" />
      <span className="relative min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[15px] font-medium">{name}</span>
        <span className="block truncate text-xs text-muted-foreground">{can ? "Not connected" : "Can't connect right now"}</span>
      </span>
      {loading ? (
        <span className="relative h-9 w-[92px] shrink-0 animate-pulse rounded-full bg-secondary motion-reduce:animate-none touch:h-11" aria-hidden="true" />
      ) : can ? (
        <Button asChild size="sm" variant="lime" className="relative shrink-0 px-4">
          {href.startsWith("/api/") ? <a href={href}>{label}</a> : <Link href={href}>{label}</Link>}
        </Button>
      ) : null}
    </div>
  );
}

/** Every other card: compact, two numbers side by side, the same foot. Never stretched to the feature's height. */
function Small({ t, loading, busy, onRefresh }: { t: LiveTile; loading: boolean; busy: boolean; onRefresh: (id: string) => void }) {
  const ok = okDash(t);
  const nums = ok ? cardNumbers(ok, 2) : [];
  return (
    <div className={cn(CARD, "min-h-[148px] p-4 sm:p-5")}>
      <Halo p={t.platform} />
      <Link href={dashboardHref(t)} className={cn("relative flex flex-1 flex-col rounded-xl", ring)}>
        <Top t={t} />
        {!ok || !nums.length ? (
          <State t={t} />
        ) : (
          <span className="relative mt-auto flex flex-wrap gap-x-6 gap-y-2 pt-4">
            {nums.map((h) => (
              <span key={h.key} className="min-w-0">
                <span className="block text-2xl font-semibold leading-tight tracking-tight">{hasNumber(h) ? <Num at={t.key} h={h} /> : <NA h={h} />}</span>
                <span className="block text-sm text-muted-foreground">{metricLabel(h, ok.rangeDays)}</span>
              </span>
            ))}
          </span>
        )}
      </Link>
      <Foot t={t} loading={loading} busy={busy} onRefresh={onRefresh} />
    </div>
  );
}
