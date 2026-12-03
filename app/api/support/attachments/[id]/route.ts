import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { removeUnsent } from "@/lib/support/attachments";

export const dynamic = "force-dynamic";

/** R1365: a photo taken out of the composer before it was sent. Only the uploader's own, only while unsent. */
export const DELETE = route<{ params: { id: string } }>(async (_req, { user, params }) => {
  return json(await removeUnsent(realUserId(user), String(params.id ?? "").slice(0, 40)));
}, { limit: [60, 60_000] });
