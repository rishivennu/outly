import { getCurrentUser } from "@/lib/auth";
import { getAnalytics } from "@/lib/analytics";
import { AnalyticsView } from "@/components/analytics/AnalyticsView";
import { connectedPlatforms } from "@/lib/live/connected";
import { analyticsScope } from "@/lib/profiles";
import { entitlements } from "@/lib/billing/entitlements";
import { analyticsWindow, hasPerk } from "@/lib/billing/plan-rules";
import { historyScopeKey } from "@/lib/analytics/history";

export const dynamic = "force-dynamic";
export const metadata = { title: "Analytics" };

export default async function AnalyticsPage(props: { searchParams: Promise<{ account?: string }> }) {
  const searchParams = await props.searchParams;
  const focusAccount = searchParams.account?.slice(0, 64) ?? null;
  const user = (await getCurrentUser())!;
  const e = await entitlements(user.id);
  const w = analyticsWindow(e, 30);
  const [[initial, historyScope], connected] = await Promise.all([analyticsScope(user).then(async (ids) => [await getAnalytics(user.id, w.days, ids), historyScopeKey(user.id, ids)] as const), connectedPlatforms(user.id)]);
  return (
    <AnalyticsView
      key={JSON.stringify([historyScope, focusAccount])}
      initial={initial}
      connected={connected}
      focusAccount={focusAccount}
      renderedAt={Date.now()}
      maxDays={w.maxDays}
      historyScope={historyScope}
      reports={{ csv: hasPerk(e, "csv-export"), pdf: hasPerk(e, "client-reports") }}
    />
  );
}
