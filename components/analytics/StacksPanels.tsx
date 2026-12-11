"use client";
import { useMemo } from "react";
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
 * R1456 studio analytics panels, under the trend chart: what changed since your last visit, where the interactions
 * come from (platform to likes, comments, shares and saves) and which accounts carry the views. Each panel only
 * shows when its numbers hold something, so a new account sees no empty frames.
 */
export function AnalyticsStacks({ data, rangeText, phrase }: { data: AnalyticsSummary; rangeText: string; phrase: string }) {
  const daily = useMemo(() => data.series.map((row) => ({ date: row.date, value: PLATFORMS.reduce((n, p) => n + (row[p] ?? 0), 0) })), [data.series]);

  const changes = (ctx: VisitContext): VisitChange[] => {
    const after = data.series.slice(ctx.index + 1);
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

  const showTree = tree.accounts >= 2;
  const showFlow = flow.rows > 0;

  return (
    <>
      <div className={showTree ? "mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2 [&>*]:min-w-0" : "mt-3"}>
        <section aria-labelledby="slv-views" className="glass rounded-[28px] p-5 sm:p-6">
          <SinceLastVisit
            storageKey="studio.analytics.views"
            data={daily}
            title="Since your last visit"
            titleAs="h2"
            titleId="slv-views"
            subtitle={`Views per day ${phrase}`}
            unit="views"
            format={compact}
            changes={changes}
            changesTitle="What changed"
          />
        </section>
        {showTree && (
          <section aria-labelledby="tm-accounts" className="glass rounded-[28px] p-5 sm:p-6">
            <Treemap
              data={tree.data}
              title="Views by account"
              titleAs="h2"
              titleId="tm-accounts"
              description={rangeText}
              totalLabel="views"
              valueLabel="Views"
              format={compact}
              formatDetail={full}
              period={rangeText}
              height={300}
            />
          </section>
        )}
      </div>
      {showFlow && (
        <section aria-labelledby="sk-engage" className="glass mt-3 rounded-[28px] p-5 sm:p-6">
          <Sankey
            nodes={flow.nodes}
            links={flow.links}
            highlight={flow.highlight}
            title="Where interactions come from"
            titleAs="h2"
            titleId="sk-engage"
            description={`Likes, comments, shares and saves by platform ${phrase}`}
            totalLabel="interactions"
            format={compact}
            height={260}
          />
        </section>
      )}
    </>
  );
}
