import Link from "next/link";
import { Scissors } from "lucide-react";
import type { ClipperSummary as Summary } from "@/lib/dashboard/home-core";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * R1606: the Shorts clipper; only rendered when something waits (clipperSummary returns null otherwise).
 * R1617: a task card, one row at any width: what waits on you (awaiting review, ready to publish, published) as
 * three short counts, any working or failed jobs after them, and one Review clips action.
 */
export function ClipperSummary({ s }: { s: Summary }) {
  const stats = [
    { n: s.review, label: "awaiting review", short: "to review" },
    { n: s.ready, label: "ready to publish", short: "ready" },
    { n: s.published, label: "published", short: "published" },
  ];
  const extra = [s.working ? `${plural(s.working, "job")} working` : null, s.failed ? `${plural(s.failed, "job")} failed` : null].filter(Boolean).join(" \u00b7 ");
  return (
    <section aria-labelledby="clip-sum-h" data-clipper-summary="" className="pulse-card flex min-w-0 items-center gap-3 p-3 sm:p-3.5">
      <span className="pulse-ico" aria-hidden="true"><Scissors className="h-4 w-4" /></span>
      <div className="min-w-0 flex-1">
        <h2 id="clip-sum-h" className="text-[14px] font-semibold leading-tight tracking-tight">Shorts clipper</h2>
        <dl className="mt-0.5 flex flex-wrap gap-x-2.5 text-[12.5px] leading-snug text-muted-foreground tabular-nums">
          {stats.map((x) => (
            <div key={x.label} className="whitespace-nowrap">
              <dt className="sr-only">{x.label.charAt(0).toUpperCase() + x.label.slice(1)}</dt>
              <dd><span className="font-semibold text-foreground">{x.n}</span> <span aria-hidden="true">{x.short}</span></dd>
            </div>
          ))}
        </dl>
        {extra && <p className="text-[12px] text-muted-foreground">{extra}</p>}
      </div>
      <Link href="/clipper" className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl bg-secondary px-3.5 text-[13.5px] font-semibold hairline touch:h-11 [@media(hover:hover)]:hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Review clips
      </Link>
    </section>
  );
}
