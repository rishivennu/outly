import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/blog/JsonLd";
import { Shell } from "@/components/marketing/bits";
import { pageMeta } from "@/lib/marketing/meta";
import { getConfig } from "@/lib/settings";
import { siteUrl } from "@/lib/site-url";
import { money } from "@/lib/store/core";
import { listPublicProducts } from "@/lib/store/products";
import { storeListJsonLd } from "@/lib/store/seo";

/* R1594 the store's shelf: every published PDF. While the store is switched off this page does not exist. */

export const dynamic = "force-dynamic";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export async function generateMetadata(): Promise<Metadata> {
  const cfg = await getConfig("store").catch(() => null);
  if (!cfg?.enabled) notFound();
  return pageMeta({
    title: "Store: guides and playbooks for creators",
    description: "PDF guides, templates and playbooks from Outlly. Pay once, get the PDF by email in minutes. No account needed.",
    path: "/store",
    image: "/og/store/index.png",
    index: cfg.mode === "live",
  });
}

export default async function StorePage() {
  const cfg = await getConfig("store").catch(() => null);
  if (!cfg?.enabled) notFound();
  const list = await listPublicProducts().catch(() => []);
  return (
    <section className="py-12 sm:py-20" aria-labelledby="store-title">
      {list.length > 0 && <JsonLd data={storeListJsonLd(list, siteUrl())} />}
      <Shell>
        <div className="max-w-2xl">
          <p className="eyebrow">Outlly Store</p>
          <h1 id="store-title" className="display mt-4 text-balance text-[clamp(2.4rem,6vw,4rem)] leading-[1.04]">
            Guides and playbooks for creators
          </h1>
          <p className="mt-5 text-pretty text-[17px] leading-relaxed text-muted-foreground sm:text-lg">
            Practical PDFs from the Outlly team. Pay once and the PDF is in your inbox in minutes. No account, no subscription.
          </p>
          <p className="mt-4 text-[15px] text-muted-foreground">
            Bought something and lost the email?{" "}
            <Link href="/store/recover" className="underline underline-offset-2">
              Find my purchase
            </Link>
          </p>
        </div>

        {list.length === 0 ? (
          <p className="mt-12 rounded-[1.6rem] border border-foreground/10 bg-card p-8 text-[16px] text-muted-foreground">Nothing on the shelf yet. Check back soon.</p>
        ) : (
          <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((p) => (
              <li key={p.id}>
                <Link href={`/store/${p.slug}`} className={`group flex h-full flex-col overflow-hidden rounded-[1.6rem] border border-foreground/10 bg-card transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_24px_50px_-30px_rgb(0_0_0/.45)] motion-reduce:transition-none ${FOCUS}`}>
                  {p.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.coverUrl} alt="" loading="lazy" decoding="async" width={600} height={800} className="aspect-[4/5] w-full bg-secondary object-cover" />
                  ) : (
                    <div className="grid aspect-[4/5] w-full place-items-center bg-secondary p-6 text-center" aria-hidden="true">
                      <span className="display text-[22px] leading-tight">{p.title}</span>
                    </div>
                  )}
                  <div className="flex flex-1 flex-col p-5">
                    <h2 className="text-[19px] font-semibold leading-snug">{p.title}</h2>
                    {p.subtitle && <p className="mt-1.5 line-clamp-2 text-[15px] leading-relaxed text-muted-foreground">{p.subtitle}</p>}
                    <p className="mt-auto flex items-baseline gap-2 pt-5">
                      <span className="text-[18px] font-semibold tabular-nums">{money(p.chargeMinor, p.currency)}</span>
                      {p.onPromo && <s className="text-[14px] text-muted-foreground">{money(p.priceMinor, p.currency)}</s>}
                      <span className="text-[13px] text-muted-foreground">PDF{p.pageCount ? `, ${p.pageCount} pages` : ""}</span>
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Shell>
    </section>
  );
}
