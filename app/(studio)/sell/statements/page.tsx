import { sellerStatements } from "@/lib/marketplace/statements";
import { CARD, SellHeader, inr } from "@/components/marketplace/bits";
import { sellPage } from "@/components/marketplace/studio-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Statements" };

const monthName = (p: string) => new Date(`${p}-15T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/* R1597 one statement per closed IST month, built from the ledger. Tax lines use the rates the admin set. */
export default async function SellStatementsPage() {
  const { seller: s } = await sellPage();
  const list = await sellerStatements(s.id).catch(() => null);
  return (
    <div className="page-frame pb-20">
      <SellHeader title="Statements" lead="A statement for each month after it closes, with sales, commission, tax withheld, refunds and transfers." current="/sell/statements" />
      <section className={`${CARD} mt-6`} aria-label="Statements">
        {!list ? (
          <p className="text-[14px] text-muted-foreground">Statements couldn&apos;t load. Try again in a minute.</p>
        ) : list.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">No statements yet. The first one appears after a month with sales closes.</p>
        ) : (
          <ul className="divide-y divide-foreground/10 text-[14px]">
            {list.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span>
                  <span className="font-medium">{monthName(x.period)}</span>
                  <span className="block text-[12.5px] text-muted-foreground">
                    Sales {inr(x.salesMinor)} · commission {inr(x.commissionMinor)}
                    {x.tdsMinor || x.tcsMinor ? ` · tax withheld ${inr(x.tdsMinor + x.tcsMinor)}` : ""} · transferred {inr(x.transferredMinor)}
                  </span>
                </span>
                <a href={`/api/sell/statements/${x.period}`} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4" download>
                  Download PDF<span className="sr-only"> for {monthName(x.period)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
