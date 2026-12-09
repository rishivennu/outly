import { json, route } from "@/lib/http";
import { homeView } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route(async (_req, { user }) => json(await homeView(user), { headers: NO_STORE }), { limit: [60, 60_000] });
