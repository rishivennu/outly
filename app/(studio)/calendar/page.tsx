import { getCurrentUser } from "@/lib/auth";
import { accountStates, loadRangePage, loadUnscheduled } from "@/lib/calendar/load";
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
export default async function CalendarPage(props: { searchParams: Promise<{ day?: string | string[] }> }) {
  const user = (await getCurrentUser())!;
  const asked = (await props.searchParams).day;
  const start = isDayKey(asked) ? asked : null;
  const today = dayKey(new Date(), user.timezone);
  const days = start ? visibleDays("day", start) : visibleDays("week", today);
  const { from, to } = rangeOf(days, user.timezone);
  const [{ posts, truncated }, drafts, accounts] = await Promise.all([loadRangePage(user, from, to), loadUnscheduled(user), accountStates(user.id, user.scope)]);
  // 1114: may open from the background preload; brings itself up to date when that copy is 2 minutes old.
  return (
    <>
      <PageFresh renderedAt={Date.now()} maxAge={120_000} />
      <CalendarView initial={posts} loaded={[+from, +to]} drafts={drafts} accounts={accounts} truncated={truncated} start={start} />
    </>
  );
}
