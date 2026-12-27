import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHead } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { ProductEditor } from "@/components/admin/store/ProductEditor";
import { getConfig } from "@/lib/settings";
import { getAdminProduct } from "@/lib/store/products";

export const metadata = { title: "Edit product", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function StoreProductPage(props: { params: Promise<{ id: string }> }) {
  await requireAdmin("store");
  const { id } = await props.params;
  const [p, cfg] = await Promise.all([getAdminProduct(id.slice(0, 40)).catch(() => null), getConfig("store")]);
  if (!p) notFound();
  return (
    <>
      <PageHead
        eyebrow="Digital Store"
        title={p.title}
        actions={<Button asChild variant="ghost"><Link href="/admin/store"><ChevronLeft className="h-4 w-4" aria-hidden /> All products</Link></Button>}
      />
      <ProductEditor key={p.id} initial={JSON.parse(JSON.stringify(p))} storeOn={cfg.enabled} />
    </>
  );
}
