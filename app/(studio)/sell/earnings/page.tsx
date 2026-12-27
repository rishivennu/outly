import { TRANSFERS_OFF_NOTE } from "@/lib/marketplace/core";
import { sellerEarnings, sellerTransfers } from "@/lib/marketplace/transfers";
import { CARD, SellHeader, fmtDay, inr } from "@/components/marketplace/bits";
import { Pager } from "@/components/marketplace/Pager";
import { PayoutBadge } from "@/components/marketplace/PayoutBadge";
import { sellPage } from "@/components/marketplace/studio-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Earnings" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/*
 * R1597 "Earned" is the split arithmetic on paid orders; every other figure is a Razorpay transfer state that
 * lane MA stored from Razorpay's own answers. They are never added together as "paid".
 */
export default async function SellEarningsPage(props: Props) {
  const [{ seller: s, gate }, sp] = await Promise.all([sellPage(), props.searchParams]);
  const cursor = one(sp.cursor).slice(0, 60) || undefined;
  const [e, t] = await Promise.all([sellerEarnings(s.id).catch(() => null), sellerTransfers(s.id, { cursor, take: 50 }).catch(() => null)]);
  const rows: [string, number, string][] = e
    ? [
        ["Not sent yet", e.notSentMinor, gate.transfers ? "Waiting to be sent by Razorpay" : TRANSFERS_OFF_NOTE],
        ["Sending", e.sendingMinor, "Razorpay is creating the transfer"],
        ["On hold", e.onHoldMinor, "In your Razorpay account, held for the refund period"],
        ["Settling", e.settlingMinor, "Released, waiting for Razorpay's settlement to your bank"],
        ["Paid to your bank", e.paidToBankMinor, "Razorpay reports these as settled"],
        ["Failed", e.failedMinor, "Razorpay refused the transfer. Outlly support can retry it."],
        ["Reversed", e.reversedMinor, "Taken back after a refund or dispute"],
      ]
    : [];
  return (
    <div className="page-frame pb-20">
      <SellHeader title="Earnings" lead="What you earned, and where Razorpay says that money is." current="/sell/earnings" />
      {!e ? (
        <p className={`${CARD} mt-6 text-[14px] text-muted-foreground`}>Earnings couldn&apos;t load. Try again in a minute.</p>
      ) : (
        <>
          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            <section className={CARD} aria-labelledby="ea-earned">
              <h2 id="ea-earned" className="text-[13px] font-medium text-muted-foreground">
                Earned
              </h2>
              <p className="mt-1 text-[26px] font-semibold tabular-nums">{inr(e.earnedMinor)}</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">Your share of paid orders, after commission and tax withheld. Not the same as paid out.</p>
            </section>
            <section className={CARD} aria-labelledby="ea-ref">
              <h2 id="ea-ref" className="text-[13px] font-medium text-muted-foreground">
                Refunded
              </h2>
              <p className="mt-1 text-[26px] font-semibold tabular-nums">{inr(e.refundedMinor)}</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">Your share of refunded orders.</p>
            </section>
            <section className={CARD} aria-labelledby="ea-debt">
              <h2 id="ea-debt" className="text-[13px] font-medium text-muted-foreground">
                Owed to Outlly
              </h2>
              <p className="mt-1 text-[26px] font-semibold tabular-nums">{inr(e.debtMinor)}</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">Refunds that couldn&apos;t be reversed; taken from future sales.</p>
            </section>
          </div>
          <section className={`${CARD} mt-4`} aria-labelledby="ea-where">
            <h2 id="ea-where" className="text-[15px] font-semibold">
              Where your share is
            </h2>
            {!gate.transfers && <p className="mt-1 text-[13px] text-muted-foreground">{TRANSFERS_OFF_NOTE}. Nothing has been sent to your Razorpay account.</p>}
            <dl className="mt-3 divide-y divide-foreground/10 text-[14px]">
              {rows.map(([k, v, hint]) => (
                <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
                  <dt>
                    <span className="font-medium">{k}</span>
                    <span className="block text-[12.5px] text-muted-foreground">{hint}</span>
                  </dt>
                  <dd className="tabular-nums">{inr(v)}</dd>
                </div>
              ))}
            </dl>
          </section>
        </>
      )}
      <section className={`${CARD} mt-4`} aria-labelledby="ea-tr">
        <h2 id="ea-tr" className="text-[15px] font-semibold">
          Transfers
        </h2>
        {!t ? (
          <p className="mt-2 text-[14px] text-muted-foreground">Transfers couldn&apos;t load.</p>
        ) : t.rows.length === 0 ? (
          <p className="mt-2 text-[14px] text-muted-foreground">{gate.transfers ? "No transfers yet." : `None. ${TRANSFERS_OFF_NOTE}.`}</p>
        ) : (
          <ul className="mt-3 divide-y divide-foreground/10 text-[14px]">
            {t.rows.map((x) => (
              <li key={x.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <span>
                  <span className="font-medium">{x.orderRef}</span>
                  <span className="block text-[12.5px] text-muted-foreground">
                    {fmtDay(x.createdAt)}
                    {x.mode === "test" ? " · test" : ""}
                    {x.amountReversedMinor ? ` · ${inr(x.amountReversedMinor)} reversed` : ""}
                  </span>
                </span>
                <span className="flex items-start gap-4">
                  <span className="tabular-nums">{inr(x.amountMinor)}</span>
                  <PayoutBadge label={x.label} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {t && <Pager base="/sell/earnings" nextCursor={t.nextCursor} />}
      </section>
    </div>
  );
}
