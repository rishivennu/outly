import Link from "next/link";
import { Scissors } from "lucide-react";
import type { ClipperSummary as Summary } from "@/lib/dashboard/home-core";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** R1606: the Shorts clipper in one compact row; only rendered when something waits (clipperSummary). */
export function ClipperSummary({ s }: { s: Summary }) {
  const stats = [
    { n: s.review, label: "awaiting review" },
    { n: s.ready, label: "ready to publish" },
    { n: s.published, label: "published" },
  ];
  const extra = [s.working ? `${plural(s.working, "job")} working` : null, s.failed ? `${plural(s.failed, "job")} failed` : null].filter(Boolean).join(" · ");
  return (
    <section aria-labelledby="clip-sum-h" data-clipper-summary="" className="pulse-card flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:gap-5 sm:p-4">
      <h2 id="clip-sum-h" className="flex shrink-0 items-center gap-2 text-[15px] font-semibold tracking-tight">
        <span className="pulse-ico" aria-hidden="true"><Scissors className="h-4 w-4" /></span>
        Shorts clipper
      </h2>
      <dl className="grid min-w-0 flex-1 grid-cols-3 gap-2 sm:flex sm:gap-6">
        {stats.map((x) => (
          <div key={x.label} className="min-w-0">
            <dt className="truncate text-[12px] text-muted-foreground">{x.label.charAt(0).toUpperCase() + x.label.slice(1)}</dt>
            <dd className="text-[18px] font-semibold tabular-nums">{x.n}</dd>
          </div>
        ))}
      </dl>
      {extra && <p className="text-[13px] text-muted-foreground sm:max-w-[14rem]">{extra}</p>}
      <Link href="/clipper" className="inline-flex h-11 shrink-0 items-center justify-center rounded-2xl bg-secondary px-4 text-[14px] font-semibold hairline [@media(hover:hover)]:hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Review clips
      </Link>
    </section>
  );
}
