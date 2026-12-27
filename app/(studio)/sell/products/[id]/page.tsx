import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { HttpError } from "@/lib/http";
import { sellerProduct } from "@/lib/marketplace/views";
import { FOCUS } from "@/components/marketplace/bits";
import { SellerProductEditor } from "@/components/marketplace/SellerProductEditor";
import { sellPage } from "@/components/marketplace/studio-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit product" };

type Props = { params: Promise<{ id: string }> };

/* R1597 one of the seller's own products; another seller's id is a 404 here (the API answers 403). */
export default async function SellProductPage(props: Props) {
  const [{ seller: s }, { id }] = await Promise.all([sellPage(), props.params]);
  const p = await sellerProduct(s, id).catch((e) => {
    if (e instanceof HttpError && (e.status === 403 || e.status === 404)) return null;
    throw e;
  });
  if (!p) notFound();
  return (
    <div className="page-frame">
      <header className="mt-8 lg:mt-12">
        <Link href="/sell/products" className={`inline-flex min-h-11 items-center gap-2 rounded-full pr-3 text-[14px] text-muted-foreground hover:text-foreground ${FOCUS}`}>
          <ArrowLeft size={16} aria-hidden="true" /> Your products
        </Link>
        <h1 className="display st-title mt-2">{p.title}</h1>
      </header>
      <SellerProductEditor initial={p} handle={s.handle} />
    </div>
  );
}
