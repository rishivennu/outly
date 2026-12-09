import { json, route } from "@/lib/http";
import { deleteWebhook, setWebhookActive } from "@/lib/webhooks";
import { activeBody, assertOwner } from "@/lib/developer";

export const dynamic = "force-dynamic";

export const PATCH = route(async (req, { user, params }) => {
  assertOwner(user);
  const { active } = activeBody.parse(await req.json());
  return json({ webhook: await setWebhookActive(user.id, params.id, active) });
});

export const DELETE = route(async (_req, { user, params }) => {
  assertOwner(user);
  await deleteWebhook(user.id, params.id);
  return json({ ok: true });
});
