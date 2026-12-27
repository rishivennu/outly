import type { Metadata } from "next";
import Link from "next/link";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { pageMeta } from "@/lib/marketing/meta";
import { getConfig } from "@/lib/settings";
import { STORE_POLICY, STORE_POLICY_VERSION } from "@/lib/store/core";
import { supportEmailOf } from "@/lib/store/products";

/*
 * R1594 the store's purchase terms, the exact words a buyer ticks at checkout. Each order keeps the version it was
 * accepted under (STORE_POLICY_VERSION), so changing a word here means bumping that version.
 */

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const cfg = await getConfig("store").catch(() => null);
  return pageMeta({
    title: "Store purchase terms",
    description: "The terms for buying a digital PDF from the Outlly Store: delivery, licence, refunds, delivery issues and privacy.",
    path: "/store/terms",
    image: "/og/store/index.png",
    index: !!cfg?.enabled && cfg.mode === "live",
  });
}

const anchor = (title: string) => (/refund/i.test(title) ? "refunds" : title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));

export default async function StoreTermsPage() {
  const cfg = await getConfig("store").catch(() => null);
  const support = supportEmailOf(cfg);
  return (
    <section className="py-12 sm:py-20">
      <Shell>
        <PageHead title="Store purchase terms" updated={STORE_POLICY_VERSION} lead="These terms apply to every digital product bought from the Outlly Store. You accept them at checkout, before you pay." />
        <div className="mt-10">
          <Prose>
            {STORE_POLICY.map((t) => (
              <div key={t.title} id={anchor(t.title)} className="scroll-mt-28">
                <h2>{t.title}</h2>
                <p>{t.text}</p>
              </div>
            ))}
            <h2>Refunds in practice</h2>
            <p>
              Write to <a href={`mailto:${support}`}>{support}</a> with your order reference (it starts with OS-). We reply within two working days. An approved refund goes back to the
              way you paid through Dodo Payments, and the download link stops working.
            </p>
            <h2>Payments and receipts</h2>
            <p>
              Dodo Payments is the merchant of record for store purchases and emails you a receipt. Outlly emails the PDF. Prices include taxes where they apply, and the breakdown is on
              the payment page and the receipt. Every purchase is a one-time payment; nothing renews.
            </p>
            <h2>More</h2>
            <p>
              Read the <Link href="/terms">Terms and Conditions</Link>, the <Link href="/privacy">Privacy Policy</Link>, or <Link href="/contact">contact us</Link>. Lost your email?{" "}
              <Link href="/store/recover">Find your purchase</Link>.
            </p>
          </Prose>
        </div>
      </Shell>
    </section>
  );
}
