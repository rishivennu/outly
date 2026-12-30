"use client";
import { fmtHandle } from "@/lib/handle";
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, useReducedMotion } from "framer-motion";
import { T } from "@/lib/motion/tokens";
import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownRight, ArrowRight, ArrowUpRight, CalendarRange, CircleAlert, Clapperboard, Clock, Layers, LayoutDashboard, Plus, RefreshCw, SlidersHorizontal, TrendingUp, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoNote } from "@/components/ui/InfoNote";
import { Icon3D } from "@/components/brand/Icon3D";
import { PlatformOrb, PLATFORM_HALO } from "@/components/shared/PlatformIcon";
import { cachedApi, lastWriteAt, peekCached } from "@/lib/client/api";
import { latest } from "@/lib/client/latest";
import { isStale } from "@/lib/client/preload";
import { useTabMemory } from "@/lib/client/tab-state";
import { warmApi, whenIdle } from "@/lib/client/warm";
import { PLATFORMS, PLATFORM_META } from "@/lib/domain";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { cn, compact } from "@/lib/utils";
import type { AnalyticsSummary } from "@/lib/analytics";
import type { Platform } from "@/lib/domain";
import { AnimatedNumber } from "@/components/shared/AnimatedNumber";
import { chartMotion, formatOf, riseIndex } from "@/lib/motion/numbers";
import { StatCard, StatGrid } from "@/components/ui/easy/StatCard";
import { signed } from "@/components/ui/stacks/core";
import { LiveStrip } from "./LiveStrip";
import { ReportButtons } from "./ReportButtons";
import { Standouts } from "./Standouts";
import { Compare } from "./Compare";
import { GrowthSince, InteractionsFlow, useStacks, ViewsByAccount } from "./StacksPanels";
import { AccountHistory } from "./AccountHistory";
import { FoldCard, FoldGroup, useFold } from "./Fold";
import { combinedNote, DAY_MS, dayKey, headline as buildHeadline, kpiMetrics, METRIC_TITLE, rangeLabel, rangePhrase, vsAverage } from "@/lib/analytics/core";
import { BEST_DAY_MIN, leadPlatform, pointsTrend, trend, TREND_SHORT } from "@/lib/analytics/trend";
import { platformTabs, viewOf, withView, type ViewId } from "@/lib/analytics/nav-core";
import { metaNote } from "@/lib/analytics/read-core";
import { nextSteps, type NextStep } from "@/lib/analytics/next-steps";
import { hourLabel } from "@/lib/schedule/best-time";
import { ProfilesBar } from "@/components/accounts/ProfilesBar";
import { PopMenu } from "@/components/shared/PopMenu";
import { ALL_PROFILES, cleanPick, pickParam, picks, pickText, readPick, reconnectItems, samePick, toBarProfile, type ProfileRow } from "@/lib/accounts-bar-core";

// 1154: the sentence words come from rangePhrase(window), never from here, so a 30-day range is never called a calendar month.
const RANGES = [
  { d: 7, label: "7 days" },
  { d: 30, label: "30 days" },
  { d: 90, label: "90 days" },
  // 1096: longer history on the plans that include it (Creator 1 year, Agency 2 years).
  { d: 180, label: "6 months" },
  { d: 365, label: "1 year" },
  { d: 730, label: "2 years" },
];

/** Page frame: one readable width, so a 1760px screen doesn't stretch every row edge to edge. The top padding
 * lives on the tab bar above (analytics/layout.tsx, 1065), which stays put while the views under it change. */
const FRAME = "page-frame pb-20";

/** 1140: what the trend chart draws. Followers come from Outlly's own daily snapshots, never from a guess. */
const CHART_METRICS = [
  { k: "views", label: "Views" },
  { k: "engagement", label: "Engagement" },
  { k: "followers", label: "Followers" },
] as const;
type ChartMetric = (typeof CHART_METRICS)[number]["k"];

type Custom = { from: string; to: string };

/** Your own dates. The inputs cannot reach past the history your plan keeps, so a range is never half empty. */
function CustomRange({ value, maxDays, onApply, onClear }: { value: Custom | null; maxDays: number; onApply: (c: Custom) => void; onClear: () => void }) {
  const today = dayKey(Date.now());
  const earliest = dayKey(Date.now() - (maxDays - 1) * DAY_MS);
  const [from, setFrom] = useState(value?.from ?? dayKey(Date.now() - 29 * DAY_MS));
  const [to, setTo] = useState(value?.to ?? today);
  const bad = !from || !to || to < from;
  const field = "mt-1 h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    <form
      className="glass mt-1 flex w-full flex-wrap items-end gap-3 rounded-[22px] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!bad) onApply({ from, to });
      }}
    >
      <label className="text-sm">
        <span className="block text-muted-foreground">From</span>
        <input type="date" value={from} min={earliest} max={today} onChange={(e) => setFrom(e.target.value)} className={field} />
      </label>
      <label className="text-sm">
        <span className="block text-muted-foreground">To</span>
        <input type="date" value={to} min={earliest} max={today} onChange={(e) => setTo(e.target.value)} className={field} />
      </label>
      <Button type="submit" variant="lime" disabled={bad}>Apply</Button>
      <Button type="button" variant="outline" onClick={onClear}>{value ? "Clear" : "Cancel"}</Button>
      <p className="w-full text-sm text-muted-foreground">
        {bad ? "Pick a start date on or before the end date." : `Your plan keeps ${maxDays} days of history, so dates before ${earliest} are not available.`}
      </p>
    </form>
  );
}

/** R1624: the range as one pill that says what is chosen and opens the whole list, so the room the seven options took is the profiles'. */
function RangePicker({ value, onPick, maxDays, custom, onCustom, className }: { value: number; onPick: (d: number) => void; maxDays: number; custom: boolean; onCustom: () => void; className?: string }) {
  const router = useRouter();
  const now = custom ? "Custom range" : (RANGES.find((r) => r.d === value)?.label ?? `${value} days`);
  return (
    <PopMenu
      label={`Time range, ${now}`}
      testId="range-picker"
      className={cn("bg-secondary/60 hairline", className)}
      items={[
        ...RANGES.filter((r) => r.d <= maxDays).map((r) => ({ id: String(r.d), label: r.label, checked: !custom && value === r.d, onSelect: () => onPick(r.d) })),
        // 1140: your own two dates, inside the same plan window as the presets.
        { id: "custom", label: "Custom range", checked: custom, onSelect: onCustom },
        ...(maxDays < 365 ? [{ id: "more", label: "More history", icon: ArrowUpRight, onSelect: () => router.push("/billing") }] : []),
      ]}
    >
      <CalendarRange className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="tabular-nums">{now}</span>
    </PopMenu>
  );
}

/* ------------------------------------------------------------------ R1514 sections */

/** Which group a focused view (?view=) shows on its own. Overview shows every group, each folding on its own. */
const VIEW_GROUP: Record<Exclude<ViewId, "overview">, string> = { performance: "perf", audience: "aud", content: "content", "best-time": "time" };
const GROUP_ICON: Record<string, ReactNode> = {
  ov: <LayoutDashboard aria-hidden="true" />,
  perf: <TrendingUp aria-hidden="true" />,
  aud: <Users aria-hidden="true" />,
  content: <Clapperboard aria-hidden="true" />,
  time: <Clock aria-hidden="true" />,
  plat: <Layers aria-hidden="true" />,
  adv: <SlidersHorizontal aria-hidden="true" />,
};
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const textLink = cn("inline-flex min-h-9 touch:min-h-11 items-center gap-1 rounded-md text-sm font-semibold text-lime-ink underline-offset-4 hover:underline", ring);
const full = (n: number) => Math.round(n).toLocaleString("en-IN");
type ViewLink = (e: MouseEvent<HTMLAnchorElement>, href: string) => void;

/** Pills to each linked platform's own tab, at one of its sections (#audience, #formats). */
function PlatformLinks({ platforms, hash, suffix }: { platforms: Platform[]; hash?: string; suffix: string }) {
  if (!platforms.length)
    return (
      <p className="text-sm text-muted-foreground">
        Nothing linked yet.{" "}
        <Link href="/accounts" className={textLink}>
          Connect an account
        </Link>
      </p>
    );
  return (
    <ul className="flex flex-wrap gap-2">
      {platforms.map((p) => (
        <li key={p}>
          <Link href={`/analytics/${p}${hash ? `#${hash}` : ""}`} className={cn("inline-flex h-9 touch:h-11 items-center gap-2 rounded-full pl-1.5 pr-3 text-sm font-medium hairline transition-colors duration-150 [@media(hover:hover)]:hover:bg-secondary/70", ring)}>
            <PlatformOrb platform={p} size={22} />
            {PLATFORM_META[p].name}
            <span className="sr-only"> {suffix}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** "What to do next": rule-based steps from the numbers on this page (lib/analytics/next-steps), never invented advice. */
function NextSteps({ steps, onView }: { steps: NextStep[]; onView: ViewLink }) {
  return (
    <FoldCard id="ov.next" title="What to do next" description="Worked out from your own numbers in this range" empty={!steps.length}>
      {steps.length ? (
        <ol className="space-y-3.5">
          {steps.map((s, i) => (
            <li key={s.id} className="flex gap-3">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[hsl(var(--lime)/0.16)] text-xs font-semibold tabular-nums text-lime-ink" aria-hidden="true">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium leading-snug">{s.title}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{s.why}</p>
                <Link href={s.action.href} onClick={(e) => onView(e, s.action.href)} className={cn(textLink, "mt-0.5")}>
                  {s.action.label}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">No clear pattern in this range yet. Steps show up here once the numbers point somewhere, like a weekday that beats the rest or a post far above your average.</p>
      )}
    </FoldCard>
  );
}

/** Follower change per account from Outlly's daily counts: first saved day to the newest, never summed across platforms. */
function FollowerGrowth({ history, phrase }: { history: AnalyticsSummary["followerHistory"]; phrase: string }) {
  return (
    <FoldCard id="aud.growth" title="Audience growth" description={`Follower change ${phrase}, from the count Outlly saves each day`} empty={!history.length}>
      {history.length ? (
        <ul className="divide-y divide-border/60">
          {history.map((h) => {
            const first = h.points[0]?.value ?? null;
            const last = h.points[h.points.length - 1]?.value ?? null;
            const gain = h.points.length >= 2 && first !== null && last !== null ? last - first : null;
            return (
              <li key={h.accountId} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <PlatformOrb platform={h.platform} size={26} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{fmtHandle(h.username)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {PLATFORM_META[h.platform].name} · {last !== null ? `${compact(last)} ${h.metric}` : "No count yet"}
                  </span>
                </span>
                {gain !== null ? (
                  <span className="inline-flex items-center gap-1 text-sm font-semibold tabular-nums">
                    {gain > 0 ? <ArrowUpRight className="h-4 w-4 text-success-ink" aria-hidden="true" /> : gain < 0 ? <ArrowDownRight className="h-4 w-4 text-warning-ink" aria-hidden="true" /> : null}
                    {signed(gain, full)}
                    <span className="sr-only"> {h.metric}</span>
                  </span>
                ) : h.points.length === 1 ? (
                  <span className="text-xs text-muted-foreground">1 day saved so far</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No follower history yet. Outlly saves one follower count a day for each connected account, so growth shows here from the second day.</p>
      )}
    </FoldCard>
  );
}

/** The weekday that brings the most views, only when bestWeekday found a real pattern. */
function BestDays({ day, lift, phrase }: { day: string | null; lift: number | null; phrase: string }) {
  return (
    <FoldCard id="time.days" title="Best posting days" description="Which weekday your views peak on" empty={!day}>
      {day ? (
        <>
          <p className="text-2xl font-semibold tracking-tight">{day}s</p>
          <p className="mt-1 text-sm text-muted-foreground">{lift ? `${lift.toFixed(1)} times the views of a usual day ${phrase}.` : `Your strongest weekday ${phrase}.`}</p>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">No weekday stands out yet. One shows here once the range holds at least {BEST_DAY_MIN.days} days with views and one weekday clearly beats the others.</p>
      )}
    </FoldCard>
  );
}

type BestAnswer = { source: string; peakHours: number[]; reason: string; samples?: number; needed?: number };

/**
 * Best hours from /api/best-time (the same answer the post scheduler uses): the hours your own posts earned the most
 * views at, in your timezone, or how many more posts it needs. Asked for only once the section is open.
 */
function BestHours({ platforms, focused, visible }: { platforms: Platform[]; focused: boolean; visible: boolean }) {
  const group = useFold("time");
  const card = useFold("time.hours");
  const key = platforms.join(",");
  const want = visible && (focused || group.open) && card.open && !!key;
  const [got, setGot] = useState<{ key: string; data: BestAnswer | null } | null>(null);
  useEffect(() => {
    if (!want || got?.key === key) return;
    let gone = false;
    cachedApi<BestAnswer>(`/api/best-time?platforms=${key}`, 5 * 60_000)
      .then((data) => !gone && setGot({ key, data }))
      .catch(() => !gone && setGot({ key, data: null }));
    return () => {
      gone = true;
    };
  }, [want, key, got?.key]);
  const ans = got?.key === key ? got.data : undefined;
  // No answer to show (nothing linked, a failed load, or not enough posts yet): the card says so and does not fold.
  const none = !key || (ans !== undefined && (ans === null || !(ans.source === "yours" && ans.peakHours.length)));
  return (
    <FoldCard id="time.hours" title="Best posting times" description="Hours your posts earn the most views, in your timezone" empty={none}>
      {!key ? (
        <p className="text-sm text-muted-foreground">Connect an account to see when your posts do best.</p>
      ) : ans === undefined ? (
        <div role="status" aria-label="Loading best times" className="flex gap-2">
          {[0, 1, 2].map((i) => (
            <span key={i} className="h-8 w-16 animate-pulse rounded-full bg-secondary/70 motion-reduce:animate-none" />
          ))}
        </div>
      ) : ans === null ? (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
          Couldn&apos;t load your best times.
          <button type="button" onClick={() => setGot(null)} className={cn("inline-flex h-9 touch:h-11 items-center rounded-full px-3 font-medium text-foreground hairline hover:bg-secondary/70", ring)}>
            Try again
          </button>
        </p>
      ) : ans.source === "yours" && ans.peakHours.length ? (
        <>
          <ol className="flex flex-wrap gap-2" aria-label="Best hours, strongest first">
            {ans.peakHours.map((h, i) => (
              <li key={h} className={cn("rounded-full px-3 py-1.5 text-sm font-semibold tabular-nums hairline", i === 0 && "bg-[hsl(var(--lime)/0.16)] text-lime-ink")}>
                {hourLabel(h)}
              </li>
            ))}
          </ol>
          <p className="mt-2 text-sm text-muted-foreground">{ans.reason}</p>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{ans.reason}</p>
          {typeof ans.samples === "number" && ans.needed ? (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
              <div className="h-full rounded-full lime-bg" style={{ width: `${Math.min(100, (ans.samples / ans.needed) * 100)}%` }} />
            </div>
          ) : null}
        </>
      )}
    </FoldCard>
  );
}

/** Posting frequency and consistency: posts per platform in this range, per week when the range is a week or more. */
function Frequency({ rows, days, phrase }: { rows: AnalyticsSummary["byPlatform"]; days: number; phrase: string }) {
  const shown = rows.filter((b) => b.connected || b.posts > 0).sort((a, b) => b.posts - a.posts);
  const posted = shown.filter((b) => b.posts > 0).length;
  const weeks = days >= 7 ? days / 7 : null;
  return (
    <FoldCard id="time.freq" title="Posting frequency" description={shown.length ? `Posted on ${posted} of ${shown.length} ${shown.length === 1 ? "platform" : "platforms"} ${phrase}` : "Posts published through Outlly"} empty={!shown.length}>
      {shown.length ? (
        <ul className="space-y-2">
          {shown.map((b) => (
            <li key={b.platform} className="flex items-center gap-2.5 text-[15px]">
              <PlatformOrb platform={b.platform} size={22} />
              <span className="min-w-0 flex-1 truncate font-medium">{PLATFORM_META[b.platform].name}</span>
              {b.posts > 0 ? (
                <span className="tabular-nums">
                  {b.posts} {b.posts === 1 ? "post" : "posts"}
                  {weeks && <span className="text-muted-foreground"> · {(b.posts / weeks).toFixed(1)} a week</span>}
                </span>
              ) : (
                <span className="text-sm text-muted-foreground">No posts yet</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nothing published through Outlly in this range.</p>
      )}
    </FoldCard>
  );
}

/** renderedAt: when the server built this page; a copy prefetched from the nav (1039) can be a while old. */
/** What the page shows or was asked for: a range, your own dates when it is not a preset, and whose numbers (`?account=`). */
type Ask = { d: number; acct: string | null; c: Custom | null };
const askUrl = ({ d, acct, c }: Ask) => `/api/analytics?days=${d}${c ? `&from=${c.from}&to=${c.to}` : ""}${acct ? `&account=${encodeURIComponent(acct)}` : ""}`;

export function AnalyticsView({ initial, connected, profiles, focusAccount = null, renderedAt, maxDays = 90, reports = { csv: true, pdf: true }, historyScope = null }: { initial: AnalyticsSummary; connected: Partial<Record<Platform, boolean>>; profiles: ProfileRow[]; focusAccount?: string | null; renderedAt?: number; maxDays?: number; reports?: { csv: boolean; pdf: boolean }; historyScope?: string | null }) {
  // R1624: whose numbers these are. Null is the page's own start: every profile, or the one picked on Home (`home`).
  // "all" is every profile said out loud while one is picked on Home; anything else is a list of account ids.
  const bar = useMemo(() => profiles.map(toBarProfile), [profiles]);
  const home = useMemo(() => cleanPick(initial.accountIds ?? [], bar), [initial.accountIds, bar]);
  const pickOf = (acct: string | null) => (acct === null ? home : cleanPick(readPick(acct), bar));
  const askFor = (pick: readonly string[]) => (samePick(pick, home) ? null : (pickParam(pick) ?? ALL_PROFILES));

  // 1114: the range and profiles you left Analytics on come back with you from another tab (a ?account= link wins).
  // A kept range paints in the first frame when its numbers are still remembered, else it loads like a click.
  const kept = useTabMemory<{ d: number; acct: string | null }>("analytics", (v) => {
    const o = v as { d?: unknown; acct?: unknown } | null;
    return o && typeof o.d === "number" && RANGES.some((r) => r.d === o.d) && o.d <= maxDays && (o.acct === null || (typeof o.acct === "string" && o.acct.length <= 6500)) ? (o as { d: number; acct: string | null }) : null;
  });
  const [open] = useState(() => {
    const linked = focusAccount ? cleanPick(readPick(focusAccount), bar) : [];
    const page: Ask = { d: initial.rangeDays, acct: null, c: null };
    const was = kept.saved;
    const want: Ask = linked.length ? { ...page, acct: askFor(linked) } : was ? { ...page, d: was.d, acct: was.acct === null ? null : askFor(pickOf(was.acct)) } : page;
    const there = want.d === page.d && want.acct === page.acct;
    const hit = there ? initial : peekCached<AnalyticsSummary>(askUrl(want));
    return { want, data: hit ?? initial, at: hit ? want : page };
  });
  const [data, setData] = useState(open.data);
  /** What the numbers on screen belong to, and what was asked for last. They differ only while the page is loading. */
  const [at, setAt] = useState<Ask>(open.at);
  const [ask, setAsk] = useState<Ask>(open.want);
  const [turns] = useState(latest);
  const [failed, setFailed] = useState<Ask | null>(null);
  const reduce = useReducedMotion();
  const live = useLivePlatforms();
  const [loading, setLoading] = useState(false);
  const preset = RANGES.find((r) => r.d === data.rangeDays) ?? RANGES[1];
  // 1140: a custom range names its own dates, so the headline and the chart label say exactly what they cover.
  // 1154: the sentence follows the window the numbers really cover ("in the last 30 days", or the exact dates).
  const range = { ...preset, label: data.window.custom ? rangeLabel(data.window) : preset.label, phrase: rangePhrase(data.window) };

  // 1140: your own dates, and which metric the chart draws. Both only re-cut numbers that are already here.
  const [openCustom, setOpenCustom] = useState(false);
  const [metric, setMetric] = useState<ChartMetric>("views");
  const { save } = kept;
  useEffect(() => save({ d: at.d, acct: at.acct }), [at.d, at.acct, save]);
  /**
   * The one loader. The bar and the range pill show what was asked for at once; the numbers follow, dimmed until then.
   * A newer ask cancels the one before it, and an answer that is no longer the last one asked for is dropped, so the
   * numbers of one profile never land under another's name. A failed ask goes back to what the numbers belong to.
   */
  const load = async (want: Ask, quiet = false) => {
    const turn = turns.next();
    setFailed(null);
    setAsk(want);
    if (!quiet) setLoading(true);
    try {
      // Ranges are warmed once the page is idle (below), so switching is usually instant.
      const next = await cachedApi<AnalyticsSummary>(askUrl(want), quiet ? 0 : 60_000, turn.signal);
      if (!turn.live()) return;
      // The server only keeps the dates your plan covers and the profiles you may see; the answer says which.
      const got: Ask = { d: next.window.custom ? want.d : next.rangeDays, acct: askFor(cleanPick(next.accountIds ?? [], bar)), c: next.window.custom ? want.c : null };
      setData(next);
      setAt(got);
      setAsk(got);
    } catch (e) {
      if (!turn.live()) return;
      setAsk(at);
      if (!quiet) setFailed(want);
      else throw e;
    } finally {
      if (turn.live()) setLoading(false);
    }
  };
  useEffect(() => {
    const was = focusAccount ? null : kept.late();
    const back: Ask | null = was && { ...at, d: was.d, acct: was.acct === null ? null : askFor(pickOf(was.acct)) };
    // A spike alert links here with ?account=, or 1114: a kept range or pick that the first frame couldn't show yet.
    if (open.want !== open.at) void load(open.want);
    // R1624: a full reload draws the page's own start first (the server does not know this tab), then what the tab held.
    else if (back && (back.d !== at.d || back.acct !== at.acct)) void load(back);
    // A copy from the background preload may be a minute or two old, or from before a change made in this tab:
    // update it quietly (1039, 1114: judged on the server's clock).
    else if (isStale(renderedAt, 30_000, lastWriteAt())) void load(at, true).catch(() => {});
    // The other ranges, so a switch doesn't wait on the server. 1114: not with nothing connected (no numbers to switch).
    const idle = Object.values(connected).some(Boolean) ? whenIdle(() => RANGES.forEach((r) => r.d !== initial.rangeDays && r.d <= Math.min(maxDays, 90) && warmApi(askUrl({ d: r.d, acct: null, c: null }))), 1200) : undefined;
    return () => {
      idle?.();
      turns.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pick = useMemo(() => pickOf(ask.acct), [ask.acct, home, bar]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickedFaces = useMemo(() => (pick.length ? bar.filter((a) => pick.includes(a.id)).map((a) => ({ id: a.id, platform: a.platform })) : undefined), [pick, bar]);
  const setPick = (next: readonly string[]) => {
    const acct = askFor(next);
    if (acct !== ask.acct) void load({ ...ask, acct });
  };
  const setRange = (d: number) => {
    setOpenCustom(false);
    if (d !== ask.d || ask.c) void load({ ...ask, d, c: null });
  };
  const [refreshing, setRefreshing] = useState(false);
  const [freshAt, setFreshAt] = useState<number | null>(null);
  const refresh = () => {
    if (refreshing || loading) return;
    setRefreshing(true);
    void load(at, true)
      .then(() => setFreshAt(Date.now()))
      .catch(() => setFailed(at))
      .finally(() => setRefreshing(false));
  };

  // R1514: which view of the page is open (?view=, Overview by default). The tab bar changes it in place
  // (history.pushState), so the numbers, range and account pick stay as they are.
  const params = useSearchParams();
  const view = viewOf(params?.get("view"));
  const focus = view !== "overview";
  const show = (g: string) => !focus || VIEW_GROUP[view as Exclude<ViewId, "overview">] === g;
  const stacks = useStacks(data);
  /** A link to another view of this page swaps it in place, like the tabs, and goes back to the top. */
  const onView: ViewLink = (e, href) => {
    if (!/^\/analytics(\?view=[a-z-]+)?$/.test(href) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    // Any other param (a spike alert's ?account=) stays in the address.
    window.history.pushState(null, "", withView(window.location.search, viewOf(new URL(href, window.location.origin).searchParams.get("view"))));
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  };


  const anyConnected = Object.values(connected).some(Boolean);
  // Brand-new studio: nothing connected and nothing published. A review and live counter would only
  // shimmer at zero, so show the one thing that unlocks this page instead.
  if (!data.hasData && !anyConnected) {
    return (
      // No tab bar on this screen: the layout's bar hides itself when it finds data-analytics-empty (globals.css).
      <div className={cn(FRAME, "pt-8 lg:pt-12")} data-analytics-empty="">
        <div className="flex min-h-[60dvh] flex-col items-center justify-center text-center">
          <Icon3D name="analytics" size={104} className="animate-bob mb-7" />
          <h1 className="display text-[clamp(2.2rem,5vw,3.2rem)]">Connect a place to see your numbers.</h1>
          <p className="mt-3 max-w-md text-muted-foreground">
            Link an account like Instagram or YouTube and its views show up here live. Once you publish through Outlly, this page compares how each post did everywhere it went.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Button asChild variant="lime" size="lg">
              <Link href="/accounts">Connect an account</Link>
            </Button>
            <Button asChild variant="outline" size="lg">
              <Link href="/create">
                <Plus className="h-5 w-5" aria-hidden="true" /> Make your first one
              </Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // 1154: a comparison is only drawn when the period before was tracked too (lib/analytics/trend.ts).
  const viewsTrend = trend(data.totals.views, data.previous.views, data.periods, data.coverage);
  const change = viewsTrend.kind === "change" ? viewsTrend.pct : null;
  const lead = leadPlatform(data.byPlatform);
  const landed = data.byPlatform.filter((b) => b.views > 0);
  const shownP = landed.length ? landed : data.byPlatform.filter((b) => b.connected);
  const quiet = landed.length ? data.byPlatform.filter((b) => b.views <= 0 && b.connected) : [];
  // 1140: a platform you have not linked is listed as not connected, with the way to fix it, never as a zero.
  const offline = data.byPlatform.filter((b) => !b.connected && b.views <= 0);
  const maxP = Math.max(...shownP.map((b) => b.views), 1);
  const names = (xs: { platform: Platform }[]) => {
    const n = xs.map((x) => PLATFORM_META[x.platform].name);
    return n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}` : n[0];
  };
  const nameOf = (p: string) => ({ platform: p, name: PLATFORM_META[p as Platform]?.name ?? p });

  // 1140 KPI cards: only the metrics the platforms in view actually report, and a note saying what is
  // counted and what is left out. A platform with no per-post reader never contributes a zero.
  const active = data.byPlatform.filter((b) => b.reader && (b.posts > 0 || b.views > 0)).map((b) => b.platform);
  const cards = kpiMetrics(active.length ? active : data.byPlatform.filter((b) => b.reader && b.connected).map((b) => b.platform));
  const counted = cards.length ? cards[cards.length - 1].from : [];
  const leftOut = [...new Set(cards.flatMap((c) => c.missing))];
  const note = combinedNote(counted.map(nameOf), leftOut.map(nameOf));

  // R1288: the series behind the views and engagement cards. Likes, comments, shares and saves have no daily
  // series in the summary, so their cards draw no line rather than an invented one.
  // Day keys ("2026-12-01") are UTC midnight: read them in UTC so the server and every browser print the same day.
  const dayName = (d: string) => new Date(d).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const engaged = data.engagementSeries.filter((p): p is { date: string; value: number } => p.value !== null);
  // R1619: a day no account synced is left out of the sparkline, the way the area chart leaves a gap.
  const viewDays = data.series.filter((row) => PLATFORMS.some((p) => typeof row[p] === "number"));
  const engTrend = pointsTrend(data.totals.engagement, data.previous.engagement, data.totals.views, data.previous.views, data.periods, data.coverage);
  const kpiSeries: Partial<Record<"views" | "engagement", { values: number[]; labels: string[]; delta: number | null; note?: string; unit?: (n: number) => string }>> = {
    views: {
      values: viewDays.map((row) => PLATFORMS.reduce((n, p) => n + (row[p] ?? 0), 0)),
      labels: viewDays.map((row) => dayName(row.date)),
      delta: change,
      note: viewsTrend.kind === "change" ? undefined : TREND_SHORT[viewsTrend.kind],
    },
    engagement: {
      values: engaged.map((p) => p.value),
      labels: engaged.map((p) => dayName(p.date)),
      delta: engTrend.kind === "change" ? engTrend.pct : null,
      note: engTrend.kind === "change" ? undefined : TREND_SHORT[engTrend.kind],
      unit: (n) => `${n >= 10 ? Math.round(n) : n.toFixed(1)} pts`,
    },
  };
  const spanText = data.window.custom ? rangeLabel(data.window) : `Last ${preset.label}`;

  // Named from the profiles these numbers belong to (`at`), never from a pick that is still loading.
  const shownPick = pickOf(at.acct);
  const inView = bar.filter((a) => picks(shownPick, a.id));
  const drilled = shownPick.length === 1 ? (inView[0] ?? null) : null;
  // The chart draws what the data holds, plus whatever is live, so a platform switched on mid-range is never
  // left out of a total it is already part of. R1624: with profiles picked, a platform none of them is on stays out.
  const drawn = PLATFORMS.filter((p) => (live.includes(p) && (!shownPick.length || inView.some((a) => a.platform === p))) || data.byPlatform.some((b) => b.platform === p && b.views > 0));
  // The headline is chosen from the numbers themselves (lib/analytics/core headline), so it never claims
  // growth that the snapshots do not hold.
  const head = buildHeadline({
    views: data.totals.views,
    previousViews: data.previous.views,
    followerGain: (() => {
      const best2 = data.followerHistory
        .filter((h) => h.points.length >= 2)
        .map((h) => ({ h, gain: h.points[h.points.length - 1].value - h.points[0].value }))
        .sort((a, b) => b.gain - a.gain)[0];
      if (!best2 || best2.gain <= 0) return null;
      // "Your Instagram profile" is only clear when there is one; with several in view, or one picked, it is named.
      const who = drilled || inView.filter((a) => a.platform === best2.h.platform).length > 1 ? fmtHandle(best2.h.username) : null;
      return { platform: best2.h.platform, name: PLATFORM_META[best2.h.platform].name, metric: best2.h.metric, gain: best2.gain, who };
    })(),
    bestPlatform: lead ? { platform: lead.row.platform, name: PLATFORM_META[lead.row.platform].name, share: lead.share } : null,
    bestDay: data.bestDay,
    bestDayLift: data.bestDayLift,
    viewsTrend,
    posts: data.byPlatform.reduce((n, b) => n + b.posts, 0),
    // R1624: the dates have their own line under the headline.
    rangePhrase: "",
    accountName: drilled ? fmtHandle(drilled.name) : shownPick.length ? pickText(shownPick, bar) : null,
  });

  // Follower history, one line per account: never one summed line, because each platform counts its own way.
  const follow = (() => {
    const lines = data.followerHistory.filter((h) => h.points.length >= 2);
    const days = [...new Set(lines.flatMap((h) => h.points.map((p) => p.date)))].sort();
    const rows = days.map((date) => {
      const row: Record<string, string | number | null> = { date };
      for (const h of lines) row[h.accountId] = h.points.find((p) => p.date === date)?.value ?? null;
      return row;
    });
    return { lines, rows };
  })();
  const chartLabel =
    metric === "views"
      ? `Daily views by platform over ${range.label}. Total ${compact(data.totals.views)}.`
      : metric === "engagement"
        ? `Interactions per view each day over ${range.label}. Days with no views are left blank.`
        : `Follower count per account over ${range.label}.`;

  // R1514: the platforms linked to you, in the tab bar's order, for the links into each platform's own tab.
  const linked = platformTabs(live, Object.fromEntries(PLATFORMS.filter((p) => connected[p]).map((p) => [p, "connected" as const]))).map((t) => t.platform);
  const totalPosts = data.byPlatform.reduce((n, b) => n + b.posts, 0);
  const steps = nextSteps({
    viewsTrend,
    engagementTrend: engTrend,
    rangePhrase: range.phrase,
    lead: lead ? { platform: lead.row.platform, name: PLATFORM_META[lead.row.platform].name, share: lead.share } : null,
    bestDay: data.bestDay,
    bestDayLift: data.bestDayLift,
    top: data.top ? { postId: data.top.postId, title: data.top.title, views: data.top.views, name: PLATFORM_META[data.top.platform].name, vsAverage: vsAverage(data.top.views, data.avgViews) } : null,
    // Only platforms Outlly reads per-post views on: elsewhere no views is not news, it is never measured.
    quiet: quiet.filter((b) => b.reader).map((b) => ({ platform: b.platform, name: PLATFORM_META[b.platform].name })),
    posts: totalPosts,
  });
  const showCompare = data.byAccount.length >= 2;
  // Up or down, said on the chart itself (the same fair-comparison rule as the cards).
  const pts = (n: number) => `${Math.abs(n) >= 10 ? Math.round(Math.abs(n)) : Math.abs(n).toFixed(1)} points`;
  const trendNote =
    metric === "views"
      ? change !== null
        ? Math.abs(change) < 1
          ? "About the same views as the period before"
          : `${Math.round(Math.abs(change))}% ${change >= 0 ? "more" : "fewer"} views than the period before`
        : spanText
      : metric === "engagement"
        ? engTrend.kind === "change"
          ? Math.abs(engTrend.pct) < 0.1
            ? "About the same engagement as the period before"
            : `${pts(engTrend.pct)} ${engTrend.pct >= 0 ? "higher" : "lower"} than the period before`
          : "Interactions per view, each day"
        : "One line per account, from Outlly's daily counts";

  // The cards rise in themselves (.kpi-in), so the page entrance moves this row as one block. R1288: each is a
  // StatCard; views and engagement draw their daily series (scrub it), the stored-only counts keep the same
  // height with no line, and a comparison only shows when trend() says it is fair.
  const kpis = (
    <>
      <StatGrid min={150} className="sm:gap-3">
        {cards.map((c, i, all) => {
          const k = kpiSeries[c.metric as "views" | "engagement"];
          const total = c.metric === "engagement" ? data.totals.engagement : data.totals[c.metric];
          return (
            <StatCard
              key={c.metric}
              label={METRIC_TITLE[c.metric]}
              value={total}
              format={formatOf(c.metric === "engagement" ? "pct" : "compact")}
              trend={k?.values ?? [total]}
              trendLabels={k?.labels}
              sparkline={!!k && k.values.length > 1}
              delta={k ? k.delta : null}
              deltaNote={k?.note}
              deltaFormat={k?.unit}
              period={k && k.delta !== null ? "vs the period before" : spanText}
              className={cn("kpi-in glass rounded-[22px]", i === all.length - 1 && all.length % 2 === 1 && "max-sm:col-span-full")}
              style={riseIndex(i)}
            >
              {c.missing.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Not reported by {names(c.missing.map((p) => ({ platform: p as Platform })))}</p>}
            </StatCard>
          );
        })}
      </StatGrid>
      {/* Says what the combined numbers add up, and what they leave out. */}
      {/* R1399: what is added up and what is not, one tap away instead of a paragraph under the cards. */}
      <InfoNote label="How these totals are counted" className="mt-2">{note}</InfoNote>
    </>
  );

  /* R1514 "Reach and performance" on the Overview: views, engagement or followers over the range, with whether it
     went up or down said in words. Its own switch only shows while the card is open. */
  const trendCard = (
    <FoldCard
      id="ov.trend"
      titleId="trend"
      title={metric === "views" ? "Views over time" : metric === "engagement" ? "Engagement over time" : "Followers over time"}
      description={trendNote}
      actions={
        /* 1140: the same window, a different measure. Nothing is refetched, so switching is instant. */
        <div role="radiogroup" aria-label="Chart metric" className="gseg flex max-w-full gap-1 overflow-x-auto rounded-full bg-secondary/60 p-1 hairline scrollbar-none">
          {CHART_METRICS.map((m) => (
            <button key={m.k} type="button" role="radio" aria-checked={metric === m.k} onClick={() => setMetric(m.k)} className={cn("relative h-9 shrink-0 whitespace-nowrap touch:h-11 rounded-full px-3 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", metric === m.k ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
              {metric === m.k && <motion.span layoutId="chart-metric" className="gseg-pane absolute inset-0 rounded-full bg-background shadow-sm" transition={T.glide} />}
              <span className="relative">{m.label}</span>
            </button>
          ))}
        </div>
      }
    >
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {metric === "followers"
          ? follow.lines.map((h) => (
              <li key={h.accountId} className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: PLATFORM_HALO[h.platform] }} aria-hidden="true" /> {fmtHandle(h.username)}
                <span className="sr-only"> {h.metric}</span>
              </li>
            ))
          : drawn.map((p) => (
              <li key={p} className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: PLATFORM_HALO[p] }} aria-hidden="true" /> {PLATFORM_META[p].name}
              </li>
            ))}
      </ul>
      {metaNote(data.meta) && <p className="mb-2 text-xs text-muted-foreground">{metaNote(data.meta)}</p>}
      {/* Grows with the card next to it, so the chart never floats in an empty box. */}
      <div className="h-[280px] lg:h-auto lg:min-h-[280px] lg:flex-1" role="img" aria-label={chartLabel}>
        {metric === "views" ? (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data.series} margin={{ top: 6, right: 6, left: -12, bottom: 0 }}>
              <defs>
                {drawn.map((p) => (
                  <linearGradient key={p} id={`g-${p}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={PLATFORM_HALO[p]} stopOpacity={0.38} />
                    <stop offset="100%" stopColor={PLATFORM_HALO[p]} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid vertical={false} stroke="hsl(var(--foreground) / 0.06)" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 13 }} tickFormatter={(d: string) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" })} minTickGap={32} />
              <YAxis tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 13 }} tickFormatter={(n: number) => compact(n)} width={52} />
              <Tooltip
                cursor={{ stroke: "hsl(var(--foreground) / 0.2)" }}
                contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 16, fontSize: 13, boxShadow: "var(--glass-shadow)", color: "hsl(var(--popover-foreground))" }}
                itemStyle={{ color: "hsl(var(--popover-foreground))" }}
                labelStyle={{ color: "hsl(var(--muted-foreground))" }}
                labelFormatter={(d: string) => new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                formatter={(v, n: string) => [typeof v === "number" ? compact(v) : "Not synced that day", PLATFORM_META[n as keyof typeof PLATFORM_META]?.name ?? n]}
              />
              {drawn.map((p, i) => (
                <Area {...chartMotion(reduce, i)} key={p} type="monotone" dataKey={p} stackId="1" stroke={PLATFORM_HALO[p]} strokeWidth={2} fill={`url(#g-${p})`} />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        ) : metric === "engagement" ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data.engagementSeries} margin={{ top: 6, right: 6, left: -12, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--foreground) / 0.06)" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 13 }} tickFormatter={(d: string) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" })} minTickGap={32} />
              <YAxis tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 13 }} tickFormatter={(n: number) => `${n.toFixed(0)}%`} width={52} />
              <Tooltip
                contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 16, fontSize: 13, boxShadow: "var(--glass-shadow)", color: "hsl(var(--popover-foreground))" }}
                labelFormatter={(d: string) => new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                formatter={(v: number) => [`${v.toFixed(1)}%`, "Engaged"]}
              />
              {/* connectNulls stays off: a day with no views has no engagement rate, so the line breaks. */}
              <Line type="monotone" dataKey="value" connectNulls={false} stroke="hsl(var(--primary))" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        ) : follow.lines.length ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={follow.rows} margin={{ top: 6, right: 6, left: -12, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--foreground) / 0.06)" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 13 }} tickFormatter={(d: string) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" })} minTickGap={32} />
              <YAxis tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 13 }} tickFormatter={(n: number) => compact(n)} width={52} domain={["auto", "auto"]} />
              <Tooltip
                contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 16, fontSize: 13, boxShadow: "var(--glass-shadow)", color: "hsl(var(--popover-foreground))" }}
                labelFormatter={(d: string) => new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                formatter={(v: number, n: string) => [compact(v), follow.lines.find((h) => h.accountId === n)?.username ?? n]}
              />
              {follow.lines.map((h) => (
                <Line key={h.accountId} type="monotone" dataKey={h.accountId} connectNulls={false} stroke={PLATFORM_HALO[h.platform]} strokeWidth={2} dot={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          /* Honest empty state: no invented zeroes, just what is missing and when it will be there. */
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <p className="text-base font-medium">No follower history yet.</p>
            <p className="mt-2 max-w-sm text-sm text-muted-foreground">Outlly saves one follower count a day for each connected account. This chart appears once there are two days to compare, so nothing here has to be guessed.</p>
          </div>
        )}
      </div>
    </FoldCard>
  );

  /* Where the views landed, one row per platform. A platform with no views, or not linked, says so under the list
     (never a zero bar) and that line stays in view when the card is closed. */
  const whereCard = (
    <FoldCard
      id="perf.where"
      titleId="where"
      title="Where it landed"
      description="Views, and the share who engaged, by platform"
      footnote={
        (quiet.length > 0 || offline.length > 0) && (
          <div className="mt-4 border-t border-border/60 pt-3">
            {quiet.length > 0 && <p className="text-sm text-muted-foreground">No views yet on {names(quiet)}.</p>}
            {offline.length > 0 && (
              <ul className={cn("space-y-1", quiet.length > 0 && "mt-2")}>
                {offline.map((b) => (
                  <li key={b.platform} className="flex items-center gap-2.5 text-[15px]">
                    <PlatformOrb platform={b.platform} size={24} />
                    <span className="font-medium">{PLATFORM_META[b.platform].name}</span>
                    <span className="text-sm text-muted-foreground">Not connected</span>
                    <Link href="/accounts" className="ml-auto inline-flex min-h-11 items-center rounded-full px-3 text-sm font-semibold text-lime-ink underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                      Connect<span className="sr-only"> {PLATFORM_META[b.platform].name}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      }
    >
      <ul className="space-y-3.5">
        {shownP.map((b, i) => (
          <li key={b.platform}>
            {/* 1140: each row opens that platform's own dashboard. */}
            <Link href={`/analytics/${b.platform}`} className="block rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" aria-label={`${PLATFORM_META[b.platform].name} dashboard`}>
              <div className="mb-1.5 flex items-center gap-2.5 text-[15px]">
                <PlatformOrb platform={b.platform} size={24} />
                <span className="font-medium">{PLATFORM_META[b.platform].name}</span>
                <span className="tabular ml-auto font-semibold">{compact(b.views)}<span className="sr-only"> views</span></span>
                <span className="tabular w-14 text-right text-muted-foreground">{b.engagement.toFixed(1)}%<span className="sr-only"> engaged</span></span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
                <motion.div className="h-full rounded-full" style={{ background: PLATFORM_HALO[b.platform] }} initial={{ width: 0 }} animate={{ width: `${(b.views / maxP) * 100}%` }} transition={reduce ? { duration: 0 } : { delay: 0.2 + i * 0.08, duration: 0.7, ease: "easeInOut" }} />
              </div>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-muted-foreground">Engaged is likes, comments and shares per view. Pick a platform for its own dashboard.</p>
    </FoldCard>
  );

  /* Said while the Performance group is closed too: which platforms are not connected (open, the card's footnote says it). */
  const perfNotice = offline.length > 0 && (
    <p className="flex flex-wrap items-center gap-x-2 pl-11 text-sm text-muted-foreground">
      Not connected: {names(offline)}.
      <Link href="/accounts" className={textLink}>
        Connect<span className="sr-only"> {names(offline)}</span>
      </Link>
    </p>
  );

  const standout = data.top && (
    <Link href="/content" className="group relative flex min-h-[150px] overflow-hidden rounded-[24px] p-5 hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:p-6">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {data.top.thumbnailUrl && <img src={data.top.thumbnailUrl} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover opacity-40 transition duration-700 group-hover:scale-105 motion-reduce:transition-none dark:opacity-50" />}
      <div className="absolute inset-0 bg-gradient-to-t from-background via-background/70 to-transparent" />
      <div className="relative mt-auto">
        <p className="mb-1.5 text-sm font-semibold text-muted-foreground">Your standout</p>
        <p className="text-lg font-semibold leading-tight tracking-tight sm:text-xl">{data.top.title}</p>
        <p className="mt-1.5 flex items-center gap-2 text-sm text-muted-foreground">
          <PlatformOrb platform={data.top.platform} size={20} /> {compact(data.top.views)} views on {PLATFORM_META[data.top.platform].name}
        </p>
      </div>
    </Link>
  );

  const ringBtn = cn("inline-grid h-11 w-11 shrink-0 place-items-center rounded-full transition-colors duration-150 [@media(hover:hover)]:hover:bg-secondary/70", ring);
  const dim = cn("transition-opacity duration-200 motion-reduce:transition-none", loading && "opacity-50");
  const barShown = bar.length > 1 || bar.some((a) => a.issue);
  /* R1624: the headline is the page's h1 on every view, with the range beside it because it changes exactly these
     numbers; the dates and the comparison are one line under it. R1625: refresh and download sit beside the range, so
     the profiles have the whole next row. Under 1024px: headline, dates, range and download, then the profiles.
     R1530: the Home Screen app leaves out the extra notes and the refresh button (it reloads by pulling down). */
  const header = (
    <header className={cn("-mb-2 mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 sm:mb-0 sm:mt-3 sm:gap-y-2", barShown && "lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:gap-x-2")} data-testid="analytics-header">
      <section aria-labelledby="insight" className={cn("col-span-2 min-w-0", barShown ? "lg:col-span-1 lg:pr-4" : "sm:col-span-1", dim)}>
        {/* R1618: never more than two lines. On a phone it scales with the screen (21px at 390, 19px at 360, 15px under 360). */}
        <h1 id="insight" className="display text-balance text-[clamp(1.0625rem,5.3vw,1.3125rem)] leading-[1.15] max-[359px]:text-[0.9375rem] sm:text-[clamp(1.35rem,2vw,1.9rem)] sm:leading-[1.12] pwa:sm:text-[1.5rem] pwa:leading-tight">
          {head.before}
          {head.value !== null && <span className="energy-text"><AnimatedNumber value={head.value} tier="main" id={head.variant === "views" ? "analytics:reach" : "analytics:headline"} /></span>}
          {head.after}
        </h1>
        <ul className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[13.5px] text-muted-foreground" data-testid="analytics-meta">
          {/* The dot sits in the space before the comparison, so it is cut off when the comparison starts its own line. */}
          <li className="min-w-0 overflow-hidden">
            <span className="-ml-3.5 flex flex-wrap items-center">
              <span className="pl-3.5 font-medium text-foreground">{rangeLabel(data.window)}</span>
              {head.compare && (
                <span className="relative flex items-center gap-1.5 pl-3.5">
                  <span aria-hidden="true" className="absolute left-1">
                    ·
                  </span>
                  {change !== null && Math.abs(change) >= 1 && (change >= 0 ? <ArrowUpRight className="h-4 w-4 text-success" aria-hidden="true" /> : <ArrowDownRight className="h-4 w-4 text-warning" aria-hidden="true" />)}
                  {head.compare}
                </span>
              )}
            </span>
          </li>
          {data.window.clamped && <li>Your plan keeps {maxDays} days of history, so the range was trimmed to fit.</li>}
          {head.notes.filter((n) => n !== head.compare).map((n) => (
            <li key={n} className="pwa:hidden [&:nth-child(n+3)]:hidden">{n}</li>
          ))}
        </ul>
      </section>
      {/* One profile connected, so no row of them: the range and the buttons share one place. */}
      <div className={barShown ? "contents" : "col-span-2 flex items-center justify-between gap-1 sm:col-span-1 sm:justify-end"}>
      <RangePicker value={ask.d} onPick={setRange} maxDays={maxDays} custom={!!ask.c} onCustom={() => setOpenCustom(true)} className={barShown ? "col-start-1 row-start-2 justify-self-start lg:col-start-2 lg:row-start-1" : undefined} />
      <div className={cn("flex items-center sm:gap-1", barShown && "col-start-2 row-start-2 justify-self-end lg:col-start-3 lg:row-start-1")}>
        <button type="button" onClick={refresh} aria-label="Refresh numbers" aria-busy={refreshing} title="Refresh numbers" className={cn(ringBtn, "text-muted-foreground [@media(hover:hover)]:hover:text-foreground pwa:hidden")}>
          <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
        </button>
        <span className="sr-only" aria-live="polite">{refreshing ? "Refreshing numbers" : freshAt ? "Numbers updated" : ""}</span>
        <ReportButtons days={at.d} from={at.c?.from ?? null} to={at.c?.to ?? null} account={at.acct} csv={reports.csv} pdf={reports.pdf} />
      </div>
      <ProfilesBar wide accounts={bar} pick={pick} onPick={setPick} label="Profiles in Analytics" problems={reconnectItems(profiles, view === "overview" ? "/analytics" : `/analytics?view=${view}`, "Sign in again so its numbers keep updating.")} phone className="col-span-full row-start-3 lg:row-start-2" />
      </div>
      {failed && (
        <p role="alert" className="col-span-full flex flex-wrap items-center gap-x-2 text-sm text-warning-ink">
          <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          Those numbers did not load, so you still see the last ones.
          <button type="button" onClick={() => void load(failed)} className={cn("inline-flex min-h-11 items-center px-1 font-semibold underline underline-offset-4", ring)}>Try again</button>
        </p>
      )}
      {openCustom && (
        <div className="col-span-full">
          <CustomRange
            value={ask.c}
            maxDays={maxDays}
            onApply={(c) => {
              setOpenCustom(false);
              void load({ ...ask, c });
            }}
            onClear={() => setRange(ask.d)}
          />
        </div>
      )}
    </header>
  );

  // Nothing from these profiles in this range. Not an error, and not a zero to compare: the live numbers of the accounts
  // are below, and the profiles and the range stay in reach above.
  if (!data.hasData) {
    return (
      <div className={FRAME} aria-busy={loading}>
        {header}
        <div className={dim}>
          <section aria-labelledby="nothing-yet" className="glass mt-4 flex flex-col gap-4 rounded-[24px] p-5 sm:flex-row sm:items-center sm:p-6">
            <Icon3D name="analytics" size={56} className="shrink-0" />
            <div className="min-w-0 flex-1">
              <h2 id="nothing-yet" className="text-lg font-semibold tracking-tight">{shownPick.length ? `No posts from ${pickText(shownPick, bar)} in this range` : "No posts through Outlly in this range"}</h2>
              <p className="mt-1 max-w-xl text-sm text-muted-foreground">{shownPick.length === 1 ? "Its" : "Your accounts'"} own numbers are live below. Posts you publish from Outlly are compared here.</p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {shownPick.length > 0 && <Button type="button" variant="outline" onClick={() => setPick([])}>Show all profiles</Button>}
              <Button asChild variant="lime">
                <Link href="/create">
                  <Plus className="h-4 w-4" aria-hidden="true" /> Create a post
                </Link>
              </Button>
            </div>
          </section>
          <LiveStrip connected={connected} picked={pickedFaces} />
          {historyScope && <AccountHistory key={historyScope} scope={historyScope} account={ask.acct} />}
        </div>
      </div>
    );
  }

  return (
    <div className={FRAME} aria-busy={loading}>
      {header}
      <div className={dim} data-testid="analytics-body">
      {/* R1514: Overview first. Key numbers, the trend, what to do next and what changed since your last visit. */}
      <FoldGroup id="ov" title="Overview" description="Key numbers, the trend and what to do next" icon={GROUP_ICON.ov} collapsible={!focus} hidden={!show("ov")}>
        {view !== "performance" && kpis}
        <div className="mt-3 grid gap-3 lg:grid-cols-[1.6fr_1fr]">
          {view !== "performance" && trendCard}
          <div className="grid content-start gap-3">
            <NextSteps steps={steps} onView={onView} />
            {standout}
          </div>
        </div>
        {/* R1456: since your last visit, views by account and where the interactions come from. */}
        <GrowthSince data={data} stacks={stacks} phrase={range.phrase} className="mt-3" />
      </FoldGroup>

      <FoldGroup id="perf" title="Performance" description="Where your views and interactions come from" icon={GROUP_ICON.perf} collapsible={!focus} hidden={!show("perf")} notice={perfNotice}>
        {view === "performance" && (
          <>
            {kpis}
            <div className="mt-3">{trendCard}</div>
          </>
        )}
        <div className={cn("grid gap-3 xl:grid-cols-2 xl:[&>*:last-child:nth-child(odd)]:col-span-2", view === "performance" && "mt-3")}>
          {whereCard}
          <ViewsByAccount stacks={stacks} rangeText={spanText} />
          <InteractionsFlow stacks={stacks} phrase={range.phrase} />
        </div>
        {linked.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="text-sm text-muted-foreground">Accounts reached and profile visits come from each platform:</p>
            <PlatformLinks platforms={linked} suffix="dashboard" />
          </div>
        )}
      </FoldGroup>

      <FoldGroup id="aud" title="Audience" description="Follower growth, and who your followers are" icon={GROUP_ICON.aud} collapsible={!focus} hidden={!show("aud")}>
        <div className="grid gap-3 lg:grid-cols-2">
          <FollowerGrowth history={data.followerHistory} phrase={range.phrase} />
          <FoldCard id="aud.details" title="Where followers are and when they are online" description="Follower countries and online hours come from each platform's own insights, where it shares them, so they live on its tab">
            <PlatformLinks platforms={linked} hash="audience" suffix="audience" />
          </FoldCard>
        </div>
      </FoldGroup>

      <FoldGroup id="content" title="Content performance" description="Your best posts and how each one did" icon={GROUP_ICON.content} collapsible={!focus} hidden={!show("content")}>
        <Standouts posts={data.standouts} avgViews={data.avgViews} />
        {historyScope && <AccountHistory key={historyScope} scope={historyScope} account={ask.acct} className="mt-3" />}
        {linked.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="text-sm text-muted-foreground">Reels, videos and carousels compared, per platform:</p>
            <PlatformLinks platforms={linked} hash="content-formats" suffix="formats" />
          </div>
        )}
      </FoldGroup>

      <FoldGroup id="time" title="Best time to post" description="Days, hours and how often you post" icon={GROUP_ICON.time} collapsible={!focus} hidden={!show("time")}>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <BestDays day={data.bestDay} lift={data.bestDayLift} phrase={range.phrase} />
          <BestHours platforms={linked} focused={view === "best-time"} visible={show("time")} />
          <Frequency rows={data.byPlatform} days={data.window.days} phrase={range.phrase} />
        </div>
      </FoldGroup>

      {/* R1383: the accounts' own live numbers, one card per account, following the profiles picked above. */}
      <FoldGroup id="plat" title="Platform insights" description="Live numbers straight from each connected account" icon={GROUP_ICON.plat} collapsible={!focus} hidden={!show("plat")}>
        <LiveStrip connected={connected} picked={pickedFaces} inGroup />
      </FoldGroup>

      {showCompare && (
        <FoldGroup id="adv" title="Advanced analytics" description="Compare accounts side by side" icon={GROUP_ICON.adv} collapsible={!focus} hidden={!show("adv")}>
          <Compare key={data.byAccount.map((a) => a.accountId).sort().join()} accounts={data.byAccount} />
        </FoldGroup>
      )}
      </div>
    </div>
  );
}
