import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { createApiKey } from "@/lib/api-keys";
import { keyBody } from "@/lib/developer";

export const dynamic = "force-dynamic";

/** R1424: a new API key. The full key is in this answer only. */
export const POST = route(
  async (req, { user }) => {
    const { name } = keyBody.parse(await req.json());
    return json(await createApiKey(realUserId(user), user.id, name), { status: 201, headers: { "cache-control": "no-store" } });
  },
  { limit: [10, 60_000] },
);
