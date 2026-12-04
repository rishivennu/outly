import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Breadcrumbs } from "@/components/blog/Breadcrumbs";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { compareBySlug } from "@/lib/marketing/compare";
import { guideBySlug } from "@/lib/marketing/guides";
import { breadcrumbJsonLd, faqJsonLd, howToJsonLd, webPageJsonLd } from "@/lib/marketing/jsonld";
import { SITE_PAGES, productPageByPath, productPageDate, productPagePath, type ProductPage } from "@/lib/marketing/product-pages";
import { siteUrl } from "@/lib/site-url";

/*
 * R1368: one feature or solution page, rendered from lib/marketing/product-pages.ts. Server-only and static: the
 * text is in the HTML (search engines and assistants read it, nothing hides behind a client component), one h1, h2
 * sections with h3 inside, and the structured data built only from what the page shows.
 */

type Card = { href: string; title: string; description: string };

/** A related path as a card. Unknown paths return undefined; the round-1368 test keeps every path known. */
export function relatedCard(path: string): Card | undefined {
  const product = productPageByPath(path);
  if (product) return { href: path, title: product.name, description: product.description };
  const [, kind, slug] = path.split("/");
  if (kind === "guides" && slug) {
    const g = guideBySlug(slug);
    return g && { href: path, title: g.title, description: g.description };
  }
  if (kind === "compare" && slug) {
    const c = compareBySlug(slug);
    return c && { href: path, title: c.h1, description: c.description };
  }
  const site = SITE_PAGES[path];
  return site && { href: path, ...site };
}

const linkClass = "text-foreground underline decoration-border underline-offset-4 hover:decoration-lime";

export function ProductPageView({ page }: { page: ProductPage }) {
  const base = siteUrl();
  const path = productPagePath(page);
  const trail = page.kind === "feature" ? [{ name: "Features", path: "/features" }, { name: page.name, path }] : [{ name: page.name, path }];
  const related = page.related.map(relatedCard).filter((c) => c !== undefined);

  return (
    <article className="py-16 sm:py-24">
      <JsonLd data={webPageJsonLd(base, { name: page.h1, description: page.description, path, updated: page.updated })} />
      <JsonLd data={breadcrumbJsonLd(base, trail)} />
      <JsonLd data={faqJsonLd(page.faq)} />
      {page.steps && <JsonLd data={howToJsonLd(base, { name: page.h1, description: page.description, path, updated: page.updated, steps: page.steps })} />}
      <Shell>
        <Breadcrumbs trail={trail.map((t, i) => (i < trail.length - 1 ? { name: t.name, href: t.path } : { name: t.name }))} />
        <div className="mt-6">
          <PageHead title={page.h1} updated={productPageDate(page.updated)} lead={page.answer} />
        </div>

        <Prose>
          {page.intro.map((p) => (
            <p key={p.slice(0, 40)} className="first:mt-10">
              {p}
            </p>
          ))}

          {page.sections.map((s) => (
            <section key={s.heading}>
              <h2>{s.heading}</h2>
              {s.paragraphs?.map((p) => <p key={p.slice(0, 40)}>{p}</p>)}
              {s.points?.map((x) => (
                <div key={x.title}>
                  <h3>
                    {x.href ? (
                      <Link href={x.href} className={linkClass}>
                        {x.title}
                      </Link>
                    ) : (
                      x.title
                    )}
                  </h3>
                  <p>{x.text}</p>
                </div>
              ))}
            </section>
          ))}

          {page.steps && (
            <>
              <h2>How it works</h2>
              <ol className="list-none space-y-5 pl-0">
                {page.steps.map((s, i) => (
                  <li key={s.name} id={`step-${i + 1}`} className="grid grid-cols-[2.25rem_1fr] gap-x-4">
                    <span aria-hidden="true" className="display flex h-9 w-9 items-center justify-center rounded-full bg-lime text-[15px] text-[hsl(var(--lime-foreground))]">
                      {i + 1}
                    </span>
                    <div>
                      <h3 className="!mt-1 text-foreground">{s.name}</h3>
                      <p className="!mb-0">{s.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}

          <h2>Plans</h2>
          <p>
            {page.plans}{" "}
            <Link href="/pricing" className={linkClass}>
              See plans and pricing
            </Link>
            .
          </p>

          {page.goodToKnow.length > 0 && (
            <>
              <h2>Good to know</h2>
              <ul>
                {page.goodToKnow.map((l) => (
                  <li key={l.slice(0, 40)}>{l}</li>
                ))}
              </ul>
            </>
          )}

          <h2>Questions people ask</h2>
          {page.faq.map((f) => (
            <div key={f.q}>
              <h3>{f.q}</h3>
              <p>{f.a}</p>
            </div>
          ))}
        </Prose>

        <div className="mt-14 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">Try it in Outlly</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">Start on the free plan with Instagram Reels and YouTube Shorts. Paid plans add X and higher limits.</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className="inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none" />
            <Link href="/features" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              All features
            </Link>
          </div>
        </div>

        {related.length > 0 && (
          <nav aria-labelledby="related-pages" className="mt-14">
            <h2 id="related-pages" className="display text-[1.35rem] tracking-tight">
              Related pages
            </h2>
            <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {related.map((r) => (
                <li key={r.href}>
                  <Link href={r.href} className="group flex h-full flex-col rounded-[1.25rem] border border-border bg-card p-5 transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2">
                    <span className="flex items-start justify-between gap-3 text-[1.02rem] font-semibold tracking-tight">
                      <span className="text-balance">{r.title}</span>
                      <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </span>
                    <span className="mt-2 line-clamp-3 text-[14px] leading-relaxed text-muted-foreground">{r.description}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </Shell>
    </article>
  );
}
