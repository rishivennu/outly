"use client";
import { Treemap } from "@/components/ui/stacks/Treemap";
import { fmtInr, type SpendGroup } from "@/lib/costs/core";

const compact = (m: number) => fmtInr(m, { compact: true });
const exact = (m: number) => fmtInr(m);

/**
 * R1456: the costs overview as a treemap, category frames with their providers inside. The server page passes plain
 * data; the rupee formatting lives here because a server component cannot hand functions to a client one.
 */
export function SpendTreemap({ groups, period, className }: { groups: SpendGroup[]; period: string; className?: string }) {
  const data = groups.map((g) => ({ label: g.label, value: g.inrMinor, children: g.children.map((c) => ({ label: c.label, value: c.inrMinor })) }));
  return (
    <Treemap
      className={className}
      data={data}
      title="Where the money goes"
      titleAs="h2"
      description="Each tile is its share of spend: categories as frames, their providers inside."
      totalLabel="spend"
      valueLabel="Spend"
      format={compact}
      formatDetail={exact}
      period={period}
      height={340}
      label={`Spend by category and provider, ${period}`}
    />
  );
}
