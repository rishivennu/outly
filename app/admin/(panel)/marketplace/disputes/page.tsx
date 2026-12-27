import { requireAdmin } from "@/lib/admin/guard";
import { adminDisputes } from "@/lib/marketplace/transfers";
import { Card, Empty, PageHead, fmtDate } from "@/components/admin/ui";
import { AdminNav, TD, TH } from "@/components/marketplace/AdminNav";
import { Pager } from "@/components/marketplace/Pager";
import { inr } from "@/components/marketplace/bits";

export const metadata = { title: "Marketplace disputes", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ status?: string; cursor?: string }> };

/* R1597 card disputes (chargebacks) Razorpay reported on marketplace orders. Evidence is submitted in Razorpay's dashboard. */
export default async function MpDisputesPage(props: Props) {
  await requireAdmin("store");
  const sp = await props.searchParams;
  const page = await adminDisputes({ status: sp.status?.slice(0, 30) || undefined, cursor: sp.cursor?.slice(0, 60) || undefined, take: 50 }).catch(() => null);
  return (
    <>
      <PageHead eyebrow="Marketplace" title="Disputes" body="Answer each one in the Razorpay dashboard before its deadline." />
      <AdminNav current="/disputes" />
      <Card>
        {!page ? (
          <p className="text-[14px] text-muted-foreground">Disputes couldn&apos;t load.</p>
        ) : page.rows.length === 0 ? (
          <Empty title="No disputes" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem]">
              <caption className="sr-only">Disputes</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>Order</th>
                  <th scope="col" className={TH}>Razorpay dispute</th>
                  <th scope="col" className={TH}>Amount</th>
                  <th scope="col" className={TH}>Status</th>
                  <th scope="col" className={TH}>Respond by</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {page.rows.map((d) => (
                  <tr key={d.id}>
                    <td className={TD}>
                      <span className="font-medium">{d.orderRef}</span>
                      <span className="block text-[12.5px] text-muted-foreground">{fmtDate(d.createdAt, true)}</span>
                    </td>
                    <td className={`${TD} [overflow-wrap:anywhere]`}>{d.rzpDisputeId}</td>
                    <td className={`${TD} tabular-nums`}>{inr(d.amountMinor)}</td>
                    <td className={TD}>
                      {d.label} · {d.phase.replace(/_/g, " ")}
                    </td>
                    <td className={TD}>{d.respondBy ? fmtDate(d.respondBy, true) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page && <Pager base="/admin/marketplace/disputes" nextCursor={page.nextCursor} params={{ status: sp.status }} />}
      </Card>
    </>
  );
}
