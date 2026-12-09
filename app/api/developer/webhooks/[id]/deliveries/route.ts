import { json, route } from "@/lib/http";
import { listDeliveries } from "@/lib/webhooks";
import { assertOwner } from "@/lib/developer";

export const dynamic = "force-dynamic";

export const GET = route(async (_req, { user, params }) => {
  assertOwner(user);
  return json({ deliveries: await listDeliveries(user.id, params.id) }, { headers: { "cache-control": "private, no-store" } });
});
