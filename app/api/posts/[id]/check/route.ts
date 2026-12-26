import { HttpError, json, route } from "@/lib/http";
import { checkPostSchedule } from "@/lib/posts/guard-server";
import { requestScope } from "@/lib/profiles";
import { postRoom } from "@/lib/schedule/calendar-server";

export const dynamic = "force-dynamic";

/**
 * Phase 2: dry run of the booking checks for moving a post to `at` (the calendar's move dialog asks before it
 * saves). Nothing changes. Same rules as PATCH /api/posts/[id] and launch: time, double booking, platform rules.
 * R1589: `room` = the creator's posting limit for that day (null when there is room or no limit). Not an issue: the
 * screen offers the next free day or "Schedule anyway" (allowConflicts), as the 409 calendar_conflict does.
 */
export const GET = route(
  async (req, { user, params }) => {
    const raw = req.nextUrl.searchParams.get("at") ?? "";
    const at = new Date(raw);
    if (!raw || !Number.isFinite(at.getTime())) throw new HttpError(400, "Pick a date and time.", "VALIDATION");
    const r = await checkPostSchedule(user.id, params.id, at);
    const fit = r.issues.length ? null : await postRoom(user.id, params.id, at, { tz: user.timezone || "UTC", scope: await requestScope(user.id) }).catch(() => null);
    const room = fit && !fit.ok ? { message: fit.message, next: fit.next?.toISOString() ?? null, limit: fit.limit } : null;
    return json({ ok: r.issues.length === 0, issues: r.issues, conflicts: r.conflicts, warnings: r.warnings, room });
  },
  { limit: [120, 60_000] },
);
