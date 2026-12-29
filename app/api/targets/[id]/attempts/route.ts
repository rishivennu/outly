import { db } from "@/lib/db";
import { json, route } from "@/lib/http";
import { ownedTarget } from "@/lib/services";

export const dynamic = "force-dynamic";

/**
 * R1619: one destination's send history (PostTargetAttempt), newest first. Owner checked like the retry route, so
 * another studio's id is a plain 404. `technical` (the platform's own detail) stays out: that is for admins.
 */
export const GET = route(
  async (_req, { user, params }) => {
    const t = await ownedTarget(user.id, params.id);
    const attempts = await db.postTargetAttempt.findMany({
      where: { targetId: t.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      select: { createdAt: true, outcome: true, step: true, code: true, failClass: true, message: true, waitMs: true },
    });
    return json({ attempts: attempts.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })) });
  },
  { limit: [60, 60_000] },
);
