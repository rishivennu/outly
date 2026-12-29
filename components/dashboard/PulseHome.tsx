"use client";
import Link from "next/link";
import { DayPlan } from "./DayPlan";
import { PulseScope } from "./pulse-scope";
import { Maximize2, Minimize2 } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { api, cachedApi, peekCached } from "@/lib/client/api";
import { fmtHandle } from "@/lib/handle";
import { useToast } from "@/components/shared/Toast";
import { useTabMemory } from "@/lib/client/tab-state";
import { cn } from "@/lib/utils";
import { PLATFORM_META, isPlatform, type Platform } from "@/lib/domain";
import { compact, isPulseRange, knownMask, prevDates, rate, total, type Pulse, type PulseRange } from "@/lib/dashboard/pulse-core";
import { deltaView, fromFirstKnown, platformRows, type DeltaView, type KpiKey } from "@/lib/dashboard/home-core";
import { HOME_PICK_COOKIE, accountsParam, serializePick } from "@/lib/dashboard/home-pick-core";
import { cleanPick, samePick, selectable, NO_PICK, type QuickPick } from "@/lib/calendar/quick-bar-core";
import type { CalendarAccount } from "@/lib/calendar/load";
import type { NextPostLine as NextPost } from "@/lib/home/next-post";
import { pointsTrend, trend, TREND_LONG, type Trend } from "@/lib/analytics/trend";
import { AnimIcon, useIconPlay } from "@/components/icons/animated";
import { QuickBar } from "@/components/calendar/QuickBar";
import { CalmEnter, useEnter } from "./motion";
import { notePlayed, playedRecently } from "@/lib/client/home-motion";
import { useUserKey } from "@/components/shell/UserContext";
import { useSlider } from "./useSlider";
import { RollingNumber } from "./RollingNumber";
import { Sparkline } from "./Sparkline";
import { ViewsChart } from "./ViewsChart";
import { TopPosts } from "./TopPosts";
import { PlatformTable } from "./PlatformTable";
import { DashboardSwitch } from "@/components/home/DashboardSwitch";
import { PipEntry } from "@/components/support/PipEntry";

const RANGES: PulseRange[] = [7, 30, 90];
const pname = (p: string) => PLATFORM_META[p as Platform]?.name ?? p;
/** R1617: the year steps out under 360px, so on the smallest phones the dates still share the range buttons' row. */
const fmtRange = (dates: string[]) => {
  if (!dates.length) return "";
  const f = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
  const end = dates[dates.length - 1];
  return (
    <>
      {f(dates[0], { month: "short", day: "numeric" })} to {f(end, { month: "short", day: "numeric" })}
      <span className="max-[359.98px]:hidden">, {f(end, { year: "numeric" })}</span>
    </>
  );
};

type Kpi = { key: KpiKey; icon: string; label: string; value: string; d: DeltaView; spark: number[]; hint: string };

/**
 * 1154: the comparison chip says only what the numbers can back (TREND_SHORT words for an unfair or missing
 * comparison). R1606: coloured by meaning (deltaView): a rise in views is good, a fall bad, a tiny move or Posts
 * sent neutral; the arrow and the words always say the direction, so colour is never alone.
 */
function Delta({ d }: { d: DeltaView }) {
  const cls = d.dir === null || d.dir === "flat" ? "is-flat" : d.tone === "good" ? "is-up" : d.tone === "bad" ? "is-down" : "is-neutral";
  return (
    <span className={cn("pulse-delta", cls)} title={d.long}>
      {(d.dir === "up" || d.dir === "down") && (
        <svg viewBox="0 0 12 12" aria-hidden="true" className="h-3 w-3"><path d={d.dir === "up" ? "M3 9 9 3M4.5 3H9v4.5" : "M3 3l6 6M9 4.5V9H4.5"} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      )}
      <span aria-hidden="true">{shortDelta(d.text)}</span>
      <span className="sr-only">{d.long}</span>
    </span>
  );
}

/** R1621: past 100% the decimal says nothing ("+1059%"); the spoken text keeps the exact number. */
const shortDelta = (t: string) => t.replace(/(\d{3,})\.\d%$/, "$1%");

/**
 * R1621: two lines, about a third shorter than R1617's: the label with the change at the end of its line (coloured
 * words, no pill), then the number with its trend beside it. Same card on every width. On the narrowest phones a long
 * change moves under its label.
 */
const KpiCard = memo(function KpiCard({ k, i }: { k: Kpi; i: number }) {
  const ic = useIconPlay();
  return (
    <article data-enter {...ic.handlers} className="pulse-card group flex min-w-0 flex-col justify-between gap-1.5 px-3 py-2.5 sm:gap-2 sm:p-4" aria-label={`${k.label}: ${k.value}`} data-kpi={k.key}>
      <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5">
        <p className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium leading-tight text-muted-foreground sm:gap-2 sm:text-[13px]">
          <span className="pulse-ico"><AnimIcon name={k.icon} size={14} iconRef={ic.ref} /></span>
          <span className="min-w-0">{k.label}</span>
        </p>
        <span className="shrink-0 whitespace-nowrap"><Delta d={k.d} /></span>
      </div>
      <div className="flex min-w-0 items-center gap-2.5" data-kpi-foot="">
        <RollingNumber value={k.value} tier={k.key === "eng" ? "pct" : i === 0 ? "main" : "secondary"} className="font-display block shrink-0 text-[22px] font-bold leading-tight tracking-tight tabular-nums min-[380px]:text-[24px] sm:text-[28px]" />
        <span className="ml-auto h-6 min-w-0 max-w-[11rem] flex-1 sm:h-8" data-kpi-spark="">
          <Sparkline data={k.spark} size="h-full" tone={k.d.tone === "good" ? "up" : k.d.tone === "bad" ? "down" : "flat"} delay={i * 0.045} />
        </span>
      </div>
      <p className="sr-only">{k.hint}</p>
    </article>
  );
});

/** R1621: the dates and 7D / 30D / 90D as one 36px row (the panes answer a 44px touch, .seg-hit). */
function RangeRow({ range, onRange, dates, loading, className }: { range: PulseRange; onRange: (r: PulseRange) => void; dates: string[]; loading: boolean; className?: string }) {
  const s = useSlider<HTMLDivElement>(range);
  const onKey = (e: React.KeyboardEvent) => {
    const i = RANGES.indexOf(range);
    const to = e.key === "ArrowRight" || e.key === "ArrowDown" ? (i + 1) % 3 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i + 2) % 3 : -1;
    if (to < 0) return;
    e.preventDefault();
    onRange(RANGES[to]);
    (e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[to])?.focus();
  };
  return (
    <div className={cn("flex min-w-0 items-center justify-between gap-3", className)} data-range-row="">
      <p className="min-w-0 truncate text-[12.5px] tabular-nums text-muted-foreground sm:text-[13px]" aria-live="polite">{loading ? "Loading..." : fmtRange(dates)}</p>
      <div ref={s.box} role="radiogroup" aria-label="Date range" onKeyDown={onKey} className="pulse-seg gseg relative shrink-0">
        <span ref={s.bar} aria-hidden="true" className="pulse-seg-pill gseg-pane" />
        {RANGES.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={r === range} tabIndex={r === range ? 0 : -1} onClick={() => onRange(r)} className={cn("seg-hit relative z-[1] h-[30px] min-w-[46px] rounded-[10px] px-2 text-[13.5px] tabular-nums font-semibold outline-none transition-[color,transform] duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-[50px]", r === range ? "text-foreground" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground")}>
            {r}D
          </button>
        ))}
      </div>
    </div>
  );
}

const rangeUrl = (r: number) => `/api/dashboard?days=${r}`;
/** R1606: one entry per range and profile set; the whole-scope numbers keep their old key (the range). */
const slotOf = (r: number, ids: readonly string[]) => (ids.length ? `${r}|${accountsParam(ids)}` : String(r));
const urlOf = (r: number, ids: readonly string[]) => (ids.length ? `${rangeUrl(r)}&accounts=${accountsParam(ids)}` : rangeUrl(r));

/** R1494: the one account picked in Classic Home's profile switcher, when there is one. Home's numbers cover only it. */
export type PulseFocus = { platform: string; username: string };
type View = { range: PulseRange; pick: QuickPick };

export function PulseHome({
  initial,
  firstName,
  canSwitch,
  nextPost,
  emptyArt = null,
  focus = null,
  accounts = [],
  initialPick = null,
  owner = "",
  intel = null,
  hasIntel = false,
  baselines = null,
  clipper = null,
}: {
  initial: Pulse;
  firstName: string;
  canSwitch: boolean;
  nextPost: NextPost | null;
  emptyArt?: ReactNode;
  focus?: PulseFocus | null;
  /** R1606: the accounts the bar offers (already scoped to what this person may see). */
  accounts?: CalendarAccount[];
  /** R1606: the remembered pick the server already rendered `initial` for. */
  initialPick?: QuickPick | null;
  owner?: string;
  /** R1606: server-rendered panels streamed into the grid (Intelligence pulse, Clipper summary). */
  intel?: ReactNode;
  /** The Intelligence column is there (owner with the perk), so the table keeps its width while the panel streams in. */
  hasIntel?: boolean;
  /** R1617: the baselines card, streamed like `intel` (closed by default, under Platform performance on a phone). */
  baselines?: ReactNode;
  clipper?: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const [switching, startSwitch] = useTransition();
  // R1494: the pick is made on Classic Home and holds across pages, so this view says so and can undo it in place.
  const showAll = async () => {
    try {
      await api("/api/profiles/active", { method: "POST", json: { id: null } });
      startSwitch(() => router.refresh());
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't switch to all accounts.", "error");
    }
  };
  // 1114: the range and platform you left Home on come back with you from another tab. R1606: the cookie the server
  // read comes first (initialPick); this tab's memory only fills in when there was none.
  const kept = useTabMemory<{ range: PulseRange; tab: string }>("home:pulse", (v) => {
    const o = v as { range?: unknown; tab?: unknown } | null;
    return o && typeof o.range === "number" && isPulseRange(o.range) && typeof o.tab === "string" && o.tab.length < 40 ? (o as { range: PulseRange; tab: string }) : null;
  });
  const initIds = useMemo(() => (focus ? [] : (initialPick?.accounts ?? [])), [focus, initialPick]);
  const startView = useMemo<View>(() => {
    if (focus) return { range: initial.days, pick: NO_PICK };
    if (initialPick) return { range: initial.days, pick: cleanPick(initialPick, accounts) };
    const t = kept.saved?.tab;
    return { range: kept.saved?.range ?? initial.days, pick: t && t !== "all" && isPlatform(t) ? { platform: t, accounts: [] } : NO_PICK };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- decided once per mount
  }, []);
  const [data, setData] = useState<Record<string, Pulse>>(() => {
    const out: Record<string, Pulse> = { [slotOf(initial.days, initIds)]: initial };
    const s = slotOf(startView.range, startView.pick.accounts);
    const hit = out[s] ? undefined : peekCached<Pulse>(urlOf(startView.range, startView.pick.accounts));
    if (hit) out[s] = hit;
    return out;
  });
  // `want` is what the controls show at once; `shown` is what the numbers are for (it follows once they are loaded).
  const [want, setWant] = useState<View>(startView);
  const [shown, setShown] = useState<View>(() => (data[slotOf(startView.range, startView.pick.accounts)] ? startView : { range: initial.days, pick: initialPick && !focus ? cleanPick(initialPick, accounts) : NO_PICK }));
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // A newer server render (the page bringing a preloaded copy up to date) replaces its range's numbers.
  const [from, setFrom] = useState(initial);
  if (from !== initial) {
    setFrom(initial);
    setData((x) => ({ ...x, [slotOf(initial.days, initIds)]: initial }));
  }
  const range = shown.range;
  const shownKey = slotOf(shown.range, shown.pick.accounts);
  const p = data[shownKey] ?? initial;
  const { save } = kept;
  const tab = shown.pick.platform ?? "all";
  useEffect(() => save({ range, tab }), [range, tab, save]);
  // R1606: remembered for this workspace on this browser, so the next visit paints the same view first.
  useEffect(() => {
    if (focus || !owner) return;
    try {
      document.cookie = `${HOME_PICK_COOKIE}=${encodeURIComponent(serializePick(owner, { range: shown.range, platform: shown.pick.platform, accounts: shown.pick.accounts }))}; path=/; max-age=31536000; samesite=lax`;
    } catch {
      /* cookies blocked: the tab memory still keeps it */
    }
  }, [shown, owner, focus]);
  // R1555: played once in this tab for this account: coming back shows it settled (lib/client/home-motion.ts).
  // Decided once per mount; it only changes what the effects do, never the markup, so hydration matches.
  const who = useUserKey();
  const [calm] = useState(() => typeof window !== "undefined" && playedRecently(who));
  useEffect(() => notePlayed(who), [who]);
  const { root } = useEnter<HTMLDivElement>(calm);
  const newIc = useIconPlay();

  // Only what changed is fetched: a platform pick reads the numbers already here, a profile pick or a new range
  // loads that one slot (shared with every other caller through cachedApi).
  // R1606 review: only the newest pick may land. A slow profile fetch that resolves after a later pick (one already
  // loaded, so shown at once) keeps its numbers in `data` but never brings its view back over the newer one.
  const seq = useRef(0);
  const go = useCallback(async (next: View) => {
    const my = ++seq.current;
    setWant(next);
    setFailed(false);
    const s = slotOf(next.range, next.pick.accounts);
    if (data[s]) {
      setLoading(false);
      return setShown(next);
    }
    setLoading(true);
    try {
      // 1114: remembered for a minute, so coming back to Home on this range paints it in its first frame.
      const d = await cachedApi<Pulse>(urlOf(next.range, next.pick.accounts));
      setData((x) => ({ ...x, [s]: d }));
      if (my !== seq.current) return;
      setShown(next);
    } catch {
      if (my !== seq.current) return;
      setFailed(true);
      setWant(shown);
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [data, shown]);
  // A kept view that wasn't remembered any more loads the way picking it does.
  useEffect(() => {
    if (!samePick(want.pick, shown.pick) || want.range !== shown.range) void go(want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pickRange = (r: PulseRange) => void go({ range: r, pick: want.pick });
  const onPick = useCallback((pk: QuickPick) => void go({ range: want.range, pick: pk }), [go, want.range]);
  // R1617 review: "Show all platforms" under a one-platform table goes back to everything in one tap, also when the
  // pick was a profile (a platform tap from there would only widen to that platform).
  const showEvery = useCallback(() => void go({ range: want.range, pick: NO_PICK }), [go, want.range]);
  const selectPlatform = useCallback((pl: string) => {
    if (!isPlatform(pl)) return;
    void go({ range: want.range, pick: shown.pick.platform === pl && !shown.pick.accounts.length ? NO_PICK : { platform: pl, accounts: [] } });
  }, [go, want.range, shown.pick]);

  const allLabel = focus ? fmtHandle(focus.username) : "All platforms";
  const pickKey = shown.pick.platform ?? "all";
  const key = p.cur[pickKey] ? pickKey : "all";
  const c = p.cur[key];
  const v = p.prev[key];
  const kn = p.known?.[key];
  const curMask = useMemo(() => knownMask(p.dates, kn), [p.dates, kn]);
  const prevMask = useMemo(() => knownMask(prevDates(p.dates, p.days), kn), [p.dates, p.days, kn]);
  // R1606: a scope never read (no account sync and no row yet) says so instead of drawing zeros.
  const unread = !!p.known && !curMask.some(Boolean) && !prevMask.some(Boolean);
  const kpis: Kpi[] = useMemo(() => {
    const views = total(c.views), pViews = total(v.views);
    const inter = total(c.interactions), pInter = total(v.interactions);
    const posts = total(c.posts), pPosts = total(v.posts);
    const er = rate(inter, views), pEr = rate(pInter, pViews);
    const sp = (s: number[]) => fromFirstKnown(s, curMask);
    const engSpark = sp(c.views.map((x, i) => rate(c.interactions[i], x)));
    // 1154: platform numbers compare only when both periods were tracked (cov); posts are Outlly's own count.
    const cov = p.cov?.[key] ?? null;
    const per = p.periods ?? { curStart: Date.parse(`${p.dates[0]}T00:00:00Z`), prevStart: Date.parse(`${p.dates[0]}T00:00:00Z`) - p.days * 864e5 };
    const vt: Trend = trend(views, pViews, per, cov);
    // Only state the earlier number when it is a fair one to compare with.
    const vHint = vt.kind === "change" || vt.kind === "new" ? `${pViews.toLocaleString("en-US")} the period before.` : TREND_LONG[vt.kind];
    const dash = "\u2013";
    return [
      { key: "views", icon: "views", label: "Views", value: unread ? dash : compact(views), d: deltaView("views", vt, views, pViews), spark: sp(c.views), hint: vHint },
      { key: "inter", icon: "interactions", label: "Interactions", value: unread ? dash : compact(inter), d: deltaView("inter", trend(inter, pInter, per, cov), inter, pInter), spark: sp(c.interactions), hint: "Likes, comments and shares." },
      { key: "eng", icon: "engagement", label: "Engagement", value: unread || !views ? dash : `${er.toFixed(1)}%`, d: deltaView("eng", pointsTrend(er, pEr, views, pViews, per, cov), er, pEr), spark: engSpark, hint: "Interactions per hundred views." },
      { key: "posts", icon: "posts", label: "Posts sent", value: String(posts), d: deltaView("posts", trend(posts, pPosts, per), posts, pPosts), spark: fromFirstKnown(c.posts, knownMask(p.dates, kn && { from: kn.from, to: kn.to })), hint: `${pPosts} the period before.` },
    ];
  }, [c, v, p, key, unread, curMask, kn]);

  const top = p.top[key] ?? [];
  const rows = useMemo(() => platformRows(p), [p]);
  const health = key === "all" ? null : p.health?.[key];

  // Bars grow from zero each time their list changes (or the dashboard replays).
  const bars = useRef<HTMLDivElement>(null);
  const barsGrown = useRef(false);
  useEffect(() => {
    const el = bars.current;
    if (!el) return;
    // R1555: back on an already played dashboard the bars start full; a new tab or range still grows them.
    const skip = calm && !barsGrown.current;
    barsGrown.current = true;
    const grow = () => {
      const bs = [...el.querySelectorAll<HTMLElement>("[data-bar]")];
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      bs.forEach((b) => { b.style.transition = "none"; b.style.transform = reduced ? "" : "scaleX(0)"; });
      requestAnimationFrame(() => requestAnimationFrame(() => bs.forEach((b, i) => { b.style.transition = reduced ? "none" : `transform 500ms cubic-bezier(.2,.8,.2,1) ${80 + i * 40}ms`; b.style.transform = ""; })));
    };
    if (!skip) grow();
    const r = root.current;
    r?.addEventListener("pulse:enter", grow);
    return () => r?.removeEventListener("pulse:enter", grow);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- calm only decides the first run
  }, [key, shownKey, root]);

  const scopeLabel = key === "all" ? allLabel : pname(key);
  const showTable = rows.length > 0 && !focus;
  const hasBar = !focus && selectable(accounts).length >= 2;
  const { edge, rangeRow, stuck, mini } = useFilterDock(hasBar);
  // R1617: the chart opens taller with the period's figures under it; closed is the default and what the skeleton draws.
  const [tall, setTall] = useState(false);
  const stats = useMemo(() => chartStats(c.views, v.views, p.dates, curMask, prevMask), [c.views, v.views, p.dates, curMask, prevMask]);
  // Grid places (lg): the chart and Top posts side by side, then Platform performance beside the recommendation
  // with the baselines under it. On a phone it is one column in reading order: chart, recommendation, top posts,
  // platforms, baselines. A streamed slot that renders nothing takes no row (empty:hidden).
  const side = showTable ? "lg:col-start-2" : "lg:col-span-2";

  return (
    <CalmEnter.Provider value={calm}>
    <PulseScope.Provider value={key}>
    <div ref={root} data-enter-root data-pulse-home="" className="page-frame pb-3 pt-0 sm:pt-3 lg:pb-16 lg:pt-6">
      {/* R1621: one row holds the greeting and the page's controls (the dashboard switch as two icons; Pip and New post
          from 1024px, the phone has them in its header and tab bar), one row the day's posts (DayPlan). Both scroll away. */}
      <header data-enter className="flex min-w-0 flex-col gap-y-0.5 sm:gap-y-1">
        <div className="flex min-w-0 items-center gap-2 lg:gap-3">
          <h1 className="font-display st-title pulse-hello min-w-0 flex-1 truncate font-bold tracking-tight">Hey, {firstName || "there"}.</h1>
          {canSwitch && <DashboardSwitch current="pulse" />}
          <PipEntry className="home-pip" />
          <Link data-press="" href="/create" {...newIc.handlers} className="pwa:hidden hidden h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-2xl bg-lime px-4 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] sm:inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
            <AnimIcon name="plus" size={18} iconRef={newIc.ref} /> New post
          </Link>
        </div>
        <DayPlan next={nextPost} />
        {focus && (
          <p className="flex flex-wrap items-center gap-x-2 text-[13.5px] text-muted-foreground sm:text-[14px]">
            <span>
              Showing only <span className="font-medium text-foreground">{fmtHandle(focus.username)}</span>
              <span className="sr-only"> on {pname(focus.platform)}</span>
            </span>
            <button type="button" onClick={() => void showAll()} disabled={switching} className="inline-flex min-h-[36px] touch:min-h-11 items-center rounded-full px-2 font-medium text-foreground underline underline-offset-4 disabled:cursor-wait disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
              {switching ? "Showing all..." : "Show all accounts"}
            </button>
          </p>
        )}
      </header>

      {/* R1621: the filters. This one row stays at the top of the screen while the numbers scroll (.home-filters): the
          accounts, and from 1024px the dates and range beside them. On a phone the dates and range are the row under it;
          once that row has gone by, a small range menu takes its place at the end of the accounts, so the bar never
          grows. Without an account row (one account, or a picked profile) the dates and range are the row that stays. */}
      <div ref={edge} aria-hidden="true" className="h-0" />
      <div data-enter data-home-filters="" data-stuck={stuck ? "" : undefined} className="home-filters flex min-w-0 items-center gap-2 sm:mt-2 lg:gap-4">
        {hasBar && (
          <div className="min-w-0 flex-1">
            <QuickBar accounts={accounts} pick={want.pick} onPick={onPick} allLabel="All platforms" fill />
          </div>
        )}
        {hasBar && mini && (
          <select aria-label="Date range" value={want.range} onChange={(e) => pickRange(Number(e.target.value) as PulseRange)} data-range-mini="" className="home-range-mini h-11 shrink-0 rounded-[14px] bg-secondary/50 text-center text-[16px] font-semibold tabular-nums text-foreground lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {RANGES.map((r) => <option key={r} value={r}>{r}D</option>)}
          </select>
        )}
        <RangeRow range={want.range} onRange={pickRange} dates={p.dates} loading={loading} className={hasBar ? "max-lg:hidden" : "flex-1"} />
      </div>
      {hasBar && (
        <div ref={rangeRow} data-enter className="mt-0.5 sm:mt-1.5 lg:hidden">
          <RangeRow range={want.range} onRange={pickRange} dates={p.dates} loading={loading} />
        </div>
      )}
      {failed && <p role="alert" className="mt-3 text-[14px] text-destructive">Couldn&apos;t load that view. Showing the last one; try again in a moment.</p>}

      <div id="pulse-panel" aria-label={`Numbers for ${scopeLabel}`} aria-busy={loading || undefined} className={cn("transition-opacity duration-300 motion-reduce:transition-none", loading && "opacity-60")}>
        <section aria-label="Key numbers" className="mt-2 grid grid-cols-2 gap-2 sm:mt-3 sm:gap-3 lg:grid-cols-4 lg:gap-4">
          {kpis.map((k, i) => <KpiCard key={k.key} k={k} i={i} />)}
        </section>

        <div className="pulse-row mt-2 grid grid-cols-[minmax(0,1fr)] gap-2.5 sm:mt-3 sm:gap-3 lg:mt-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:grid-rows-[auto_auto_minmax(0,1fr)] lg:gap-4" data-pulse-grid="">
          <section data-enter aria-labelledby="vot-h" className="pulse-card flex min-w-0 flex-col p-3.5 sm:p-5 lg:col-start-1 lg:row-start-1" data-chart-card="">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 pt-0.5">
                <h2 id="vot-h" className="text-[15px] font-semibold tracking-tight sm:text-[16px]">Views over time</h2>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-muted-foreground sm:text-[13px]">
                  <span>{scopeLabel}, compared with the {range} days before</span>
                  <span className="flex items-center gap-3" aria-hidden="true">
                    <span className="flex items-center gap-1.5"><span className="pulse-key pulse-key-cur" />This period</span>
                    <span className="flex items-center gap-1.5"><span className="pulse-key pulse-key-prev" />Before</span>
                  </span>
                </p>
              </div>
              {p.hasData && !unread && (
                <button type="button" aria-expanded={tall} aria-controls="vot-stats" onClick={() => setTall((x) => !x)} data-chart-expand="" className="-mr-1.5 -mt-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground [@media(hover:hover)]:hover:bg-foreground/[0.05] [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {tall ? <Minimize2 className="h-[18px] w-[18px]" aria-hidden="true" /> : <Maximize2 className="h-[18px] w-[18px]" aria-hidden="true" />}
                  <span className="sr-only">{tall ? "Show the smaller chart" : "Expand the chart"}</span>
                </button>
              )}
            </div>
            <div className="relative mt-2 sm:mt-3">
              <ViewsChart cur={c.views} prev={v.views} dates={p.dates} days={range} label={`Views over time, ${scopeLabel}`} known={curMask} prevKnown={prevMask} tall={tall} />
              {!p.hasData ? (
                <div className="absolute inset-0 grid place-items-center">
                  <div className={`pulse-empty max-w-sm ${emptyArt ? "flex items-center gap-4 text-left" : "max-w-xs text-center"}`}>
                    {emptyArt}
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold">Your numbers land here</p>
                      <p className="mt-1 text-[13px] text-muted-foreground">Once a post goes live, its views show up within a few hours.</p>
                      <Link href="/create" className="mt-3 inline-flex h-11 items-center rounded-2xl bg-secondary px-4 text-[14px] font-semibold hairline hover:bg-secondary/70">Create a post</Link>
                    </div>
                  </div>
                </div>
              ) : unread ? (
                <div className="absolute inset-0 grid place-items-center" data-chart-state="unavailable">
                  <div className="pulse-empty max-w-xs text-center">
                    <p className="text-[15px] font-semibold">No numbers for {scopeLabel} yet</p>
                    {health && health.expired > 0 ? (
                      <>
                        <p className="mt-1 text-[13px] text-muted-foreground">The connection needs renewing before its numbers can sync.</p>
                        <Link href="/accounts" className="mt-3 inline-flex h-11 items-center rounded-2xl bg-secondary px-4 text-[14px] font-semibold hairline hover:bg-secondary/70">Reconnect</Link>
                      </>
                    ) : (
                      <p className="mt-1 text-[13px] text-muted-foreground">They show up after the first sync, a few hours after a post goes live.</p>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
            {tall && (
              <dl id="vot-stats" className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border/50 pt-3 text-[12px] min-[400px]:grid-cols-3 sm:grid-cols-5" data-chart-stats="">
                {[
                  ["This period", stats.total],
                  ["Before", stats.before],
                  ["Change", kpis[0]?.d.text ?? "-"],
                  ["Daily average", stats.avg],
                  ["Best day", stats.best],
                ].map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="truncate text-muted-foreground">{label}</dt>
                    <dd className="truncate text-[14px] font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          {hasIntel && <div className={cn("min-w-0 empty:hidden lg:row-start-2 lg:self-start", side)}>{intel}</div>}

          <section data-enter aria-labelledby="tp-h" className="pulse-card flex min-w-0 flex-col p-3.5 sm:p-5 lg:col-start-2 lg:row-start-1">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="tp-h" className="text-[15px] font-semibold tracking-tight sm:text-[16px]">Top posts</h2>
              <p className="text-[12px] text-muted-foreground sm:text-[13px]">By views</p>
            </div>
            <div ref={bars} className="flex flex-col">
              <TopPosts key={key} top={top} empty={`No views yet ${key === "all" ? "in this range" : `on ${pname(key)} in this range`}.`} />
            </div>
          </section>

          {showTable && (
            <section data-enter aria-labelledby="pp-h" className={cn("pulse-card min-w-0 p-3.5 sm:p-5 lg:col-start-1 lg:row-start-2 lg:self-start", hasIntel ? "lg:row-span-2" : "lg:col-span-2")}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 id="pp-h" className="text-[15px] font-semibold tracking-tight sm:text-[16px]">Platform performance</h2>
                <p className="text-[12px] text-muted-foreground sm:text-[13px]">This period</p>
              </div>
              <PlatformTable rows={rows} selected={key} onSelect={selectPlatform} onShowAll={showEvery} />
            </section>
          )}

          {hasIntel && <div data-baselines-slot="" className={cn("min-w-0 empty:hidden lg:row-start-3 lg:self-start", side)}>{baselines}</div>}
        </div>
      </div>
      {clipper && <div className="mt-2.5 empty:hidden sm:mt-3 lg:mt-4">{clipper}</div>}
    </div>
    </PulseScope.Provider>
    </CalmEnter.Provider>
  );
}

/**
 * R1621: when the filters row is held at the top (`stuck`, it gets a surface so the page does not show through) and when
 * the phone's own range row has scrolled past it (`mini`, the small range menu appears in the bar). Two observers on two
 * plain elements; nothing runs while the page scrolls.
 */
function useFilterDock(hasBar: boolean) {
  const edge = useRef<HTMLDivElement>(null);
  const rangeRow = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  const [mini, setMini] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const past = (set: (v: boolean) => void, el: Element | null, top: number) => {
      if (!el) return undefined;
      const io = new IntersectionObserver(([e]) => set(!!e && !e.isIntersecting && e.boundingClientRect.top < top + 1), { rootMargin: `-${top}px 0px 0px 0px`, threshold: 0 });
      io.observe(el);
      return () => io.disconnect();
    };
    // Where the row is held, status bar included (.home-filters `top`), so both flip on the frame it lands there.
    const bar = edge.current?.nextElementSibling;
    const top = (bar && Math.round(parseFloat(getComputedStyle(bar).top))) || 52;
    const a = past(setStuck, edge.current, top);
    const b = past(setMini, rangeRow.current, top + 48);
    return () => {
      a?.();
      b?.();
    };
  }, [hasBar]);
  return { edge, rangeRow, stuck, mini };
}

/** R1617: the expanded chart's figures, from the days with real numbers only (an unsynced day is not a 0). */
function chartStats(cur: number[], prev: number[], dates: string[], ck: readonly boolean[], pk: readonly boolean[]) {
  const sum = (xs: number[], k: readonly boolean[]) => xs.reduce((a, x, i) => (k[i] === false ? a : a + Math.max(0, x)), 0);
  const days = cur.filter((_, i) => ck[i] !== false).length;
  const t = sum(cur, ck);
  let bi = -1;
  cur.forEach((x, i) => { if (ck[i] !== false && (bi < 0 || x > cur[bi])) bi = i; });
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return {
    total: days ? t.toLocaleString("en-US") : "-",
    before: pk.some((x) => x !== false) ? sum(prev, pk).toLocaleString("en-US") : "-",
    avg: days ? compact(Math.round(t / days)) : "-",
    best: bi >= 0 && cur[bi] > 0 && dates[bi] ? `${day(dates[bi])}, ${compact(cur[bi])}` : "-",
  };
}
