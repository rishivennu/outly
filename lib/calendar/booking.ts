/**
 * R1499: what giving a post a time does, and how a draft that only carries a time is told apart. Pure and client-safe.
 *
 * A draft can hold a time without being booked (PATCH /api/posts/[id] with scheduledAt, kept for the public API and
 * for editors). The calendar places it on that day, but nothing sends it: only a launch with mode "schedule" books it
 * (status "scheduled" and a queued job). Saving a time from the calendar used to stop there, so a creator saw the post
 * on the calendar, never under Scheduled, and it never went out.
 */

type Timed = { status: string; scheduledAt: string | null };

/** A draft with a time saved on it: on the calendar, never sent until it is scheduled. */
export const unbooked = (p: Timed) => p.status === "draft" && !!p.scheduledAt;

export type TimeAction = "move" | "schedule" | "save_time";

/**
 * Saving a time from the calendar or a post's sheet: a booked post moves; a draft is scheduled at that time. An editor
 * can't book posts (lib/team/roles.ts refuses them the launch), so for them the time is saved with the draft.
 */
export function timeAction(status: string, role: string | null | undefined): TimeAction {
  if (status === "scheduled") return "move";
  return role === "editor" ? "save_time" : "schedule";
}

/** The launch body that books a draft at `at`, the same one the composer sends for Schedule. */
export const scheduleBody = (at: Date) => ({ mode: "schedule" as const, scheduledAt: at.toISOString(), confirmed: true as const });

/** The toast after a time is saved, saying what really happened. `at` is the new time as the person reads it. */
export function timeSavedLine(before: string, after: Timed, at: string | null): string {
  if (after.status === "scheduled") return before === "scheduled" ? `Moved to ${at}.` : `Scheduled for ${at}.`;
  return at ? `Time saved for ${at}. It stays a draft, so it won't go out until you schedule it.` : "Saved.";
}

/** The composer opens on Schedule for a booked post, and for a draft whose saved time is still at least a minute ahead. */
export function openingMode(p: Timed | null | undefined, now = Date.now()): "now" | "schedule" {
  if (!p) return "now";
  if (p.status === "scheduled") return "schedule";
  return unbooked(p) && +new Date(p.scheduledAt!) >= now + 60_000 ? "schedule" : "now";
}
