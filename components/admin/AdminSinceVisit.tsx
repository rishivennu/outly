"use client";
import { CreditCard, UserPlus, UserMinus, Activity, Wallet } from "lucide-react";
import { SinceLastVisit, type VisitChange, type VisitContext } from "@/components/ui/stacks/SinceLastVisit";
import { sumAfter } from "@/components/ui/stacks/core";
import { formatMoney } from "@/lib/billing/money";
import { Card } from "./ui";

type Row = { day: string; signups: number; active: number; revenue: number; newSubs: number; cancels: number };
const n = (v: number) => v.toLocaleString("en-IN");

/**
 * R1456 admin overview: sign-ups per UTC day with the stretch since your last visit raised, and what changed since
 * then (new accounts, new paid plans, cancellations, revenue for roles that see payments, and today's active users
 * against your visit day). The visit is remembered in this browser only.
 */
export function AdminSinceVisit({ series, currency, money, className }: { series: Row[]; currency: string; money: boolean; className?: string }) {
  const data = series.map((r) => ({ date: r.day, value: r.signups }));
  const changes = (ctx: VisitContext): VisitChange[] => {
    const col = (k: keyof Omit<Row, "day">) => sumAfter(series.map((r) => r[k]), ctx.index);
    const signups = col("signups");
    const subs = col("newSubs");
    const cancels = col("cancels");
    const revenue = col("revenue");
    const activeNow = series[series.length - 1]?.active ?? 0;
    const activeThen = series[ctx.index]?.active ?? 0;
    const out: VisitChange[] = [{ id: "signups", label: "New accounts", value: `+${n(signups)}`, icon: <UserPlus className="h-3.5 w-3.5" aria-hidden /> }];
    if (money) {
      out.push({ id: "subs", label: "New paid plans", value: `+${n(subs)}`, icon: <CreditCard className="h-3.5 w-3.5" aria-hidden /> });
      if (cancels > 0) out.push({ id: "cancels", label: "Cancelled plans", value: n(cancels), icon: <UserMinus className="h-3.5 w-3.5" aria-hidden /> });
      out.push({ id: "revenue", label: "Revenue received", value: formatMoney(Math.round(revenue * 100), currency, { compact: revenue >= 10_000 }), icon: <Wallet className="h-3.5 w-3.5" aria-hidden /> });
    }
    out.push({ id: "active", label: "Active today", meta: `${n(activeThen)} on ${ctx.view === "since" ? "your visit day" : "yesterday"}`, value: n(activeNow), icon: <Activity className="h-3.5 w-3.5" aria-hidden /> });
    return out;
  };
  return (
    <Card className={className} aria-labelledby="ov-since-visit">
      <SinceLastVisit
        storageKey="admin.overview"
        data={data}
        title="Since your last visit"
        titleAs="h2"
        titleId="ov-since-visit"
        subtitle="Sign-ups per UTC day"
        unit="sign-ups"
        format={n}
        changes={changes}
        changesTitle="What changed"
      />
    </Card>
  );
}
