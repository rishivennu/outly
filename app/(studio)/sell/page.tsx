import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { sellerMetrics } from "@/lib/marketplace/orders";
import { sellOpen, sellerPath, studioSeller } from "@/lib/marketplace/views";
import { CARD, SellHeader, inr, pct } from "@/components/marketplace/bits";
import { SellApply } from "@/components/marketplace/SellApply";
import { SellerContact } from "@/components/marketplace/SellerContact";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sell on Outlly" };

/*
 * R1597 selling, first page: apply (while onboarding is on), then the seller's state as Razorpay reports it, the
 * current commission and hold, and the 30-day numbers. Nothing here claims money moved; payouts live on Earnings.
 */
export default async function SellPage() {
  const user = (await getCurrentUser())!;
  if (user.actor) redirect("/home");
  const st = await studioSeller(user);
  if (!sellOpen(st)) notFound();
  const s = st.seller;
  const terms = (
    <ul className="mt-3 grid gap-2 text-[14px] sm:grid-cols-3">
      <li>
        <span className="text-muted-foreground">Commission</span>
        <span className="block font-semibold">
          {pct(st.commissionBps)} of each sale{st.minCommissionMinor > 0 ? `, at least ${inr(st.minCommissionMinor)}` : ""}
        </span>
      </li>
      <li>
        <span className="text-muted-foreground">Payment gateway fee</span>
        <span className="block font-semibold">{st.feeBearer === "platform" ? "Paid by Outlly" : "Taken from your share"}</span>
      </li>
      <li>
        <span className="text-muted-foreground">Hold after a sale</span>
        <span className="block font-semibold">{st.holdDays === 0 ? "None" : `${st.holdDays} day${st.holdDays === 1 ? "" : "s"}`}</span>
      </li>
    </ul>
  );

  if (!s || (!s.linkedAccountId && (s.status === "applied" || s.status === "onboarding"))) {
    const u = await db.user.findUnique({ where: { id: user.id }, select: { handle: true, email: true, name: true } });
    return (
      <div className="page-frame pb-20">
        <SellHeader title="Sell on Outlly" lead="Sell your PDFs from your own Outlly shop. Razorpay pays your share to your bank." current="/sell" tabs={false} />
        <section className={`${CARD} mt-6`} aria-labelledby="sell-terms-h">
          <h2 id="sell-terms-h" className="text-[15px] font-semibold">
            The deal
          </h2>
          {terms}
          <p className="mt-3 text-[13px] text-muted-foreground">
            Every product is reviewed before it goes on sale. Read the{" "}
            <Link href="/sell-terms" className="underline underline-offset-2">
              seller terms
            </Link>{" "}
            (draft, pending legal review).
          </p>
        </section>
        <section className={`${CARD} mt-4`} aria-labelledby="apply-h">
          <h2 id="apply-h" className="mb-4 text-[15px] font-semibold">
            Apply
          </h2>
          {!st.gate.onboarding ? (
            <p className="text-[14px] text-muted-foreground">Seller sign-up isn&apos;t open yet.</p>
          ) : !u?.handle ? (
            <p className="text-[14px]">
              Your shop lives at your @handle. Pick one on the{" "}
              <Link href="/link-in-bio" className="font-medium underline underline-offset-2">
                Link in bio
              </Link>{" "}
              page first, then come back here.
            </p>
          ) : (
            <SellApply termsVersion={st.termsVersion} email={s?.email || u.email || ""} displayName={s?.displayName || u.name || ""} handle={u.handle} lastError={s?.error ?? ""} />
          )}
        </section>
      </div>
    );
  }

  const m = await sellerMetrics(s.id, 30).catch(() => null);
  const contact = (await db.sellerProfile.findUnique({ where: { id: s.id }, select: { supportEmail: true } }))?.supportEmail ?? "";
  const closed = s.status === "suspended" || s.status === "rejected" || s.status === "closed";
  return (
    <div className="page-frame pb-20">
      <SellHeader title="Selling" lead={`Your shop: outlly.com${sellerPath(s.handle)}`} current="/sell" />
      {closed && (
        <p role="alert" className="mt-6 rounded-2xl bg-destructive/10 px-4 py-3 text-[14px] text-[hsl(0_72%_38%)] dark:text-destructive">
          Your seller account is {s.status}
          {s.suspendedReason ? `: ${s.suspendedReason}` : "."} Your products are not on sale. Contact support to talk about it.
        </p>
      )}
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <section className={CARD} aria-labelledby="sell-state-h">
          <h2 id="sell-state-h" className="text-[15px] font-semibold">
            {s.ready ? "Ready to sell" : "Not ready to sell yet"}
          </h2>
          <p className="mt-1 text-[14px] text-muted-foreground">Razorpay payout account: {s.routeLabel}</p>
          {s.problems.length > 0 && (
            <ul className="mt-3 list-disc pl-5 text-[14px]">
              {s.problems.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href="/sell/payouts">Payout setup</Link>
            </Button>
            <Button asChild variant={s.ready ? "lime" : "outline"}>
              <Link href="/sell/products">Your products</Link>
            </Button>
          </div>
        </section>
        <section className={CARD} aria-labelledby="sell-30-h">
          <h2 id="sell-30-h" className="text-[15px] font-semibold">
            Last 30 days
          </h2>
          {!st.gate.checkout && !m?.orders ? (
            <p className="mt-2 text-[14px] text-muted-foreground">Buying isn&apos;t switched on yet, so there are no sales.</p>
          ) : m ? (
            <dl className="mt-3 grid grid-cols-3 gap-3 text-[14px]">
              <div>
                <dt className="text-muted-foreground">Orders</dt>
                <dd className="text-[20px] font-semibold tabular-nums">{m.orders}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Sales</dt>
                <dd className="text-[20px] font-semibold tabular-nums">{inr(m.grossMinor)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Earned</dt>
                <dd className="text-[20px] font-semibold tabular-nums">{inr(m.earnedMinor)}</dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-[14px] text-muted-foreground">Sales figures couldn&apos;t load. Try again in a minute.</p>
          )}
          <p className="mt-3 text-[13px] text-muted-foreground">
            Earned is your share after commission. What Razorpay has actually sent is on{" "}
            <Link href="/sell/earnings" className="underline underline-offset-2">
              Earnings
            </Link>
            .
          </p>
        </section>
      </div>
      <section className={`${CARD} mt-4`} aria-labelledby="sell-contact-h">
        <h2 id="sell-contact-h" className="mb-3 text-[15px] font-semibold">
          Shop contact
        </h2>
        <SellerContact initial={contact} />
      </section>
      <section className={`${CARD} mt-4`} aria-labelledby="sell-deal-h">
        <h2 id="sell-deal-h" className="text-[15px] font-semibold">
          Your terms
        </h2>
        {terms}
        <p className="mt-3 text-[13px] text-muted-foreground">
          Accepted version {s.termsVersion}.{" "}
          <Link href="/sell-terms" className="underline underline-offset-2">
            Seller terms
          </Link>
        </p>
      </section>
    </div>
  );
}
