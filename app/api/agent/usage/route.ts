import { json, route } from "@/lib/http";
import { agentUsage } from "@/lib/agent/usage";
import { ownerTimezone } from "@/lib/agent/settings";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route(async (_req, { user }) => json({ usage: await agentUsage(user.id, await ownerTimezone(user.id), new Date()) }, { headers: NO_STORE }), { limit: [60, 60_000] });
