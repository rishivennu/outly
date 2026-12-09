import { json, route } from "@/lib/http";
import { unschedulePost } from "@/lib/posts/compose";

/** Stop a send in progress, or take a booked post off the schedule (lib/posts/compose.ts, shared with /api/v1). */
export const POST = route(async (_req, { user, params }) => json(await unschedulePost(user, params.id)), { limit: [20, 60_000] });
