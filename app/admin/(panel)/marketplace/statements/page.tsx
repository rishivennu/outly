import { requireAdmin } from "@/lib/admin/guard";
import { adminStatements } from "@/lib/marketplace/statements";
import { mpPerms } from "@/lib/marketplace/moderation";
import { Card, Empty, PageHead, fmtDate } from "@/components/admin/ui";
import { AdminAct } from "@/components/marketplace/AdminAct";
import { AdminNav, TD, TH } from "@/components/marketplace/AdminNav";
import { inr } from "@/components/marketplace/bits";

export const metadata = { title: "Marketplace statements", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ period?: string }> };

/* R1597 monthly seller statements from the ledger. Tax lines use the rates set in Settings (the CA confirms them). */
export default async function MpStatementsPage(props: Props) {
  const admin = await requireAdmin("store");
  const money = mpPerms(admin.role).money;
  const sp = await props.searchParams;
  const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.period ?? "") ? sp.period : undefined;
  const list = await adminStatements(period).catch(() => null);
  return (
    <>
      <PageHead
        eyebrow="Marketplace"
        title="Statements"
        body="One statement per seller per closed IST month. A closed month never changes."
        actions={<AdminAct url="/api/admin/marketplace/statements" body={{}} label="Build last month's statements" disabled={!money} confirm={{ title: "Build last month's statements?", body: "Sellers who already have one for that month are skipped.", tone: "primary" }} />}
      />
      <AdminNav current="/statements" />
      <Card>
        {!list ? (
          <p className="text-[14px] text-muted-foreground">Statements couldn&apos;t load.</p>
        ) : list.length === 0 ? (
          <Empty title="No statements yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem]">
              <caption className="sr-only">Statements</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>Month</th>
                  <th scope="col" className={TH}>Seller</th>
                  <th scope="col" className={TH}>Sales</th>
                  <th scope="col" className={TH}>Commission</th>
                  <th scope="col" className={TH}>TDS / TCS</th>
                  <th scope="col" className={TH}>Refunds</th>
                  <th scope="col" className={TH}>Transferred</th>
                  <th scope="col" className={TH}>Built</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {list.map((x) => (
                  <tr key={x.id}>
                    <td className={TD}>{x.period}</td>
                    <td className={`${TD} [overflow-wrap:anywhere]`}>{x.sellerId}</td>
                    <td className={`${TD} tabular-nums`}>{inr(x.salesMinor)}</td>
                    <td className={`${TD} tabular-nums`}>{inr(x.commissionMinor)}</td>
                    <td className={`${TD} tabular-nums`}>
                      {inr(x.tdsMinor)} / {inr(x.tcsMinor)}
                    </td>
                    <td className={`${TD} tabular-nums`}>{inr(x.refundsMinor)}</td>
                    <td className={`${TD} tabular-nums`}>{inr(x.transferredMinor)}</td>
                    <td className={TD}>{fmtDate(x.generatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
