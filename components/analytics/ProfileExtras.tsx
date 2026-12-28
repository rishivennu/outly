"use client";
import { fmtHandle } from "@/lib/handle";
import { motion, useReducedMotion } from "framer-motion";
import { T } from "@/lib/motion/tokens";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn, compact } from "@/lib/utils";
import { freshness } from "@/lib/analytics/core";
import { bestBucket, type Bucket } from "@/lib/analytics/profile-core";
import type { PlatformDashboard } from "@/lib/live/types";
import { FoldCard } from "./Fold";
import { FIT_ICON, FIT_LABEL, FIT_ROW, useFitRow } from "@/lib/client/fit-row";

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

/**
 * The account switcher for a platform someone manages several accounts on. One account is one dashboard:
 * nothing is ever merged, because two profiles on the same platform are two different audiences.
 */
// 1172: lastSyncAt is optional; the dashboard header already says when Outlly last synced, so it leaves it out.
export function ProfileAccounts({ platform, accounts, active, onPick, busy, lastSyncAt }: { platform: Platform; accounts: ProfileExtras["accounts"]; active: string | null; onPick: (id: string) => void; busy: boolean; lastSyncAt?: string | null }) {
  const row = useFitRow<HTMLDivElement>(active, accounts.map((a) => a.accountId).join());
  if (accounts.length < 2) return null;
  const fresh = lastSyncAt === undefined ? null : freshness(lastSyncAt);
  return (
    <section aria-labelledby="accts" className="mt-6">
      <h2 id="accts" className="sr-only">
        Accounts on {PLATFORM_META[platform].name}
      </h2>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* R1611: one line (FitRow auto layout): handles while they fit, then the photos with the platform badge. */}
        <div ref={row} role="radiogroup" aria-label={`Which ${PLATFORM_META[platform].name} account`} className={cn(FIT_ROW, "max-w-full")}>
          {accounts.map((a) => (
            <button
              key={a.accountId}
              type="button"
              role="radio"
              aria-checked={a.accountId === active}
              aria-label={`${fmtHandle(a.username)}${a.status !== "connected" ? ", needs reconnect" : ""}${a.practice ? ", practice" : ""}`}
              title={fmtHandle(a.username)}
              disabled={busy}
              onClick={() => onPick(a.accountId)}
              className={cn(
                "relative flex min-h-11 max-w-[16rem] shrink-0 items-center gap-2 rounded-full py-1 pl-1.5 pr-4 text-sm font-medium hairline transition-colors duration-200 motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                FIT_ICON,
                a.accountId === active ? "font-semibold text-[#173A24]" : "bg-secondary/60 text-foreground [@media(hover:hover)]:hover:bg-secondary",
              )}
            >
              {a.accountId === active && <motion.span layoutId="acct-pick" className="absolute inset-0 rounded-full bg-[hsl(var(--pick))]" transition={T.glide} />}
              <span className="relative flex min-w-0 items-center gap-2" aria-hidden="true">
                <span className="relative shrink-0">
                  {a.avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={a.avatar} alt="" width={32} height={32} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-8 w-8 rounded-full object-cover" />
                  ) : (
                    <PlatformOrb platform={platform} size={32} />
                  )}
                  {a.avatar && <PlatformOrb platform={platform} size={14} ring className="absolute -bottom-0.5 -right-1" />}
                  {a.status !== "connected" && <span className="absolute -right-0.5 -top-0.5 hidden h-2.5 w-2.5 rounded-full bg-warning ring-2 ring-background group-data-[fit=compact]/fit:block" />}
                </span>
                <span className={cn("min-w-0 truncate", FIT_LABEL)}>{fmtHandle(a.username)}</span>
                {a.status !== "connected" && <span className={cn("shrink-0 text-xs font-semibold", FIT_LABEL, a.accountId === active ? "text-[#173A24]" : "text-warning-ink")}>needs reconnect</span>}
                {a.practice && <span className={cn("shrink-0 text-xs", FIT_LABEL, a.accountId === active ? "text-[#173A24]/80" : "text-muted-foreground")}>practice</span>}
              </span>
            </button>
          ))}
        </div>
        {fresh && <p className="text-sm text-muted-foreground">{fresh.label}</p>}
      </div>
    </section>
  );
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
