import { json, route } from "@/lib/http";
import { isPlatform } from "@/lib/domain";
import { parseVaultQuery } from "@/lib/vault/core";
import { vaultAccounts, vaultList } from "@/lib/vault/list";

export const dynamic = "force-dynamic";

/**
 * R1495 Content Vault: one page of everything this person may see (Outlly posts, imported posts, unused uploads),
 * with the accounts for the switcher. ?filter= ?sort= ?q= ?accounts=<id,id> ?platform= ?from= ?to= (YYYY-MM-DD) ?offset=
 */
export const GET = route(async (req, { user }) => {
  const q = parseVaultQuery(req.nextUrl.searchParams, isPlatform);
  const accounts = await vaultAccounts(user);
  const list = await vaultList(user, q, accounts);
  return json({ ...list, accounts }, { headers: { "cache-control": "private, no-store" } });
});
