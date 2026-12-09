import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { listApiKeys } from "@/lib/api-keys";
import { listWebhooks } from "@/lib/webhooks";
import { apiAccess } from "@/lib/developer";

export const dynamic = "force-dynamic";

/** R1424: what Settings > API and webhooks shows. A team member sees their own keys for this studio, no webhooks. */
export const GET = route(async (_req, { user }) => {
  const owner = user.role === "owner";
  const [access, keys, webhooks] = await Promise.all([apiAccess(user.id), listApiKeys(realUserId(user), user.id), owner ? listWebhooks(user.id) : Promise.resolve(null)]);
  return json({ ...access, owner, keys, webhooks }, { headers: { "cache-control": "private, no-store" } });
});
