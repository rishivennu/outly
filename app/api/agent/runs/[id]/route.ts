import { json, route } from "@/lib/http";
import { runView } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route<{ params: { id: string } }>(async (_req, { user, params }) => json({ run: await runView(user.id, params.id) }, { headers: NO_STORE }), { limit: [120, 60_000] });
