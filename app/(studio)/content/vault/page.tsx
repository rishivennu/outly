import { getCurrentUser } from "@/lib/auth";
import { isPlatform } from "@/lib/domain";
import { parseItemKey, parseVaultQuery } from "@/lib/vault/core";
import { vaultAccounts, vaultList } from "@/lib/vault/list";
import { dayOf } from "@/lib/vault/view";
import { ContentVault } from "@/components/content/vault/ContentVault";

export const dynamic = "force-dynamic";
export const metadata = { title: "Content Vault" };

type Search = Record<string, string | string[] | undefined>;

/**
 * R1495: the Content Vault. The first page is read here with the view the address names (?filter= ?accounts= ...),
 * so a refresh or a shared link opens on it; every change after that goes through /api/content-library.
 */
export default async function ContentVaultPage(props: { searchParams: Promise<Search> }) {
  const user = (await getCurrentUser())!;
  const raw = await props.searchParams;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) if (typeof v === "string") sp.set(k, v);
  const q = parseVaultQuery(sp, isPlatform);
  const accounts = await vaultAccounts(user);
  // An unknown account in the link is dropped, as the switcher drops it.
  const known = q.accounts?.filter((id) => accounts.some((a) => a.id === id)) ?? null;
  const query = { ...q, accounts: known?.length ? known : null, offset: 0 };
  const list = await vaultList(user, query, accounts);
  const item = sp.get("item");
  return (
    <ContentVault
      initial={list}
      accounts={accounts}
      start={{ filter: query.filter, sort: query.sort, q: query.q ?? "", platform: query.platform, from: dayOf(query.from), to: dayOf(query.to), accounts: query.accounts, item: item && parseItemKey(item) ? item : null }}
    />
  );
}
