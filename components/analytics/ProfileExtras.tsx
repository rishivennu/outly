"use client";
import { motion, useReducedMotion } from "framer-motion";
import { T } from "@/lib/motion/tokens";
import { compact } from "@/lib/utils";
import { bestBucket, type Bucket } from "@/lib/analytics/profile-core";
import type { PlatformDashboard } from "@/lib/live/types";
import { FoldCard } from "./Fold";

/** 1140: what /api/analytics/profile adds on top of the platform dashboard. */
export interface ProfileExtras extends PlatformDashboard {
  accountId: string | null;
  accounts: { accountId: string; username: string; displayName: string | null; avatar: string | null; status: string; practice?: boolean }[];
  formats: Bucket[];
  days: Bucket[];
  hoursPublished: (Bucket & { hour: number })[];
  timezone: string;
  lastSyncAt: string | null;
  /** R1388: days of history the plan keeps; the range picker hides longer windows. */
  maxDays?: number;
}

// 1172: format labels from the platform already read "Reels", "Carousels"; never add a second s.
const plural = (label: string) => (/s$/i.test(label) ? label : `${label}s`);

function Rows({ rows, unit }: { rows: Bucket[]; unit: string }) {
  const reduce = useReducedMotion();
  const max = Math.max(...rows.map((r) => r.views ?? 0), 1);
  return (
    <ul className="space-y-3">
      {rows.map((r, i) => (
        <li key={r.label}>
          <div className="mb-1.5 flex items-center gap-2.5 text-[15px]">
            <span className="font-medium">{r.label}</span>
            <span className="text-sm text-muted-foreground">
              {r.posts} {r.posts === 1 ? unit : `${unit}s`}
            </span>
            <span className="tabular ml-auto font-semibold">{r.views === null ? "No views reported" : compact(r.views)}</span>
            <span className="tabular w-20 text-right text-sm text-muted-foreground">{r.avgViews === null ? "" : `${compact(Math.round(r.avgViews))} avg`}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
            <motion.div className="h-full rounded-full bg-primary/70" initial={{ width: 0 }} animate={{ width: `${((r.views ?? 0) / max) * 100}%` }} transition={reduce ? { duration: 0 } : { delay: 0.15 + i * 0.05, duration: 0.6, ease: "easeInOut" }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Formats, days and hours for one profile, worked out from the posts the platform already returned. A
 * format or day the platform gave no views for says so instead of showing a zero, and audience details
 * such as age or country are not shown at all: the permissions these platforms grant Outlly do not
 * include them, so there is nothing honest to put there.
 */
// 1172: rendered straight into the dashboard's 12-column grid (two tiles side by side, or one across).
// R1514: both fold, closed until opened (a link to #formats opens the first one).
export function ProfileBreakdowns({ x }: { x: ProfileExtras }) {
  const formats = x.formats.filter((f) => f.posts > 0);
  const days = x.days.filter((d) => d.posts > 0);
  const hours = x.hoursPublished;
  if (!formats.length && !days.length && !hours.length) return null;
  const bestFormat = bestBucket(formats);
  const bestDay = bestBucket(days);
  const both = formats.length > 0 && (days.length > 0 || hours.length > 0);
  const span = both ? "xl:col-span-6" : "md:col-span-2 xl:col-span-12";
  return (
    <>
      {formats.length > 0 && (
        <FoldCard id="p.formats" as="h2" titleId="formats" anchor="content-formats" title="What you post here" description={bestFormat ? `${plural(bestFormat.label)} average the most views of your formats.` : "From the posts this account returned."} className={span}>
          <Rows rows={formats} unit="post" />
          <p className="mt-auto pt-4 text-xs text-muted-foreground">
            {formats.reduce((a, f) => a + f.posts, 0)} posts, grouped by format. Views as the platform counts them.
          </p>
        </FoldCard>
      )}
      {(days.length > 0 || hours.length > 0) && (
        <FoldCard id="p.when" as="h2" titleId="when" title="When you post" description={`Your own times (${x.timezone}).${bestDay ? ` ${bestDay.label} posts average the most views.` : ""}`} className={span}>
          {days.length > 0 && <Rows rows={days} unit="post" />}
          {hours.length > 0 && (
            <div className="mt-5 border-t border-border/60 pt-4">
              <h3 className="mb-3 text-sm font-semibold">Hours you publish in</h3>
              <ul className="flex flex-wrap gap-2">
                {hours.map((h) => (
                  <li key={h.hour} className="rounded-full bg-secondary px-3 py-1.5 text-sm">
                    <span className="tabular font-medium">{h.label}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      {h.posts} {h.posts === 1 ? "post" : "posts"}
                      {h.avgViews === null ? "" : `, ${compact(Math.round(h.avgViews))} avg views`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </FoldCard>
      )}
    </>
  );
}
