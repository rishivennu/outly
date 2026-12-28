import { json, route } from "@/lib/http";
import { getPulse } from "@/lib/dashboard/pulse";
import { dashboardScope } from "@/lib/dashboard/scope";
import { isPulseRange, PULSE_RANGES } from "@/lib/dashboard/pulse-core";
import { entitlements } from "@/lib/billing/entitlements";
import { analyticsWindow } from "@/lib/billing/plan-rules";

export const dynamic = "force-dynamic";

/**
 * The analytics dashboard's numbers for one range (1080): ?days=7|30|90. Scoped like Analytics.
 * R1606: optional ?accounts=id,id narrows to those profiles (one platform), never past the analytics scope.
 */
export const GET = route(async (req, { user }) => {
  const n = Number(req.nextUrl.searchParams.get("days"));
  const want = isPulseRange(n) ? n : 7;
  // 1096: never past the plan's analytics history (Free reads 30 days, so 90 falls back to 30).
  const { maxDays } = analyticsWindow(await entitlements(user.id), want);
  const days = want <= maxDays ? want : [...PULSE_RANGES].reverse().find((r) => r <= maxDays) ?? 7;
  const asked = (req.nextUrl.searchParams.get("accounts") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40);
  const scope = await dashboardScope(user, asked.length ? asked : null);
  return json({ ...(await getPulse(user.id, days, scope.ids)), maxDays, ranges: PULSE_RANGES.filter((r) => r <= maxDays), accounts: scope.narrowed ? scope.ids : [] });
});
