import Link from "next/link";
import { ReceiptText, Settings } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHead } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { StoreHome } from "@/components/admin/store/StoreHome";
import { getConfig } from "@/lib/settings";
import { listAdminProducts } from "@/lib/store/products";
import { storeMetrics } from "@/lib/store/orders";

export const metadata = { title: "Digital Store", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function StoreAdminPage(props: { searchParams: Promise<{ days?: string }> }) {
  await requireAdmin("store");
  const sp = await props.searchParams;
  const days = [7, 30, 90, 365].includes(Number(sp.days)) ? Number(sp.days) : 30;
  const [cfg, products, metrics] = await Promise.all([getConfig("store"), listAdminProducts(), storeMetrics(days)]);
  return (
    <>
      <PageHead
        eyebrow="Run"
        title="Digital Store"
        body="PDF products, their pages, sales and deliveries."
        actions={
          <>
            <Button asChild variant="outline"><Link href="/admin/store/orders"><ReceiptText className="h-4 w-4" aria-hidden /> Orders</Link></Button>
            <Button asChild variant="outline"><Link href="/admin/store/settings"><Settings className="h-4 w-4" aria-hidden /> Settings</Link></Button>
          </>
        }
      />
      <StoreHome products={JSON.parse(JSON.stringify(products))} metrics={metrics} store={{ enabled: cfg.enabled, mode: cfg.mode }} days={days} />
    </>
  );
}
