import { json, route } from "@/lib/http";
import { sellerStatements } from "@/lib/marketplace/statements";
import { requireSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 monthly statements (IST months), generated from the ledger after the month closes. */
export const GET = route(async (_req, { user }) => {
  const s = await requireSeller(user);
  return json({ statements: await sellerStatements(s.id) }, { headers: { "cache-control": "private, no-store" } });
});
