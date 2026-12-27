import { sellerOrders } from "@/lib/marketplace/orders";
import { CARD, SellHeader, SplitShare, fmtDay, inr } from "@/components/marketplace/bits";
import { Pager } from "@/components/marketplace/Pager";
import { PayoutBadge } from "@/components/marketplace/PayoutBadge";
import { sellPage } from "@/components/marketplace/studio-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Orders" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/* R1597 the seller's orders. The payout column is the Razorpay transfer state, or why nothing was sent. */
export default async function SellOrdersPage(props: Props) {
  const [{ seller: s, gate }, sp] = await Promise.all([sellPage(), props.searchParams]);
  const cursor = one(sp.cursor).slice(0, 60) || undefined;
  const page = await sellerOrders(s.id, { cursor, take: 50 }).catch(() => null);
  return (
    <div className="page-frame pb-20">
      <SellHeader title="Orders" lead="Every order of your products. Refunds and buyer help go through Outlly support." current="/sell/orders" />
      <section className={`${CARD} mt-6`} aria-label="Orders">
        {!page ? (
          <p className="text-[14px] text-muted-foreground">Orders couldn&apos;t load. Try again in a minute.</p>
        ) : page.rows.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">{gate.checkout ? "No orders yet." : "Buying isn't switched on yet, so there are no orders."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-[14px]">
              <caption className="sr-only">Your orders, newest first</caption>
              <thead className="text-[12.5px] text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">Order</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Product</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Status</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Price</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Earned</th>
                  <th scope="col" className="py-2 font-medium">Payout</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {page.rows.map((o) => (
                  <tr key={o.id} className="align-top">
                    <td className="py-3 pr-3">
                      <span className="font-medium">{o.ref}</span>
                      <span className="block text-[12.5px] text-muted-foreground">{fmtDay(o.paidAt || o.createdAt)}{o.mode === "test" ? " · test" : ""}</span>
                    </td>
                    <td className="py-3 pr-3">{o.productTitle}</td>
                    <td className="py-3 pr-3">{o.status}</td>
                    <td className="py-3 pr-3 text-right tabular-nums">{inr(o.amountMinor)}</td>
                    <td className="py-3 pr-3 text-right tabular-nums"><SplitShare split={o.split} /></td>
                    <td className="py-3">
                      <PayoutBadge label={o.payout} note={o.payoutNote} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page && <Pager base="/sell/orders" nextCursor={page.nextCursor} />}
      </section>
    </div>
  );
}
