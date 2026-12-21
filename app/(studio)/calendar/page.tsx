import { getCurrentUser } from "@/lib/auth";
import { accountStates, loadRangePage, loadSummary, loadUnscheduled } from "@/lib/calendar/load";
import { hasFilters, parseFilters } from "@/lib/calendar/filters";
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
  const parsed = parseFilters(sp);
  const filters = hasFilters(parsed) ? parsed : null;
  const start = isDayKey(asked) ? asked : null;
  const today = dayKey(new Date(), user.timezone);
  const days = start ? visibleDays("day", start) : visibleDays("week", today);
  const { from, to } = rangeOf(days, user.timezone);
  const [{ posts, truncated }, drafts, accounts, summary] = await Promise.all([loadRangePage(user, from, to, filters), loadUnscheduled(user, null, undefined, filters), accountStates(user.id, user.scope), loadSummary(user, user.timezone)]);
  // 1114: may open from the background preload; brings itself up to date when that copy is 2 minutes old.
  return (
    <>
      <PageFresh renderedAt={Date.now()} maxAge={120_000} />
      <CalendarView initial={posts} loaded={[+from, +to]} drafts={drafts} accounts={accounts} truncated={truncated} filters={parsed} summary={summary} start={start} />
    </>
  );
}
