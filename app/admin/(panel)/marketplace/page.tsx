import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { db } from "@/lib/db";
import { marketplaceState } from "@/lib/marketplace/sellers";
import { mpPerms } from "@/lib/marketplace/moderation";
import { Card, CardTitle, PageHead, Pill } from "@/components/admin/ui";
import { AdminNav } from "@/components/marketplace/AdminNav";

export const metadata = { title: "Marketplace", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/* R1597 Admin > Marketplace: what is switched on, what waits for a decision, and the sellers by state. */
export default async function MarketplaceAdminPage() {
  const admin = await requireAdmin("store");
  const perms = mpPerms(admin.role);
  const [st, pending, reports, sellers] = await Promise.all([
    marketplaceState(),
    db.marketplaceListing.count({ where: { moderation: "pending" } }),
    db.marketplaceReport.count({ where: { status: "open" } }),
    db.sellerProfile.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const g = st.gate;
  const flags: [string, boolean, string][] = [
    ["Storefronts", g.storefront, "Public seller pages at /store/<handle>"],
    ["Seller sign-up", g.onboarding, "Creators can apply at /sell"],
    ["Checkout", g.checkout, "Buyers can pay through Razorpay"],
    ["Transfers", g.transfers, "Seller shares are sent through Razorpay Route"],
  ];
  return (
    <>
      <PageHead eyebrow="Run" title="Marketplace" body={`Creators selling PDFs on Outlly. Razorpay ${st.cfg.mode} mode.`} />
      <AdminNav current="" />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card aria-labelledby="mp-flags">
          <CardTitle hint={perms.settings ? undefined : "Only a super admin can change these."}>
            <span id="mp-flags">Switches</span>
          </CardTitle>
          <ul className="grid gap-3 text-[14px]">
            {flags.map(([k, on, hint]) => (
              <li key={k} className="flex items-start justify-between gap-3">
                <span>
                  <span className="font-medium">{k}</span>
                  <span className="block text-[12.5px] text-muted-foreground">{hint}</span>
                </span>
                <Pill tone={on ? "ok" : "muted"}>{on ? "On" : "Off"}</Pill>
              </li>
            ))}
          </ul>
          {g.problems.length > 0 && (
            <ul className="mt-4 list-disc pl-5 text-[13px] text-muted-foreground">
              {g.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <p className="mt-4 text-[13px]">
            <Link href="/admin/marketplace/settings" className="font-semibold underline underline-offset-4">
              Settings
            </Link>
          </p>
        </Card>
        <Card aria-labelledby="mp-wait">
          <CardTitle>
            <span id="mp-wait">Waiting for a decision</span>
          </CardTitle>
          <ul className="grid gap-3 text-[14px]">
            <li className="flex items-center justify-between gap-3">
              <Link href="/admin/marketplace/moderation" className="font-medium underline underline-offset-4">
                Products to review
              </Link>
              <span className="tabular-nums">{pending}</span>
            </li>
            <li className="flex items-center justify-between gap-3">
              <Link href="/admin/marketplace/reports" className="font-medium underline underline-offset-4">
                Open reports and appeals
              </Link>
              <span className="tabular-nums">{reports}</span>
            </li>
          </ul>
          <h3 className="mt-5 text-[14px] font-semibold">Sellers</h3>
          {sellers.length === 0 ? (
            <p className="mt-1 text-[13px] text-muted-foreground">No sellers yet.</p>
          ) : (
            <ul className="mt-2 flex flex-wrap gap-2 text-[13px]">
              {sellers.map((s) => (
                <li key={s.status}>
                  <Link href={`/admin/marketplace/sellers?status=${s.status}`} className="inline-flex min-h-11 items-center rounded-full bg-secondary px-3 hover:bg-secondary/70">
                    {s.status}: {s._count._all}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
