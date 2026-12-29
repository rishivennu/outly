"use client";
import { useMemo } from "react";
import { FoldCard } from "./Fold";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { SinceLastVisit, type VisitChange, type VisitContext } from "@/components/ui/stacks/SinceLastVisit";
import { Sankey, type SankeyLink, type SankeyNode } from "@/components/ui/stacks/Sankey";
import { Treemap, type TreeDatum } from "@/components/ui/stacks/Treemap";
import { signed } from "@/components/ui/stacks/core";
import { fmtHandle } from "@/lib/handle";
import { PLATFORMS, PLATFORM_META, type Platform } from "@/lib/domain";
import { compact } from "@/lib/utils";
import type { AnalyticsSummary } from "@/lib/analytics";

const full = (n: number) => Math.round(n).toLocaleString("en-IN");
const KINDS = [
  { k: "likes", label: "Likes" },
  { k: "comments", label: "Comments" },
  { k: "shares", label: "Shares" },
  { k: "saves", label: "Saves" },
] as const;

/** The newest value on or before a day, from one account's daily follower points. */
function valueOn(points: { date: string; value: number }[], day: string) {
  let v: number | null = null;
  for (const p of points) if (p.date.slice(0, 10) <= day) v = p.value;
  return v;
}

/**
 * R1456 studio analytics panels: what changed since your last visit, where the interactions come from (platform to
 * likes, comments, shares and saves) and which accounts carry the views. Each panel only shows when its numbers hold
 * something, so a new account sees no empty frames. R1514: three cards, each folding on its own, placed by the
 * Analytics groups (growth in Overview, the treemap and the flow in Performance).
 */
export function useStacks(data: AnalyticsSummary) {
  // R1619: a day no account synced is null in the series; it is left out here, never drawn as 0.
  const daily = useMemo(() => data.series.filter((row) => PLATFORMS.some((p) => typeof row[p] === "number")).map((row) => ({ date: row.date, value: PLATFORMS.reduce((n, p) => n + (row[p] ?? 0), 0) })), [data.series]);

  const flow = useMemo(() => {
    const rows = data.byPlatform.filter((b) => KINDS.some(({ k }) => (b[k] ?? 0) > 0));
    const nodes: SankeyNode[] = [...rows.map((b) => ({ id: b.platform, label: PLATFORM_META[b.platform].name })), ...KINDS.map(({ k, label }) => ({ id: `k-${k}`, label }))];
    const links: SankeyLink[] = rows.flatMap((b) => KINDS.map(({ k }) => ({ source: b.platform, target: `k-${k}`, value: b[k] ?? 0 })));
    const lead = [...rows].sort((a, b) => KINDS.reduce((n, { k }) => n + b[k], 0) - KINDS.reduce((n, { k }) => n + a[k], 0))[0];
    const top = lead ? [...KINDS].sort((a, b) => lead[b.k] - lead[a.k])[0] : null;
    return { nodes, links, rows: rows.length, highlight: lead && top ? [lead.platform, `k-${top.k}`] : [] };
  }, [data.byPlatform]);

  const tree = useMemo(() => {
    const by = new Map<Platform, { label: string; value: number }[]>();
    for (const a of data.byAccount) if (a.views > 0) by.set(a.platform, [...(by.get(a.platform) ?? []), { label: fmtHandle(a.username), value: a.views }]);
    const out: TreeDatum[] = [...by.entries()].map(([p, accs]) => (accs.length > 1 ? { label: PLATFORM_META[p].name, value: 0, children: accs } : { label: `${PLATFORM_META[p].name} \u00b7 ${accs[0].label}`, value: accs[0].value }));
    return { data: out, accounts: [...by.values()].reduce((n, a) => n + a.length, 0) };
  }, [data.byAccount]);

  return { daily, flow, tree, showTree: tree.accounts >= 2, showFlow: flow.rows > 0 };
}
type Stacks = ReturnType<typeof useStacks>;

/** Growth summary: views per day with what changed since your last visit (followers first, then views by platform). */
export function GrowthSince({ data, stacks, phrase, className }: { data: AnalyticsSummary; stacks: Stacks; phrase: string; className?: string }) {
  const changes = (ctx: VisitContext): VisitChange[] => {
    const after = data.series.filter((row) => row.date.slice(0, 10) > ctx.date.slice(0, 10));
    const views: VisitChange[] = PLATFORMS.map((p) => ({ p, v: after.reduce((n, row) => n + (row[p] ?? 0), 0) }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v)
      .map((x) => ({ id: `v-${x.p}`, label: `${PLATFORM_META[x.p].name} views`, value: `+${compact(x.v)}`, icon: <PlatformOrb platform={x.p} size={20} /> }));
    const newest = data.series[data.series.length - 1]?.date.slice(0, 10) ?? "";
    const follows: VisitChange[] = data.followerHistory.flatMap((h) => {
      const then = valueOn(h.points, ctx.date);
      const now = valueOn(h.points, newest);
      if (then === null || now === null || now === then) return [];
      return [{ id: `f-${h.accountId}`, label: `${fmtHandle(h.username)} ${h.metric}`, meta: PLATFORM_META[h.platform].name, value: signed(now - then, full), icon: <PlatformOrb platform={h.platform} size={20} /> }];
    });
    return [...follows, ...views].slice(0, 8);
  };
  return (
    <FoldCard id="ov.growth" title="Since your last visit" titleId="slv-views" className={className}>
      <SinceLastVisit storageKey="studio.analytics.views" data={stacks.daily} subtitle={`Views per day ${phrase}`} unit="views" format={compact} changes={changes} changesTitle="What changed" />
    </FoldCard>
  );
}

/** Which accounts carry the views (two or more accounts with views). */
export function ViewsByAccount({ stacks, rangeText, className }: { stacks: Stacks; rangeText: string; className?: string }) {
  if (!stacks.showTree) return null;
  return (
    <FoldCard id="perf.accounts" title="Views by account" titleId="tm-accounts" className={className}>
      <Treemap data={stacks.tree.data} description={rangeText} totalLabel="views" valueLabel="Views" format={compact} formatDetail={full} period={rangeText} height={300} />
    </FoldCard>
  );
}

/** Where interactions come from: platform to likes, comments, shares and saves. */
export function InteractionsFlow({ stacks, phrase, className }: { stacks: Stacks; phrase: string; className?: string }) {
  if (!stacks.showFlow) return null;
  return (
    <FoldCard id="perf.flow" title="Where interactions come from" titleId="sk-engage" className={className}>
      <Sankey nodes={stacks.flow.nodes} links={stacks.flow.links} highlight={stacks.flow.highlight} description={`Likes, comments, shares and saves by platform ${phrase}`} totalLabel="interactions" format={compact} height={260} />
    </FoldCard>
  );
}
