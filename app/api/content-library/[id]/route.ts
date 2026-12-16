import { json, route } from "@/lib/http";
import { itemDetail } from "@/lib/vault/actions";

export const dynamic = "force-dynamic";

/** R1495: one Content Vault item (p_<post>, x_<imported post>, m_<upload>) with its files and where it can go. */
export const GET = route<{ params: { id: string } }>(async (_req, { user, params }) => json(await itemDetail(user, params.id), { headers: { "cache-control": "private, no-store" } }));
