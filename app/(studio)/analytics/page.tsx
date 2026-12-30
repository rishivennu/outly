import { getCurrentUser } from "@/lib/auth";
import { getAnalytics } from "@/lib/analytics";
import { AnalyticsView } from "@/components/analytics/AnalyticsView";
import { connectedPlatforms } from "@/lib/live/connected";
import { analyticsScope, listProfiles } from "@/lib/profiles";
import { entitlements } from "@/lib/billing/entitlements";
import { analyticsWindow, hasPerk } from "@/lib/billing/plan-rules";
import { historyScopeKey } from "@/lib/analytics/history";

export const dynamic = "force-dynamic";
export const metadata = { title: "Analytics" };

export default async function AnalyticsPage(props: { searchParams: Promise<{ account?: string }> }) {
  const searchParams = await props.searchParams;
  // R1624: one account, several with commas, or none. A spike alert links here with one.
  const focusAccount = typeof searchParams.account === "string" ? searchParams.account.slice(0, 6500) : null;
  const user = (await getCurrentUser())!;
  const e = await entitlements(user.id);
  const w = analyticsWindow(e, 30);
  const [[initial, historyScope], connected, profiles] = await Promise.all([analyticsScope(user).then(async (ids) => [await getAnalytics(user.id, w.days, ids), historyScopeKey(user.id, ids)] as const), connectedPlatforms(user.id), listProfiles(user.id, user.scope)]);
  return (
    <AnalyticsView
      key={JSON.stringify([historyScope, focusAccount])}
      initial={initial}
      connected={connected}
      profiles={profiles.map((p) => ({ id: p.id, platform: p.platform, username: p.username, displayName: p.displayName, avatar: p.avatar, status: p.status }))}
      focusAccount={focusAccount}
      renderedAt={Date.now()}
      maxDays={w.maxDays}
      historyScope={historyScope}
      reports={{ csv: hasPerk(e, "csv-export"), pdf: hasPerk(e, "client-reports") }}
    />
  );
}
