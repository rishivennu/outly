import { requireAdmin } from "@/lib/admin/guard";
import { TRANSFERS_OFF_NOTE } from "@/lib/marketplace/core";
import { marketplaceState } from "@/lib/marketplace/sellers";
import { adminTransfers } from "@/lib/marketplace/transfers";
import { mpPerms } from "@/lib/marketplace/moderation";
import { Card, Empty, PageHead, fmtDate } from "@/components/admin/ui";
import { AdminAct } from "@/components/marketplace/AdminAct";
import { AdminNav, TD, TH } from "@/components/marketplace/AdminNav";
import { Pager } from "@/components/marketplace/Pager";
import { PayoutBadge } from "@/components/marketplace/PayoutBadge";
import { inr } from "@/components/marketplace/bits";

export const metadata = { title: "Marketplace transfers", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ seller?: string; status?: string; cursor?: string }> };

/* R1597 Route transfers exactly as Razorpay reported them. Holding or releasing one: super and finance. */
export default async function MpTransfersPage(props: Props) {
  const admin = await requireAdmin("store");
  const money = mpPerms(admin.role).money;
  const sp = await props.searchParams;
  const f = { sellerId: sp.seller?.slice(0, 40) || undefined, status: sp.status?.slice(0, 30) || undefined };
  const [st, page] = await Promise.all([marketplaceState(), adminTransfers({ ...f, cursor: sp.cursor?.slice(0, 60) || undefined, take: 50 }).catch(() => null)]);
  return (
    <>
      <PageHead eyebrow="Marketplace" title="Transfers" body={st.gate.transfers ? "Seller shares sent through Razorpay Route." : `${TRANSFERS_OFF_NOTE}.`} />
      <AdminNav current="/transfers" />
      <Card>
        {!page ? (
          <p className="text-[14px] text-muted-foreground">Transfers couldn&apos;t load.</p>
        ) : page.rows.length === 0 ? (
          <Empty title="No transfers" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem]">
              <caption className="sr-only">Transfers</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>Order</th>
                  <th scope="col" className={TH}>Razorpay transfer</th>
                  <th scope="col" className={TH}>Amount</th>
                  <th scope="col" className={TH}>State</th>
                  <th scope="col" className={TH}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {page.rows.map((t) => (
                  <tr key={t.id}>
                    <td className={TD}>
                      <span className="font-medium">{t.orderRef}</span>
                      <span className="block text-[12.5px] text-muted-foreground">
                        {fmtDate(t.createdAt, true)}
                        {t.mode === "test" ? " · test" : ""}
                      </span>
                    </td>
                    <td className={`${TD} [overflow-wrap:anywhere]`}>{t.rzpTransferId ?? "–"}</td>
                    <td className={`${TD} tabular-nums`}>
                      {inr(t.amountMinor)}
                      {t.amountReversedMinor > 0 && <span className="block text-[12.5px] text-muted-foreground">{inr(t.amountReversedMinor)} reversed</span>}
                    </td>
                    <td className={TD}>
                      <PayoutBadge label={t.label} note={t.error} />
                    </td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {t.status === "processed" && t.settlementStatus !== "settled" && (
                        <AdminAct url={`/api/admin/marketplace/transfers/${t.id}`} body={{ hold: !t.onHold, until: null }} label={t.onHold ? "Release hold" : "Hold"} disabled={!money} confirm={{ title: t.onHold ? "Release this transfer?" : "Hold this transfer?", body: t.onHold ? "Razorpay settles it to the seller on its normal schedule." : "Razorpay keeps it in the seller's account until you release it.", tone: "primary" }} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page && <Pager base="/admin/marketplace/transfers" nextCursor={page.nextCursor} params={{ seller: f.sellerId, status: f.status }} />}
      </Card>
    </>
  );
}
