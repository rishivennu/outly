import { json, route } from "@/lib/http";
import { devicePlan } from "@/lib/clipper/device-plan";

export const dynamic = "force-dynamic";

/**
 * R1583: what a device needs to make this clip itself (the Android app's Media3 render): checked instructions from
 * lib/clipper/device-plan-core and a link to the source. The result is reported through ../render as any other.
 */
export const GET = route(async (_req, { user, params }) => json(await devicePlan(user.id, params.id), { headers: { "cache-control": "private, no-store" } }), { limit: [60, 60_000] });
