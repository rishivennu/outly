import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { breadcrumbJsonLd, webPageJsonLd } from "@/lib/marketing/jsonld";
import { pageMeta } from "@/lib/marketing/meta";
import { ENTITY_DEFINITION, LIMITATIONS, PILLARS, featuresOf } from "@/lib/marketing/product";
import { FEATURES_HUB, FEATURE_PAGES, SOLUTION_PAGES, productPagePath, productPagesUpdated } from "@/lib/marketing/product-pages";
import { siteUrl } from "@/lib/site-url";

/*
 * R1368: /features, the public feature inventory. The definition, the seven parts of Outlly with their pages, every
 * PRODUCT_FEATURES entry in a table grouped by part, then the things Outlly does not do. All from
 * lib/marketing/product.ts, so it cannot drift from /llms.txt or the structured data. Static: no database read.
 */

export const metadata: Metadata = pageMeta({ title: FEATURES_HUB.title, description: FEATURES_HUB.description, path: FEATURES_HUB.path, modified: productPagesUpdated(), absoluteTitle: true });

const cardClass = "group flex h-full flex-col rounded-[1.25rem] border border-border bg-card p-5 transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2";

export default function FeaturesHubPage() {
  const base = siteUrl();
  const itemList = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: FEATURES_HUB.h1,
    itemListElement: FEATURE_PAGES.map((p, i) => ({ "@type": "ListItem", position: i + 1, name: p.h1, url: `${base}${productPagePath(p)}` })),
  };
  return (
    <article className="py-16 sm:py-24">
      <JsonLd data={webPageJsonLd(base, { name: FEATURES_HUB.h1, description: FEATURES_HUB.description, path: FEATURES_HUB.path, updated: productPagesUpdated() })} />
      <JsonLd data={breadcrumbJsonLd(base, [{ name: "Features", path: FEATURES_HUB.path }])} />
      <JsonLd data={itemList} />
      <Shell>
        <PageHead title={FEATURES_HUB.h1} lead={ENTITY_DEFINITION} />
        <p className="mt-4 max-w-2xl text-pretty text-[15px] leading-relaxed text-muted-foreground">{FEATURES_HUB.lead}</p>

        <section aria-labelledby="parts" className="mt-14">
          <h2 id="parts" className="display text-[1.6rem] tracking-tight">
            The seven parts of Outlly
          </h2>
          <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {PILLARS.map((p) => (
              <li key={p.id}>
                <Link href={p.path} className={cardClass}>
                  <h3 className="flex items-start justify-between gap-3 text-[1.05rem] font-semibold tracking-tight">
                    <span className="text-balance">{p.name}</span>
                    <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </h3>
                  <p className="mt-2 text-pretty text-[14px] leading-relaxed text-muted-foreground">{p.summary}</p>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="every-feature" className="mt-16">
          <h2 id="every-feature" className="display text-[1.6rem] tracking-tight">
            Every feature
          </h2>
          <p className="mt-3 max-w-2xl text-pretty text-[15px] leading-relaxed text-muted-foreground">
            Plans are named in words here. The{" "}
            <Link href="/pricing" className="underline decoration-border underline-offset-4 hover:text-foreground">
              pricing page
            </Link>{" "}
            shows which plan includes each feature and its current limits.
          </p>
          {PILLARS.map((pillar) => (
            <div key={pillar.id} className="mt-10">
              <h3 className="text-[1.15rem] font-semibold tracking-tight">
                <Link href={pillar.path} className="underline decoration-border underline-offset-4 hover:text-foreground">
                  {pillar.name}
                </Link>
              </h3>
              <div className="mt-4 overflow-x-auto rounded-[1.25rem] border border-border">
                <table className="w-full min-w-[720px] border-collapse text-left text-[14px]">
                  <thead className="bg-card text-foreground">
                    <tr>
                      <th scope="col" className="w-[22%] p-4 font-semibold">Feature</th>
                      <th scope="col" className="w-[40%] p-4 font-semibold">What it does</th>
                      <th scope="col" className="w-[20%] p-4 font-semibold">Plans</th>
                      <th scope="col" className="w-[18%] p-4 font-semibold">Platforms</th>
                    </tr>
                  </thead>
                  <tbody className="text-muted-foreground">
                    {featuresOf(pillar.id).map((f) => (
                      <tr key={f.id} className="border-t border-border align-top">
                        <th scope="row" className="p-4 font-medium text-foreground">{f.name}</th>
                        <td className="p-4 leading-relaxed">{f.summary}</td>
                        <td className="p-4 leading-relaxed">{f.plans}</td>
                        <td className="p-4 leading-relaxed">{f.platforms}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </section>

        <Prose>
          <h2>What Outlly does not do</h2>
          <ul>
            {LIMITATIONS.map((l) => (
              <li key={l.slice(0, 40)}>{l}</li>
            ))}
          </ul>
        </Prose>

        <section aria-labelledby="who-for" className="mt-14">
          <h2 id="who-for" className="display text-[1.35rem] tracking-tight">
            Who it is for
          </h2>
          <ul className="mt-5 grid gap-4 sm:grid-cols-3">
            {SOLUTION_PAGES.map((p) => (
              <li key={p.slug}>
                <Link href={productPagePath(p)} className={cardClass}>
                  <span className="flex items-start justify-between gap-3 text-[1.02rem] font-semibold tracking-tight">
                    <span className="text-balance">{p.h1}</span>
                    <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </span>
                  <span className="mt-2 line-clamp-3 text-[14px] leading-relaxed text-muted-foreground">{p.description}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <div className="mt-14 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">Try it in Outlly</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">Start on the free plan with Instagram Reels and YouTube Shorts. Paid plans add X and higher limits.</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className="inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none" />
            <Link href="/pricing" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              Plans and pricing
            </Link>
          </div>
        </div>
      </Shell>
    </article>
  );
}
