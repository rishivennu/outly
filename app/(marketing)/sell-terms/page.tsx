import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MP_TERMS_DRAFT, MP_TERMS_UPDATED, SELLER_TERMS, SELLER_TERMS_VERSION } from "@/components/marketplace/policy";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { pageMeta } from "@/lib/marketing/meta";
import { marketplaceState } from "@/lib/marketplace/sellers";

/*
 * R1597 the terms a creator accepts before selling on Outlly. A legal draft until reviewed, so never indexed, and
 * the page exists only once storefronts or seller onboarding are switched on.
 */

export const dynamic = "force-dynamic";

async function requireOpen() {
  const g = (await marketplaceState().catch(() => null))?.gate;
  if (!g?.storefront && !g?.onboarding) notFound();
}

export async function generateMetadata(): Promise<Metadata> {
  await requireOpen();
  return pageMeta({
    title: "Seller terms",
    description: "The draft terms for selling digital products on Outlly: payouts through Razorpay Route, commission, hold period, refunds, tax and what can't be sold.",
    path: "/sell-terms",
    image: "/og/store/index.png",
    index: false,
  });
}

export default async function SellTermsPage() {
  await requireOpen();
  return (
    <section className="py-12 sm:py-20">
      <Shell>
        <PageHead title="Seller terms" updated={MP_TERMS_UPDATED} lead="These terms apply when you sell a digital product on Outlly. You accept them when you apply to sell." />
        <p role="note" className="mt-6 max-w-3xl rounded-2xl bg-secondary px-4 py-3 text-[15px] font-medium leading-relaxed">
          {MP_TERMS_DRAFT} Version {SELLER_TERMS_VERSION}.
        </p>
        <div className="mt-10">
          <Prose>
            {SELLER_TERMS.map((t) => (
              <div key={t.id} id={t.id} className="scroll-mt-28">
                <h2>{t.title}</h2>
                <p>{t.text}</p>
              </div>
            ))}
            <h2>More</h2>
            <p>
              Buyers are covered by the <Link href="/store/terms#marketplace">marketplace purchase terms</Link>. Read the <Link href="/terms">Terms and Conditions</Link> and the{" "}
              <Link href="/privacy">Privacy Policy</Link>, or <Link href="/contact">contact us</Link>.
            </p>
          </Prose>
        </div>
      </Shell>
    </section>
  );
}
