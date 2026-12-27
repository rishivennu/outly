import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { MODERATION, MODERATION_LABEL, moderationQueue, mpPerms, type Moderation } from "@/lib/marketplace/moderation";
import { Card, Empty, PageHead, fmtDate } from "@/components/admin/ui";
import { AdminNav, TD, TH } from "@/components/marketplace/AdminNav";
import { inr } from "@/components/marketplace/bits";

export const metadata = { title: "Marketplace review", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ state?: string }> };

/* R1597 the review queue, oldest submission first. Approving lists the product; the other decisions need a reason. */
export default async function ModerationPage(props: Props) {
  const admin = await requireAdmin("store");
  const can = mpPerms(admin.role).moderate;
  const sp = await props.searchParams;
  const state: Moderation = (MODERATION as readonly string[]).includes(sp.state ?? "") ? (sp.state as Moderation) : "pending";
  const rows = await moderationQueue({ moderation: state });
  return (
    <>
      <PageHead eyebrow="Marketplace" title="Review" body={can ? "Check every product against the PDF before it goes on sale." : "Read only: super and marketing admins decide."} />
      <AdminNav current="/moderation" />
      <nav aria-label="Review state" className="mb-4 flex flex-wrap gap-2 text-[13px]">
        {MODERATION.map((m) => (
          <Link key={m} href={`/admin/marketplace/moderation?state=${m}`} aria-current={m === state ? "page" : undefined} className={`inline-flex min-h-11 items-center rounded-full px-3 ${m === state ? "bg-foreground text-background" : "bg-secondary hover:bg-secondary/70"}`}>
            {MODERATION_LABEL[m]}
          </Link>
        ))}
      </nav>
      <Card>
        {rows.length === 0 ? (
          <Empty title={`Nothing ${MODERATION_LABEL[state].toLowerCase()}`} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem]">
              <caption className="sr-only">{MODERATION_LABEL[state]} products</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>Product</th>
                  <th scope="col" className={TH}>Seller</th>
                  <th scope="col" className={TH}>Price</th>
                  <th scope="col" className={TH}>Sent</th>
                  <th scope="col" className={TH}>Reports</th>
                  <th scope="col" className={TH}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {rows.map((r) => (
                  <tr key={r.productId}>
                    <td className={TD}>
                      <Link href={`/admin/marketplace/moderation/${r.productId}`} className="font-medium underline underline-offset-4">
                        {r.title}
                      </Link>
                      {r.note && <span className="block text-[12.5px] text-muted-foreground">{r.note}</span>}
                    </td>
                    <td className={TD}>@{r.handle}</td>
                    <td className={`${TD} tabular-nums`}>{inr(r.priceMinor)}</td>
                    <td className={TD}>{r.submittedAt ? fmtDate(r.submittedAt) : "–"}</td>
                    <td className={`${TD} tabular-nums`}>{r.openReports}</td>
                    <td className={`${TD} whitespace-nowrap`}>
                      <Link href={`/admin/marketplace/moderation/${r.productId}`} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
                        Review
                      </Link>
                    </td>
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
