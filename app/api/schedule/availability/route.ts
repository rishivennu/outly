import { json, route } from "@/lib/http";
import { isPlatform } from "@/lib/domain";
import { requestScope } from "@/lib/profiles";
import { frequencyOf, hmOf } from "@/lib/schedule/calendar-core";
import { isHoldId } from "@/lib/schedule/calendar-server";
import { loadAvailability } from "@/lib/schedule/availability-server";
import { dayKeyCivil } from "@/lib/schedule/availability-core";

export const dynamic = "force-dynamic";

/**
 * R1605: the selected accounts' schedule for the batch screens, day by day in the creator's zone: accountIds (or
 * platforms for their default accounts), from=YYYY-MM-DD, span (days, 7..62), the batch rhythm as GET /api/posts/bulk
 * (perDay, everyDays, perWeek, days=weekdays|weekends), time=HH:MM, find=N for free dates, excludeHold=<id>.
 */
export const GET = route(
  async (req, { user }) => {
    const q = req.nextUrl.searchParams;
    const accountIds = (q.get("accountIds") ?? "").split(",").filter((id) => /^c[a-z0-9]{20,}$/.test(id)).slice(0, 10);
    const platforms = (q.get("platforms") ?? "").split(",").filter(isPlatform);
    const freq = ["perDay", "everyDays", "perWeek", "days"].some((k) => q.has(k)) ? frequencyOf({ perDay: q.get("perDay"), everyDays: q.get("everyDays"), perWeek: q.get("perWeek"), days: q.get("days") }) : undefined;
    const hold = q.get("excludeHold");
    const body = await loadAvailability(user.id, {
      tz: user.timezone || "UTC",
      scope: await requestScope(user.id),
      accountIds,
      platforms,
      from: dayKeyCivil(q.get("from")),
      span: Number(q.get("span")) || null,
      freq,
      find: Number(q.get("find")) || null,
      time: hmOf(q.get("time")),
      excludeHold: isHoldId(hold) ? hold : null,
      signal: req.signal,
    });
    return json(body, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [120, 60_000] },
);
