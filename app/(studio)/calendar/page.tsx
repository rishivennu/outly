import { getCurrentUser, realUserId } from "@/lib/auth";
import { accountStates, loadRangePage, loadSummary, loadUnscheduled } from "@/lib/calendar/load";
import { hasFilters, parseFilters } from "@/lib/calendar/filters";
import { cleanPick, withPick } from "@/lib/calendar/quick-bar-core";
import { isPlatform } from "@/lib/domain";
import { readUiPrefs } from "@/lib/ui-prefs";
import { isDayKey, rangeOf, visibleDays } from "@/lib/calendar/range";
import { dayKey } from "@/lib/client/tz";
import { CalendarView } from "@/components/calendar/CalendarView";
import { PageFresh } from "@/components/shell/PageFresh";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calendar" };

/**
 * P2: only the week on screen (and the first undated drafts); other views and pages load their own range.
 * R1437: a deep link (?day=) renders that day's view from the first paint. Swapping the week for it after hydration
 * moved everything under the grid while the post sheet opened (layout shift 0.19 on a phone).
 */
export default async function CalendarPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = (await getCurrentUser())!;
  const sp = await props.searchParams;
  const asked = sp.day;
  // R1558: search and filters live in the address, so a reload or a shared link opens the same narrowed Calendar.
  // R1603: with no platform or account in it, the quick bar's last pick for this workspace (stale accounts dropped),
  // so the first paint is already narrowed.
  const [accounts, prefs] = await Promise.all([accountStates(user.id, user.scope), readUiPrefs(realUserId(user)).catch(() => null)]);
  const fromAddress = parseFilters(sp);
  const saved = !fromAddress.platform && !fromAddress.account ? prefs?.calPick?.find((p) => p.owner === user.id) : undefined;
  const parsed = saved ? withPick(fromAddress, cleanPick({ platform: saved.platform && isPlatform(saved.platform) ? saved.platform : null, accounts: saved.accounts }, accounts)) : fromAddress;
  const filters = hasFilters(parsed) ? parsed : null;
  const start = isDayKey(asked) ? asked : null;
  const today = dayKey(new Date(), user.timezone);
  const days = start ? visibleDays("day", start) : visibleDays("week", today);
  const { from, to } = rangeOf(days, user.timezone);
  const [{ posts, truncated }, drafts, summary] = await Promise.all([loadRangePage(user, from, to, filters), loadUnscheduled(user, null, undefined, filters), loadSummary(user, user.timezone)]);
  // 1114: may open from the background preload; brings itself up to date when that copy is 2 minutes old.
  return (
    <>
      <PageFresh renderedAt={Date.now()} maxAge={120_000} />
      <CalendarView initial={posts} loaded={[+from, +to]} drafts={drafts} accounts={accounts} truncated={truncated} filters={parsed} summary={summary} start={start} />
    </>
  );
}
