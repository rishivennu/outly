import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { canManageStoreMoney } from "@/lib/admin/perms";
import { PageHead } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { StoreSettings, type StoreSettingsView } from "@/components/admin/store/StoreSettings";
import { storeSettingsView } from "@/lib/store/admin";

export const metadata = { title: "Store settings", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function StoreSettingsPage() {
  const admin = await requireAdmin("store");
  const view = (await storeSettingsView()) as StoreSettingsView;
  return (
    <>
      <PageHead
        eyebrow="Digital Store"
        title="Store settings"
        body="Selling on or off, test or live payments, and the Dodo webhooks."
        actions={<Button asChild variant="ghost"><Link href="/admin/store"><ChevronLeft className="h-4 w-4" aria-hidden /> Store</Link></Button>}
      />
      <StoreSettings initial={view} canMoney={canManageStoreMoney(admin.role)} />
    </>
  );
}
