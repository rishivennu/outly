import { sellerKycEvents } from "@/lib/marketplace/sellers";
import { CARD, SellHeader, fmtDay } from "@/components/marketplace/bits";
import { KycRefresh } from "@/components/marketplace/KycRefresh";
import { sellPage } from "@/components/marketplace/studio-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Payout setup" };

const reqText = (r: unknown): string => {
  if (typeof r === "string") return r;
  if (r && typeof r === "object") {
    const o = r as Record<string, unknown>;
    return [o.description, o.reason_code, o.field_reference].filter((x) => typeof x === "string" && x).join(" · ") || "Razorpay needs more details";
  }
  return "Razorpay needs more details";
};

/* R1597 the Razorpay linked account exactly as Razorpay reports it: status, what it still needs, and the history. */
export default async function PayoutsPage() {
  const { seller: s } = await sellPage();
  const events = await sellerKycEvents(s.id).catch(() => []);
  return (
    <div className="page-frame pb-20">
      <SellHeader title="Payout setup" lead="Razorpay checks your details and pays your share to your bank. This page shows what Razorpay has told us." current="/sell/payouts" />
      <section className={`${CARD} mt-6`} aria-labelledby="po-h">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="po-h" className="text-[15px] font-semibold">
              {s.routeLabel}
            </h2>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {s.linkedAccountId ? "Razorpay linked account created" : "No Razorpay account yet"}
              {s.activatedAt ? ` · activated ${fmtDay(s.activatedAt)}` : ""}
              {s.payoutMethod ? ` · pays to ${s.payoutMethod === "upi" ? "UPI" : "bank account"} ending ${s.bankLast4}` : ""}
            </p>
          </div>
          {s.linkedAccountId && <KycRefresh />}
        </div>
        {s.error && (
          <p role="alert" className="mt-3 text-[14px] font-medium text-[hsl(0_72%_38%)] dark:text-destructive">
            {s.error}
          </p>
        )}
        {s.requirements.length > 0 && (
          <div className="mt-4">
            <h3 className="text-[14px] font-semibold">Razorpay still needs</h3>
            <ul className="mt-1 list-disc pl-5 text-[14px]">
              {s.requirements.map((r, i) => (
                <li key={i}>{reqText(r)}</li>
              ))}
            </ul>
          </div>
        )}
        {s.problems.length > 0 && (
          <div className="mt-4">
            <h3 className="text-[14px] font-semibold">Before your products can go on sale</h3>
            <ul className="mt-1 list-disc pl-5 text-[14px]">
              {s.problems.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        )}
      </section>
      <section className={`${CARD} mt-4`} aria-labelledby="po-hist">
        <h2 id="po-hist" className="text-[15px] font-semibold">
          History
        </h2>
        {events.length === 0 ? (
          <p className="mt-2 text-[14px] text-muted-foreground">Nothing yet.</p>
        ) : (
          <ol className="mt-3 grid gap-2 text-[14px]">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap justify-between gap-2 border-b border-foreground/10 pb-2 last:border-0">
                <span>
                  {e.fromStatus === e.toStatus ? e.toStatus || e.event : `${e.fromStatus || "new"} → ${e.toStatus}`}
                  <span className="text-muted-foreground"> · {e.event}</span>
                </span>
                <span className="text-muted-foreground">{fmtDay(e.createdAt)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
