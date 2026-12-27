import Link from "next/link";
import type { ListingView } from "@/lib/marketplace/views";
import type { SplitView } from "@/lib/marketplace/core";
import { cn } from "@/lib/utils";

/* R1597 server-safe pieces shared by the seller studio pages (no hooks, so server pages may import them). */

export const CARD = "rounded-[24px] bg-card hairline p-4 sm:p-5";
export const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const TABS = [
  { href: "/sell", label: "Overview" },
  { href: "/sell/products", label: "Products" },
  { href: "/sell/orders", label: "Orders" },
  { href: "/sell/earnings", label: "Earnings" },
  { href: "/sell/statements", label: "Statements" },
  { href: "/sell/payouts", label: "Payout setup" },
] as const;

export function SellHeader({ title, lead, current, tabs = true }: { title: string; lead?: string; current: (typeof TABS)[number]["href"]; tabs?: boolean }) {
  return (
    <header className="mt-8 lg:mt-12">
      <h1 className="display st-title">{title}</h1>
      {lead && <p className="mt-2 max-w-[60ch] text-[14px] text-muted-foreground">{lead}</p>}
      {tabs && (
        <nav aria-label="Selling" className="mt-5 -mx-1 overflow-x-auto">
          <ul className="flex min-w-max gap-1 px-1">
            {TABS.map((t) => (
              <li key={t.href}>
                <Link
                  href={t.href}
                  aria-current={t.href === current ? "page" : undefined}
                  className={cn("inline-flex min-h-11 items-center rounded-full px-4 text-[14px] font-medium transition-colors motion-reduce:transition-none", FOCUS, t.href === current ? "bg-foreground text-background" : "text-muted-foreground hover:bg-secondary hover:text-foreground")}
                >
                  {t.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}

const MOD_TONE: Record<string, string> = {
  draft: "bg-secondary text-muted-foreground",
  pending: "bg-warning/15 pill-ink-warn",
  approved: "bg-success/15 pill-ink-ok",
  rejected: "bg-destructive/15 pill-ink-bad",
  taken_down: "bg-destructive/15 pill-ink-bad",
};

export function ListingBadge({ listing }: { listing: Pick<ListingView, "moderation" | "moderationLabel"> }) {
  return <span className={cn("inline-flex min-h-6 items-center rounded-full px-2.5 py-0.5 text-[12px] font-medium", MOD_TONE[listing.moderation] ?? MOD_TONE.draft)}>{listing.moderationLabel}</span>;
}

export const pct = (bps: number) => `${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
export const inr = (minor: number) => `₹${(minor / 100).toLocaleString("en-IN", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const fmtDay = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "");

/** The seller's share after a Razorpay fee they bear, with that fee on its own line. */
export function SplitShare({ split }: { split: Pick<SplitView, "sellerNetMinor" | "payoutMinor" | "sellerFeeMinor"> | null }) {
  if (!split) return <>–</>;
  return (
    <>
      {inr(split.payoutMinor ?? split.sellerNetMinor)}
      {!!split.sellerFeeMinor && <span className="block text-[12px] font-normal text-muted-foreground">after Razorpay fee {inr(split.sellerFeeMinor)}</span>}
    </>
  );
}
