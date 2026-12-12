import Link from "next/link";
import { ArrowUpRight, Radio } from "lucide-react";
import { Shell } from "./bits";
import { publishProof } from "@/lib/marketing/publish-proof";
import styles from "./landing-proof.module.css";

export async function Trust() {
  const counts = await publishProof().catch(() => null);
  if (!counts) return null;
  return (
    <section id="trust" aria-labelledby="trust-title" className="scroll-mt-24 py-10 sm:py-16">
      <Shell>
        <div className={styles.proof}>
          <div className={styles.proofCopy}>
            <p className={styles.proofLabel}><Radio size={16} aria-hidden="true" /> Last 30 days</p>
            <h2 id="trust-title" className="display text-balance">Publishing on Outlly</h2>
            <p>Confirmed sends to social platforms. Practice runs are excluded.</p>
            <Link href="/security" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold underline-offset-4 hover:underline">How we protect your accounts <ArrowUpRight size={15} aria-hidden="true" /></Link>
          </div>
          <dl className={styles.metrics}>
            <div><dt>Creators who published</dt><dd>{counts.publishers.toLocaleString("en-US")}+</dd></div>
            <div><dt>Successful sends</dt><dd>{counts.deliveries.toLocaleString("en-US")}+</dd></div>
          </dl>
        </div>
      </Shell>
    </section>
  );
}
