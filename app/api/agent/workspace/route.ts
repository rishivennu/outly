import { json, route } from "@/lib/http";
import { workspaceContext } from "./context";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * R1566: the Agent workspace asks here what it may offer: the agent's tool names, real post counts and batch names
 * for the suggested actions and the "@" mentions. A GET that only reads.
 */
export const GET = route(async (_req, { user }) => json(await workspaceContext(user), { headers: NO_STORE }), { limit: [60, 60_000] });
