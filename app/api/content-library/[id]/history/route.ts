import { json, route } from "@/lib/http";
import { itemHistory } from "@/lib/vault/actions";

export const dynamic = "force-dynamic";

/** R1495: what happened to this item (published, imported, saved, downloaded, republished), newest first. */
export const GET = route<{ params: { id: string } }>(async (_req, { user, params }) => json({ events: await itemHistory(user, params.id) }, { headers: { "cache-control": "private, no-store" } }));
