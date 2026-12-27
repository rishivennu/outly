import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { SELLER_STATUSES } from "@/lib/marketplace/core";
import { listSellers } from "@/lib/marketplace/sellers";
import { strikesBySeller } from "@/lib/marketplace/moderation";
import { Card, Empty, PageHead, fmtDate } from "@/components/admin/ui";
import { AdminNav, TD, TH } from "@/components/marketplace/AdminNav";
import { Pager } from "@/components/marketplace/Pager";

export const metadata = { title: "Marketplace sellers", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ status?: string; q?: string; cursor?: string }> };

/* R1597 sellers with their Razorpay account state as Razorpay reported it. */
export default async function SellersPage(props: Props) {
  await requireAdmin("store");
  const sp = await props.searchParams;
  const status = (SELLER_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status : undefined;
  const q = (sp.q ?? "").slice(0, 80) || undefined;
  const page = await listSellers({ status, q, cursor: sp.cursor?.slice(0, 60) || undefined, take: 50 });
  const strikes = await strikesBySeller(page.rows.map((s) => s.id));
  return (
    <>
      <PageHead eyebrow="Marketplace" title="Sellers" />
      <AdminNav current="/sellers" />
      <form className="mb-4 flex flex-wrap items-end gap-2 text-[13px]" role="search">
        <label className="grid gap-1">
          <span className="text-muted-foreground">Status</span>
          <select name="status" defaultValue={status ?? ""} className="h-11 rounded-2xl border border-border/60 bg-secondary/50 px-3">
            <option value="">All</option>
            {SELLER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          <span className="text-muted-foreground">Handle, name or email</span>
          <input name="q" defaultValue={q ?? ""} className="h-11 rounded-2xl border border-border/60 bg-secondary/50 px-3" />
        </label>
        <button type="submit" className="h-11 rounded-full bg-foreground px-5 font-medium text-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Filter
        </button>
      </form>
      <Card>
        {page.rows.length === 0 ? (
          <Empty title="No sellers" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem]">
              <caption className="sr-only">Sellers</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>Seller</th>
                  <th scope="col" className={TH}>Status</th>
                  <th scope="col" className={TH}>Razorpay</th>
                  <th scope="col" className={TH}>Copyright strikes</th>
                  <th scope="col" className={TH}>Since</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {page.rows.map((s) => (
                  <tr key={s.id}>
                    <td className={TD}>
                      <Link href={`/admin/marketplace/sellers/${s.id}`} className="font-medium underline underline-offset-4">
                        @{s.handle}
                      </Link>
                      <span className="block text-[12.5px] text-muted-foreground">{s.displayName}</span>
                    </td>
                    <td className={TD}>
                      {s.status}
                      {s.payoutHold ? " · payouts held" : ""}
                    </td>
                    <td className={TD}>{s.routeLabel}</td>
                    <td className={`${TD} tabular-nums`}>{strikes.get(s.id) ?? 0}</td>
                    <td className={TD}>{fmtDate(s.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager base="/admin/marketplace/sellers" nextCursor={page.nextCursor} params={{ status, q }} />
      </Card>
    </>
  );
}
