import { json, route } from "@/lib/http";
import { sendTestEvent } from "@/lib/webhooks";
import { assertOwner } from "@/lib/developer";

export const dynamic = "force-dynamic";

/** R1424: sends one signed "test" event now and answers with how it went. */
export const POST = route(
  async (_req, { user, params }) => {
    assertOwner(user);
    return json({ delivery: await sendTestEvent(user.id, params.id) });
  },
  { limit: [6, 60_000] },
);
