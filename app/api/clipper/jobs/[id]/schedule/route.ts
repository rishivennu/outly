import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { idempotent } from "@/lib/idempotency";
import { bookSeries, seriesBookSchema } from "@/lib/clipper/series-schedule";

export const dynamic = "force-dynamic";

/**
 * R1590: book a Clipper job's parts (or picked clips) onto the calendar: { clipIds, times (one per clip), platforms,
 * accountIds?, seriesTag?, schedule (the preview and conflict choice) }. The parts go out in watching order; the
 * calendar is checked again inside the workspace lock; an idempotency-key header makes a retry safe.
 */
export const POST = route(
  async (req, { user, params }) => {
    const b = seriesBookSchema.parse(await req.json());
    return idempotent(req, realUserId(user), "clipper-series", async () => json(await bookSeries(user.id, params.id, b, user), { status: 201 }));
  },
  { limit: [10, 60_000] },
);
