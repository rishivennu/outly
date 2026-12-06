import { HttpError, json, route } from "@/lib/http";
import { isPlatform } from "@/lib/domain";
import { platformDashboard } from "@/lib/live";
import { DEFAULT_RANGE_DAYS, pickRangeDays, rangeOptions } from "@/lib/live/ranges";
import { entitlements } from "@/lib/billing/entitlements";
import { analyticsWindow, fitWindow } from "@/lib/billing/plan-rules";
import { dashboardAccount } from "@/lib/profiles";

export const dynamic = "force-dynamic";

/** Live numbers for one platform. ?fresh=1 skips the short cache (the Refresh button). */
export const GET = route(
  async (req, { user, params }) => {
    const p = params.platform ?? "";
    if (!isPlatform(p)) throw new HttpError(404, "We don't support that platform yet.");
    // 1172: ?days= picks the reporting window (only one the platform offers; see lib/live/ranges.ts).
    // R1388: never past the plan's analytics history (Free keeps 30 days, so 90 falls back to 28).
    const { maxDays } = analyticsWindow(await entitlements(user.id), DEFAULT_RANGE_DAYS);
    const days = fitWindow(rangeOptions(p), pickRangeDays(p, req.nextUrl.searchParams.get("days")), maxDays);
    return json(await platformDashboard(user.id, p, { fresh: req.nextUrl.searchParams.get("fresh") === "1", accountId: await dashboardAccount(user, p), days }));
  },
  { limit: [40, 60_000] },
);
