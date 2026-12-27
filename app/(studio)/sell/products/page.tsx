import Link from "next/link";
import { sellerProducts } from "@/lib/marketplace/views";
import { CARD, FOCUS, ListingBadge, SellHeader, fmtDay, inr } from "@/components/marketplace/bits";
import { NewSellerProduct } from "@/components/marketplace/NewSellerProduct";
import { sellPage } from "@/components/marketplace/studio-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your products" };

/* R1597 the seller's products in every state. Each goes on sale only after Outlly's review approves it. */
export default async function SellProductsPage() {
  const st = await sellPage();
  const s = st.seller;
  const list = await sellerProducts(s);
  const closed = s.status === "suspended" || s.status === "rejected" || s.status === "closed";
  return (
    <div className="page-frame pb-20">
      <SellHeader title="Your products" lead="PDFs you sell. Outlly reviews each one, and every change to an approved product, before buyers see it." current="/sell/products" />
      {!closed && (
        <section className={`${CARD} mt-6`} aria-labelledby="np-h">
          <h2 id="np-h" className="mb-3 text-[15px] font-semibold">
            Start a product
          </h2>
          <NewSellerProduct minMajor={st.minPriceMinor / 100} maxMajor={st.maxPriceMinor / 100} />
        </section>
      )}
      <section className={`${CARD} mt-4`} aria-label="Products">
        {list.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">No products yet.</p>
        ) : (
          <ul className="divide-y divide-foreground/10">
            {list.map((p) => (
              <li key={p.id}>
                <Link href={`/sell/products/${p.id}`} className={`flex items-center gap-4 rounded-2xl px-1 py-3 hover:bg-secondary/50 ${FOCUS}`}>
                  {p.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.coverUrl} alt="" className="h-16 w-12 shrink-0 rounded-lg bg-secondary object-cover" />
                  ) : (
                    <span className="h-16 w-12 shrink-0 rounded-lg bg-secondary" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{p.title}</span>
                    <span className="block text-[12.5px] text-muted-foreground">
                      {inr(p.priceMinor)} · {p.status === "archived" ? "archived" : `updated ${fmtDay(p.updatedAt)}`}
                    </span>
                  </span>
                  <ListingBadge listing={p.listing} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
