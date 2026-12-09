import { json, route } from "@/lib/http";
import { createWebhook } from "@/lib/webhooks";
import { assertOwner, webhookBody } from "@/lib/developer";

export const dynamic = "force-dynamic";

/** R1424: a new webhook. Its signing secret is in this answer only. */
export const POST = route(
  async (req, { user }) => {
    assertOwner(user);
    const body = webhookBody.parse(await req.json());
    return json(await createWebhook(user.id, body), { status: 201, headers: { "cache-control": "no-store" } });
  },
  { limit: [10, 60_000] },
);
