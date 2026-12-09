import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { revokeApiKey } from "@/lib/api-keys";

export const dynamic = "force-dynamic";

export const DELETE = route(async (_req, { user, params }) => {
  await revokeApiKey(realUserId(user), params.id);
  return json({ ok: true });
});
