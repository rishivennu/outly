import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { sellerById, sellerKycEvents } from "@/lib/marketplace/sellers";
import { sellerMetrics } from "@/lib/marketplace/orders";
import { mpPerms, strikesBySeller } from "@/lib/marketplace/moderation";
import { sellerProducts } from "@/lib/marketplace/views";
import { Card, CardTitle, PageHead, fmtDate } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { AdminAct } from "@/components/marketplace/AdminAct";
import { ListingBadge, inr } from "@/components/marketplace/bits";

export const metadata = { title: "Seller", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

/* R1597 one seller: Razorpay state and history, products, 30-day numbers, and status/payout-hold controls (super). */
export default async function SellerAdminPage(props: Props) {
  const admin = await requireAdmin("store");
  const perms = mpPerms(admin.role);
  const { id } = await props.params;
  const s = await sellerById(id.slice(0, 40));
  if (!s) notFound();
  const [events, products, metrics, strikes] = await Promise.all([sellerKycEvents(s.id), sellerProducts(s), sellerMetrics(s.id, 30).catch(() => null), strikesBySeller([s.id])]);
  const url = `/api/admin/marketplace/sellers/${s.id}`;
  const why = { field: "reason", label: "Reason (recorded in the audit log)", required: true };
  const facts: [string, string][] = [
    ["Legal name", s.legalName],
    ["Email", s.email],
    ["Phone", s.phone],
    ["State", s.stateCode],
    ["PAN", `…${s.panLast4}`],
    ["GSTIN", s.gstin ?? "None"],
    ["Payout to", `${s.payoutMethod === "upi" ? "UPI" : "Bank"} …${s.bankLast4}`],
    ["Linked account", s.linkedAccountId ?? "Not created"],
    ["Terms", `${s.termsVersion}${s.termsAcceptedAt ? `, accepted ${fmtDate(s.termsAcceptedAt)}` : ""}`],
    ["Copyright strikes", String(strikes.get(s.id) ?? 0)],
  ];
  return (
    <>
      <PageHead
        eyebrow={`Marketplace · ${s.status}${s.payoutHold ? " · payouts held" : ""}`}
        title={`@${s.handle}`}
        body={`${s.displayName} · Razorpay: ${s.routeLabel}`}
        actions={
          <Button asChild variant="ghost">
            <Link href="/admin/marketplace/sellers">
              <ChevronLeft className="h-4 w-4" aria-hidden /> Sellers
            </Link>
          </Button>
        }
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardTitle>Details</CardTitle>
          <dl className="grid gap-2 text-[13.5px] sm:grid-cols-2">
            {facts.map(([k, v]) => (
              <div key={k}>
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="[overflow-wrap:anywhere]">{v}</dd>
              </div>
            ))}
          </dl>
          {s.problems.length > 0 && (
            <ul className="mt-4 list-disc pl-5 text-[13px] text-muted-foreground">
              {s.problems.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
          {s.suspendedReason && <p className="mt-3 text-[13px]">Reason on file: {s.suspendedReason}</p>}
        </Card>
        <Card>
          <CardTitle hint={perms.sellers ? "Suspending takes the seller's products off sale and holds new transfers." : "Only a super admin can change a seller's status."}>Controls</CardTitle>
          <div className="flex flex-wrap gap-2">
            <AdminAct url={url} body={{ action: "refresh" }} label="Check with Razorpay" disabled={!perms.money} />
            {s.status !== "active" && s.status !== "closed" && <AdminAct url={url} body={{ action: "activate" }} label="Activate" disabled={!perms.sellers} reason={why} confirm={{ title: "Activate this seller?", body: "Their approved products can go on sale once Razorpay activates their account.", tone: "primary" }} />}
            {s.status !== "suspended" && s.status !== "closed" && <AdminAct url={url} body={{ action: "suspend" }} label="Suspend" variant="danger" disabled={!perms.sellers} reason={why} confirm={{ title: "Suspend this seller?", body: "Their products come off sale and new transfers are held. Buyers keep their downloads." }} />}
            {(s.status === "applied" || s.status === "onboarding") && <AdminAct url={url} body={{ action: "reject" }} label="Reject" variant="danger" disabled={!perms.sellers} reason={why} confirm={{ title: "Reject this application?", body: "The seller can't sell on Outlly." }} />}
            {s.status !== "closed" && <AdminAct url={url} body={{ action: "close" }} label="Close" variant="danger" disabled={!perms.sellers} reason={why} confirm={{ title: "Close this seller account?", body: "This can't be undone here." }} />}
            {s.payoutHold ? (
              <AdminAct url={url} body={{ action: "release" }} label="Release payout hold" disabled={!perms.sellers} reason={why} confirm={{ title: "Release the payout hold?", body: "Transfers to this seller resume.", tone: "primary" }} />
            ) : (
              <AdminAct url={url} body={{ action: "hold" }} label="Hold payouts" disabled={!perms.sellers} reason={why} confirm={{ title: "Hold this seller's payouts?", body: "New transfers are created on hold until you release them." }} />
            )}
          </div>
          <h3 className="mt-5 text-[14px] font-semibold">Last 30 days</h3>
          <p className="mt-1 text-[13.5px]">{metrics ? `${metrics.orders} orders · ${inr(metrics.grossMinor)} sales · ${inr(metrics.earnedMinor)} earned by the seller · ${metrics.refunds} refunds` : "Not available."}</p>
          <p className="mt-2 text-[13px]">
            <Link href={`/admin/marketplace/orders?seller=${s.id}`} className="font-semibold underline underline-offset-4">
              Orders
            </Link>
            {" · "}
            <Link href={`/admin/marketplace/transfers?seller=${s.id}`} className="font-semibold underline underline-offset-4">
              Transfers
            </Link>
          </p>
        </Card>
        <Card>
          <CardTitle>Products</CardTitle>
          {products.length === 0 ? (
            <p className="text-[13.5px] text-muted-foreground">None.</p>
          ) : (
            <ul className="grid gap-2 text-[13.5px]">
              {products.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3">
                  <Link href={`/admin/marketplace/moderation/${p.id}`} className="min-w-0 truncate underline underline-offset-4">
                    {p.title}
                  </Link>
                  <ListingBadge listing={p.listing} />
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardTitle>Razorpay history</CardTitle>
          {events.length === 0 ? (
            <p className="text-[13.5px] text-muted-foreground">Nothing yet.</p>
          ) : (
            <ol className="grid gap-2 text-[13px]">
              {events.map((e) => (
                <li key={e.id} className="flex flex-wrap justify-between gap-2">
                  <span>
                    {e.fromStatus || "new"} → {e.toStatus} <span className="text-muted-foreground">· {e.event} · {e.source}</span>
                  </span>
                  <span className="text-muted-foreground">{fmtDate(e.createdAt, true)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </>
  );
}
