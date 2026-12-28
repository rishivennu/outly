import { json, route } from "@/lib/http";
import { undoMoveSchema } from "@/lib/validation";
import { realUserId } from "@/lib/auth";
import { undoMove } from "@/lib/schedule/move-server";

export const dynamic = "force-dynamic";

/** R1601: puts posts back where a move found them, when nothing has moved them since. */
export const POST = route(
  async (req, { user }) => {
    const body = undoMoveSchema.parse(await req.json());
    return json(await undoMove(user.id, body.token, { tz: user.timezone || "UTC", actor: { userId: realUserId(user), role: user.role, name: user.actor?.name ?? null, member: !!user.actor } }));
  },
  { limit: [30, 60_000] },
);
