import { json, route } from "@/lib/http";
import { conversationView } from "@/lib/agent/engine";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route<{ params: { id: string } }>(async (_req, { user, params }) => json({ conversation: await conversationView(user.id, params.id) }, { headers: NO_STORE }), { limit: [60, 60_000] });
