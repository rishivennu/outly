import { json, route } from "@/lib/http";
import { rescheduleSchema } from "@/lib/validation";
import { requestScope } from "@/lib/profiles";
import { realUserId } from "@/lib/auth";
import { rescheduleMany } from "@/lib/schedule/move-server";

export const dynamic = "force-dynamic";

/** R1601: booked posts moved to new times together (lib/schedule/move-server). Same reach as moving one post (PATCH /api/posts/[id]). */
export const POST = route(
  async (req, { user }) => {
    const body = rescheduleSchema.parse(await req.json());
    const r = await rescheduleMany(
      user.id,
      body.moves.map((m) => ({ postId: m.postId, at: new Date(m.scheduledAt), expectedUpdatedAt: m.expectedUpdatedAt ? new Date(m.expectedUpdatedAt) : null })),
      { tz: user.timezone || "UTC", scope: await requestScope(user.id), confirmedDays: body.confirmedDays, dryRun: body.dryRun === true, actor: { userId: realUserId(user), role: user.role, name: user.actor?.name ?? null, member: !!user.actor } },
    );
    return json(r);
  },
  { limit: [60, 60_000] },
);
