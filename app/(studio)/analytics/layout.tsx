import { cookies } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import { platformLinks, reconnectCounts } from "@/lib/live/connected";
import { AnalyticsAlerts, AnalyticsTabsBar } from "@/components/analytics/PlatformTabs";
import { FoldProvider } from "@/components/analytics/Fold";
import { FOLD_COOKIE, parseFolds } from "@/lib/analytics/fold-core";

/**
 * Analytics keeps its tab bar here (1065), above the loading boundary: switching Overview, Instagram,
 * YouTube and the rest only swaps the view below it (with a short slide in the tab's direction), so the bar
 * never flashes back to a loader. Still a server component; the pages under it are unchanged.
 * R1514: the tabs list only linked platforms (a lost connection keeps its tab, with a warning), and the open or
 * closed sections come from the an_fold cookie, so the server draws the page the way it was left.
 */
export default async function AnalyticsLayout({ children }: { children: React.ReactNode }) {
  const user = (await getCurrentUser())!;
  const [links, lost, jar] = await Promise.all([platformLinks(user.id), reconnectCounts(user.id), cookies()]);
  return (
    <FoldProvider initial={parseFolds(jar.get(FOLD_COOKIE)?.value)}>
      <AnalyticsTabsBar links={links} />
      {/* Outside the tab bar, so it still shows on the empty screen (which hides the bar). Never folded. */}
      <AnalyticsAlerts links={links} lost={lost} />
      {children}
    </FoldProvider>
  );
}
