import { HttpError, json, route } from "@/lib/http";
import { schedulePreviewSchema } from "@/lib/validation";
import { requestScope } from "@/lib/profiles";
import { getBestTimes } from "@/lib/schedule/best-time-server";
import { createHold, destinationKeys, planSchedule, preferredTimes, readSchedulePrefs } from "@/lib/schedule/calendar-server";
import { frequencyOf, hmOf } from "@/lib/schedule/calendar-core";
import { isPlatform, type Platform } from "@/lib/domain";

export const dynamic = "force-dynamic";

/**
 * R1589: where a batch would go on the calendar, before anything is booked: the new items placed in order on days
 * with room ("find"), or the times given checked as they are ("keep" / "custom"), with every conflict, the calendar
 * days around them and the summary the review shows. With `hold` the times are reserved for 30 minutes, so another
 * tab or the Agent doesn't book those days meanwhile. Nothing else is written.
 */
export const POST = route(
  async (req, { user }) => {
    const body = schedulePreviewSchema.parse(await req.json());
    const ids = body.items.map((i) => i.id);
    if (new Set(ids).size !== ids.length) throw new HttpError(400, "Two items in the batch have the same id.");
    const platforms = (body.platforms ?? []).filter(isPlatform) as Platform[];
    if (!platforms.length && !body.accountIds?.length) throw new HttpError(400, "Pick at least one place to send them.");
    const scope = await requestScope(user.id);
    const tz = user.timezone || "UTC";
    const [prefs, accounts, best] = await Promise.all([readSchedulePrefs(user.id), destinationKeys(user.id, { platforms, accountIds: body.accountIds, scope }), getBestTimes(user.id, platforms, tz)]);
    const freq = body.frequency === undefined ? prefs.limit : frequencyOf(body.frequency);
    const start = body.start ? (([y, m, d]) => ({ y, m, d }))(body.start.split("-").map(Number) as [number, number, number]) : null;
    const plan = await planSchedule({
      ownerId: user.id,
      tz,
      scope,
      items: body.items.map((i) => ({ id: i.id, title: i.title ?? null, at: i.at ? new Date(i.at) : null })),
      accounts,
      freq,
      limitScope: body.scope ?? prefs.scope,
      times: preferredTimes(body.time !== undefined ? hmOf(body.time) : prefs.time, best.peakHours),
      start,
      policy: body.policy,
      excludeHold: body.holdId ?? null,
      gridDays: body.gridDays,
    });
    const holdId = body.hold && plan.slots.length ? await createHold(user.id, plan.slots.map((s) => ({ at: new Date(s.at), accounts })), { replace: body.holdId }) : null;
    return json({ ...plan, holdId, prefs, accounts: accounts.length });
  },
  { limit: [60, 60_000] },
);
