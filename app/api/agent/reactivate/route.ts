import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { reactivate } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const POST = route(async (_req, { user }) => json({ settings: await reactivate(user.id, realUserId(user)) }, { headers: NO_STORE }), { limit: [10, 60_000] });
