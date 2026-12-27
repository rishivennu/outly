import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { canManageStoreMoney } from "@/lib/admin/perms";
import { PageHead } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { OrdersPanel } from "@/components/admin/store/OrdersPanel";
import { db } from "@/lib/db";
import { listOrders } from "@/lib/store/orders";

export const metadata = { title: "Store orders", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Params = { q?: string; status?: string; product?: string; mode?: string; page?: string };

export default async function StoreOrdersPage(props: { searchParams: Promise<Params> }) {
  const admin = await requireAdmin("store");
  const sp = await props.searchParams;
  const filters = { q: (sp.q ?? "").slice(0, 120), status: (sp.status ?? "").slice(0, 30), product: (sp.product ?? "").slice(0, 40), mode: sp.mode === "live" || sp.mode === "test" ? sp.mode : "" };
  const page = Math.max(1, Number(sp.page) || 1);
  const [data, products] = await Promise.all([
    listOrders({ q: filters.q, status: filters.status, productId: filters.product, mode: filters.mode, page }),
    db.digitalProduct.findMany({ select: { id: true, title: true }, orderBy: { createdAt: "desc" }, take: 200 }),
  ]);
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <>
      <PageHead
        eyebrow="Digital Store"
        title="Orders"
        body="Every checkout, its payment, delivery and downloads."
        actions={<Button asChild variant="ghost"><Link href="/admin/store"><ChevronLeft className="h-4 w-4" aria-hidden /> Store</Link></Button>}
      />
      <OrdersPanel data={data} products={products} filters={filters} canMoney={canManageStoreMoney(admin.role)} query={query} />
    </>
  );
}
