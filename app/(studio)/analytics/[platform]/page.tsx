import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { isPlatform, PLATFORM_META } from "@/lib/domain";
import { platformDashboard } from "@/lib/live";
import { dashboardAccount, listProfiles } from "@/lib/profiles";
import { connectedPlatforms } from "@/lib/live/connected";
import { PlatformDashboardView } from "@/components/analytics/PlatformDashboardView";
import { entitlements } from "@/lib/billing/entitlements";
import { analyticsWindow } from "@/lib/billing/plan-rules";
import { DEFAULT_RANGE_DAYS } from "@/lib/live/ranges";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: { params: Promise<{ platform: string }> }) {
  const params = await props.params;
  return { title: isPlatform(params.platform) ? `${PLATFORM_META[params.platform].name} analytics` : "Analytics" };
}

export default async function PlatformAnalyticsPage(props: { params: Promise<{ platform: string }>; searchParams: Promise<{ account?: string }> }) {
  const [params, search] = await Promise.all([props.params, props.searchParams]);
  if (!isPlatform(params.platform)) notFound();
  const user = (await getCurrentUser())!;
  // 1140: ?account= opens one of several accounts on this platform. The API re-checks it belongs to you.
  const asked = typeof search.account === "string" && search.account.length <= 64 ? search.account : null;
  const [initial, connected, e, all] = await Promise.all([dashboardAccount(user, params.platform).then((accountId) => platformDashboard(user.id, params.platform as never, { accountId })), connectedPlatforms(user.id), entitlements(user.id), listProfiles(user.id, user.scope)]);
  // R1388: the range picker only offers windows the plan's history covers.
  const { maxDays } = analyticsWindow(e, DEFAULT_RANGE_DAYS);
  // R1626: every profile, because the phone's row has all the platforms in it; the view picks this platform's own.
  const profiles = all.map((p) => ({ id: p.id, platform: p.platform, username: p.username, displayName: p.displayName, avatar: p.avatar, status: p.status }));
  return <PlatformDashboardView key={params.platform} platform={params.platform} initial={initial} connected={connected} profiles={profiles} renderedAt={Date.now()} focusAccount={asked} maxDays={maxDays} />;
}
