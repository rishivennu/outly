import { requireAdmin } from "@/lib/admin/guard";
import { adminMarketplaceOrders } from "@/lib/marketplace/orders";
import { mpPerms } from "@/lib/marketplace/moderation";
import { Card, Empty, PageHead, fmtDate } from "@/components/admin/ui";
import { AdminAct } from "@/components/marketplace/AdminAct";
import { AdminNav, TD, TH } from "@/components/marketplace/AdminNav";
import { Pager } from "@/components/marketplace/Pager";
import { PayoutBadge } from "@/components/marketplace/PayoutBadge";
import { SplitShare, inr } from "@/components/marketplace/bits";

export const metadata = { title: "Marketplace orders", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ seller?: string; status?: string; q?: string; cursor?: string }> };

/* R1597 marketplace orders with the split and the Razorpay transfer state. Refunds and transfer retries: super and finance. */
export default async function MpOrdersPage(props: Props) {
  const admin = await requireAdmin("store");
  const money = mpPerms(admin.role).money;
  const sp = await props.searchParams;
  const f = { sellerId: sp.seller?.slice(0, 40) || undefined, status: sp.status?.slice(0, 30) || undefined, q: sp.q?.slice(0, 120) || undefined };
  const page = await adminMarketplaceOrders({ ...f, cursor: sp.cursor?.slice(0, 60) || undefined, take: 50 }).catch(() => null);
  return (
    <>
      <PageHead eyebrow="Marketplace" title="Orders" body={money ? "Refunds reverse the seller's share from their Razorpay account." : "Read only: super and finance admins refund."} />
      <AdminNav current="/orders" />
      <form className="mb-4 flex flex-wrap items-end gap-2 text-[13px]" role="search">
        {f.sellerId && <input type="hidden" name="seller" value={f.sellerId} />}
        <label className="grid gap-1">
          <span className="text-muted-foreground">Order ref or email</span>
          <input name="q" defaultValue={f.q ?? ""} className="h-11 rounded-2xl border border-border/60 bg-secondary/50 px-3" />
        </label>
        <button type="submit" className="h-11 rounded-full bg-foreground px-5 font-medium text-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Search
        </button>
      </form>
      <Card>
        {!page ? (
          <p className="text-[14px] text-muted-foreground">Orders couldn&apos;t load.</p>
        ) : page.rows.length === 0 ? (
          <Empty title="No marketplace orders" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[60rem]">
              <caption className="sr-only">Marketplace orders</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>Order</th>
                  <th scope="col" className={TH}>Product</th>
                  <th scope="col" className={TH}>Status</th>
                  <th scope="col" className={TH}>Paid</th>
                  <th scope="col" className={TH}>Commission</th>
                  <th scope="col" className={TH}>Seller share</th>
                  <th scope="col" className={TH}>Payout</th>
                  <th scope="col" className={TH}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {page.rows.map((o) => (
                  <tr key={o.id}>
                    <td className={TD}>
                      <span className="font-medium">{o.ref}</span>
                      <span className="block text-[12.5px] text-muted-foreground [overflow-wrap:anywhere]">
                        {o.email} · {fmtDate(o.paidAt || o.createdAt, true)}
                        {o.mode === "test" ? " · test" : ""}
                      </span>
                    </td>
                    <td className={TD}>{o.productTitle}</td>
                    <td className={TD}>{o.status}</td>
                    <td className={`${TD} tabular-nums`}>{inr(o.amountMinor)}</td>
                    <td className={`${TD} tabular-nums`}>{o.split ? inr(o.split.commissionMinor) : "–"}</td>
                    <td className={`${TD} tabular-nums`}><SplitShare split={o.split} /></td>
                    <td className={TD}>
                      <PayoutBadge label={o.payout} note={o.payoutNote} />
                    </td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {o.status === "paid" && (
                        <span className="flex flex-wrap gap-2">
                          <AdminAct url={`/api/admin/marketplace/orders/${o.id}`} body={{ action: "refund" }} label="Refund" variant="danger" disabled={!money} reason={{ field: "reason", label: "Reason", required: true }} confirm={{ title: `Refund ${o.ref} in full?`, body: "Razorpay refunds the buyer and reverses the seller's share. The download link stops working." }} />
                          {o.transfer?.status === "failed" && <AdminAct url={`/api/admin/marketplace/orders/${o.id}`} body={{ action: "retry_transfer" }} label="Retry transfer" disabled={!money} />}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page && <Pager base="/admin/marketplace/orders" nextCursor={page.nextCursor} params={{ seller: f.sellerId, q: f.q }} />}
      </Card>
    </>
  );
}
