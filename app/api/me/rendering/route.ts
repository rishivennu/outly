import { json, route } from "@/lib/http";
import { deviceOffer } from "@/lib/render/rollout";

export const dynamic = "force-dynamic";

/**
 * R1585: whether this studio is offered making videos on its own device, in the Editor and in Shorts Clipper. The
 * page only shows or hides the choice by this; videos made on Outlly's servers don't depend on it.
 */
export const GET = route(
  async (_req, { user }) => json({ device: await deviceOffer(user.id) }, { headers: { "cache-control": "private, no-store" } }),
  { limit: [120, 60_000] },
);
